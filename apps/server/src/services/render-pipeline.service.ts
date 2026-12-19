import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { cutDuration, defaultAudioMix, validAudioMix, musicFades, speechOnTimeline, type SpeechRange, fitClipEffects, validClipEffects, type RenderJob } from "@agentcut/shared";
import { buildCaptionSrt, buildFloatingCaptions } from "./render-captions.js";
import { prepareMotionAssets, type PreparedMotionAsset } from "./render-motion.js";
import { loadCaptionSources } from "./caption-sources.js";
import { type ServerResolvedRenderPlan, type ServerRenderClip } from "./render-plan.service.js";
import { getFFmpegPath, checkFFmpegAvailable, validateFFmpegSafety } from "../utils/ffmpeg.js";
import { inspectVideo, type FFprobeMetadata } from "../utils/ffprobe.js";
import { resolveExportFilePath } from "../config/storage.js";
import { ensureLocalObject, exportObjectKey, mediaObjectKey, putObjectFromFile } from "./object-storage.service.js";
import * as renderJobService from "./render-job.service.js";
import { validateServerRenderPlan } from "./render-plan.service.js";

export interface ActiveRenderJob {
  jobId: string;
  projectId: string;
  process?: ChildProcess;
  tmpFilePath: string;
  finalFilePath: string;
  canceled: boolean;
  startTime: number;
}

// In-memory active processes registry to prevent duplicate concurrent runs and coordinate cancellation
const activeJobs = new Map<string, ActiveRenderJob>();

export function isJobActive(jobId: string): boolean {
  return activeJobs.has(jobId);
}

/**
 * Builds deterministic FFmpeg command arguments and filter_complex string from a validated ServerResolvedRenderPlan.
 * Produces MP4 using libx264, yuv420p, and AAC audio.
 * Handles single video track, optional single audio track, trims, source offsets, and gap preservation.
 */
function clipEffectFilters(clip: ServerRenderClip,width:number,height:number,frameRate:number): string {
  if (!clip.effects) return "";
  if (!validClipEffects(clip.effects)) throw new Error("Invalid clip effects.");
  const {monochrome,fadeIn,fadeOut} = fitClipEffects(clip.effects,clip.duration);
  const warmth=(clip.effects.warmth ?? 0)*.6, contrast=1+(clip.effects.contrast ?? 0)*.5;
  const warm=warmth ? `,colorchannelmixer=rr=${1-.607*warmth}:rg=${.769*warmth}:rb=${.189*warmth}:gr=${.349*warmth}:gg=${1-.314*warmth}:gb=${.168*warmth}:br=${.272*warmth}:bg=${.534*warmth}:bb=${1-.869*warmth}` : "";
  const zoom=clip.effects.zoom ?? 0;
  const progress=`min(1,on/${Math.max(1,Math.round(clip.duration*frameRate)-1)})`;
  const motion=zoom ? `,zoompan=z='1+${Math.abs(zoom)*.2}*(${zoom>0?progress:"1-"+progress})':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=${width}x${height}:fps=${frameRate}` : "";
  const vignette=clip.effects.vignette ? `,vignette=angle=${clip.effects.vignette*Math.PI/4}` : "";
  return motion + vignette + warm + (contrast!==1 ? `,eq=contrast=${contrast}` : "") + (monochrome ? `,hue=s=${1-monochrome}` : "") +
    (fadeIn ? `,fade=t=in:st=0:d=${fadeIn.toFixed(6)}` : "") +
    (fadeOut ? `,fade=t=out:st=${(clip.duration-fadeOut).toFixed(6)}:d=${fadeOut.toFixed(6)}` : "");
}

// A balanced expression keeps the cost of looking up a speech interval logarithmic.
function duckExpression(ranges:SpeechRange[], from=0, to=ranges.length):string {
  if (from >= to) return "1";
  const mid=Math.floor((from+to)/2), r=ranges[mid];
  const envelope=`0.25+0.75*min(1,max(max(${r.start}-t,t-${r.end}),0)/0.12)`;
  return `if(lt(t,${r.start-.12}),${duckExpression(ranges,from,mid)},if(gt(t,${r.end+.12}),${duckExpression(ranges,mid+1,to)},${envelope}))`;
}

export function buildFFmpegRenderArgs(
  plan: ServerResolvedRenderPlan,
  tmpOutputPath: string,
  captions = false,
  animationFile?: string,
  motionAssets: Omit<PreparedMotionAsset, "inputIdx">[] = []
): string[] {
  const allClips = [...plan.videoClips, ...plan.audioClips];
  const uniqueFilePaths = Array.from(new Set(allClips.map((c) => c.resolvedFilePath)));
  const fileIndexMap = new Map<string, number>();
  uniqueFilePaths.forEach((fp, idx) => fileIndexMap.set(fp, idx));

  const inputArgs: string[] = [];
  for (const fp of uniqueFilePaths) {
    inputArgs.push("-i", fp);
  }
  const indexedMotions: PreparedMotionAsset[] = motionAssets.map((m, idx) => {
    const inputIdx = uniqueFilePaths.length + idx;
    inputArgs.push("-loop", "1", "-i", m.pngPath);
    return { ...m, inputIdx };
  });
  const srtInputIdx = uniqueFilePaths.length + indexedMotions.length;

  const filterChains: string[] = [];

  // 1. Build video filter chains & gaps
  const overlayTracks = new Set(plan.tracks.filter(t => t.role === "broll").map(t => t.trackId));
  const overlays = plan.videoClips.filter(c => overlayTracks.has(c.trackId));
  const sortedVideoClips = plan.videoClips.filter(c => !overlayTracks.has(c.trackId)).sort((a, b) => a.timelineStart - b.timelineStart);
  let vCurrentTime = 0;
  const vLabels: string[] = [];
  const { width, height, frameRate } = plan.settings;
  const cropFactor =
    typeof plan.settings.cropXOffset === "number" && Number.isFinite(plan.settings.cropXOffset)
      ? (0.5 + 0.5 * Math.max(-1, Math.min(1, plan.settings.cropXOffset))).toFixed(3)
      : null;
  const fitFilter =
    width < height && cropFactor !== null
      ? `crop='min(iw,ih*${width}/${height})':'min(ih,iw*${height}/${width})':'max(0,(iw-ow)*${cropFactor})':'max(0,(ih-oh)/2)',scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`
      : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`;

  for (let i = 0; i < sortedVideoClips.length; i++) {
    const clip = sortedVideoClips[i];

    // Leading or intermediate gap before clip
    if (clip.timelineStart - vCurrentTime > 0.001) {
      const gapDur = clip.timelineStart - vCurrentTime;
      const gapLabel = `[vgap_${vLabels.length}]`;
      filterChains.push(
        `color=c=black:s=${width}x${height}:r=${frameRate}:d=${gapDur.toFixed(4)}${gapLabel}`
      );
      vLabels.push(gapLabel);
    }

    // Video clip trim and geometry conformance
    const inputIdx = fileIndexMap.get(clip.resolvedFilePath)!;
    const clipLabel = `[vclip_${vLabels.length}]`;
    const pushIn = plan.output.slowPushIn === true
      ? `,zoompan=z='1+0.06*min(1,on/${Math.max(1, Math.round(clip.duration * frameRate) - 1)})':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=${width}x${height}:fps=${frameRate}`
      : "";
    const fadeLength = Math.min(0.18, clip.duration / 2);
    const fades = plan.output.dipToBlack === true && sortedVideoClips.length > 1
      ? (i > 0 ? `,fade=t=in:st=0:d=${fadeLength.toFixed(4)}` : "") +
        (i < sortedVideoClips.length - 1 ? `,fade=t=out:st=${(clip.duration - fadeLength).toFixed(4)}:d=${fadeLength.toFixed(4)}` : "")
      : "";
    filterChains.push(
      `[${inputIdx}:v]trim=start=${clip.sourceStart.toFixed(4)}:end=${clip.sourceEnd.toFixed(4)},` +
      `setpts=PTS-STARTPTS,${fitFilter},setsar=1,fps=${frameRate}${pushIn}${fades}${clipEffectFilters(clip,width,height,frameRate)}${plan.output.monochrome ? ",hue=s=0" : ""}${clipLabel}`
    );
    const next=sortedVideoClips[i+1];
    const kind=next?.effects?.transition;
    const seconds=next && next.trackId===clip.trackId ? Math.min(next.effects?.transitionSeconds ?? .4,cutDuration(clip,next)) : 0;
    const incomingKind=clip.effects?.transition;
    const previous=sortedVideoClips[i-1];
    const entry=previous?.trackId===clip.trackId ? Math.min(clip.effects?.transitionSeconds ?? .4,cutDuration(previous,clip)) : 0;
    let shot=clipLabel;
    if (entry && (incomingKind==="dipBlack" || incomingKind==="dipWhite")) {
      filterChains.push(`${shot}fade=t=in:d=${entry/2}:color=${incomingKind==="dipWhite"?"white":"black"}[entry${i}]`);
      shot=`[entry${i}]`;
    }
    if (seconds && next && kind && kind!=="cut") {
      if (kind==="dipBlack" || kind==="dipWhite") {
        filterChains.push(`${shot}fade=t=out:st=${clip.duration-seconds/2}:d=${seconds/2}:color=${kind==="dipWhite"?"white":"black"}[join${i}]`);
      } else {
        const input=fileIndexMap.get(next.resolvedFilePath)!;
        const effect=kind==="slide"?"slideleft":kind==="wipe"?"wipeleft":"fade";
        filterChains.push(`[${input}:v]trim=start=${next.sourceStart-seconds}:end=${next.sourceStart},setpts=PTS-STARTPTS,${fitFilter},setsar=1,fps=${frameRate}${clipEffectFilters({...next,effects:next.effects && {...next.effects,zoom:0,fadeIn:0,fadeOut:0}},width,height,frameRate)}${plan.output.monochrome?",hue=s=0":""},tpad=stop_mode=clone:stop_duration=1,format=yuv444p[handle${i}]`);
        filterChains.push(`${shot}format=yuv444p[tail${i}];[tail${i}][handle${i}]xfade=transition=${effect}:duration=${seconds}:offset=${clip.duration-seconds},trim=duration=${clip.duration},format=yuv420p[join${i}]`);
      }
      shot=`[join${i}]`;
    }
    vLabels.push(shot);
    vCurrentTime = clip.timelineEnd;
  }

  // Trailing video gap up to total plan duration
  if (plan.duration - vCurrentTime > 0.001) {
    const gapDur = plan.duration - vCurrentTime;
    const gapLabel = `[vgap_end]`;
    filterChains.push(
      `color=c=black:s=${width}x${height}:r=${frameRate}:d=${gapDur.toFixed(4)}${gapLabel}`
    );
    vLabels.push(gapLabel);
  }

  // Concat all video segments into [outv]
  if (vLabels.length === 0) {
    filterChains.push(`color=c=black:s=${width}x${height}:r=${frameRate}:d=${plan.duration.toFixed(4)}[outv]`);
  } else {
    filterChains.push(`${vLabels.join("")}concat=n=${vLabels.length}:v=1:a=0[outv]`);
  }

  // 2. Build audio filter chains & gaps
  const musicTracks = new Set(plan.tracks.filter(t=>t.role === "music").map(t=>t.trackId));
  const beds = plan.audioClips.filter(c=>musicTracks.has(c.trackId));
  const sortedAudioClips = plan.audioClips.filter(c=>!musicTracks.has(c.trackId)).sort((a, b) => a.timelineStart - b.timelineStart);

  if (sortedAudioClips.length > 0) {
    // Mode A: Dedicated audio track clips present
    let aCurrentTime = 0;
    const aLabels: string[] = [];

    for (let i = 0; i < sortedAudioClips.length; i++) {
      const clip = sortedAudioClips[i];
      if (clip.timelineStart - aCurrentTime > 0.001) {
        const gapDur = clip.timelineStart - aCurrentTime;
        const gapLabel = `[agap_${aLabels.length}]`;
        filterChains.push(`anullsrc=r=44100:cl=stereo:d=${gapDur.toFixed(4)}${gapLabel}`);
        aLabels.push(gapLabel);
      }

      const inputIdx = fileIndexMap.get(clip.resolvedFilePath)!;
      const clipLabel = `[aclip_${aLabels.length}]`;
      filterChains.push(
        `[${inputIdx}:a]atrim=start=${clip.sourceStart.toFixed(4)}:end=${clip.sourceEnd.toFixed(4)},` +
        `asetpts=PTS-STARTPTS,aformat=sample_rates=44100:channel_layouts=stereo${clipLabel}`
      );
      aLabels.push(clipLabel);
      aCurrentTime = clip.timelineEnd;
    }

    if (plan.duration - aCurrentTime > 0.001) {
      const gapDur = plan.duration - aCurrentTime;
      const gapLabel = `[agap_end]`;
      filterChains.push(`anullsrc=r=44100:cl=stereo:d=${gapDur.toFixed(4)}${gapLabel}`);
      aLabels.push(gapLabel);
    }

    filterChains.push(`${aLabels.join("")}concat=n=${aLabels.length}:v=0:a=1[outa]`);
  } else {
    // Mode B: No dedicated audio track clips. Derive audio from video clips or silence
    const hasAnyClipAudio = sortedVideoClips.some((c) => Boolean(c.hasAudio));

    if (hasAnyClipAudio) {
      let aCurrentTime = 0;
      const aLabels: string[] = [];

      for (let i = 0; i < sortedVideoClips.length; i++) {
        const clip = sortedVideoClips[i];
        if (clip.timelineStart - aCurrentTime > 0.001) {
          const gapDur = clip.timelineStart - aCurrentTime;
          const gapLabel = `[agap_${aLabels.length}]`;
          filterChains.push(`anullsrc=r=44100:cl=stereo:d=${gapDur.toFixed(4)}${gapLabel}`);
          aLabels.push(gapLabel);
        }

        const clipLabel = `[aclip_${aLabels.length}]`;
        if (clip.hasAudio) {
          const inputIdx = fileIndexMap.get(clip.resolvedFilePath)!;
          filterChains.push(
            `[${inputIdx}:a]atrim=start=${clip.sourceStart.toFixed(4)}:end=${clip.sourceEnd.toFixed(4)},` +
            `asetpts=PTS-STARTPTS,aformat=sample_rates=44100:channel_layouts=stereo${clipLabel}`
          );
        } else {
          filterChains.push(
            `anullsrc=r=44100:cl=stereo:d=${clip.duration.toFixed(4)}${clipLabel}`
          );
        }
        aLabels.push(clipLabel);
        aCurrentTime = clip.timelineEnd;
      }

      if (plan.duration - aCurrentTime > 0.001) {
        const gapDur = plan.duration - aCurrentTime;
        const gapLabel = `[agap_end]`;
        filterChains.push(`anullsrc=r=44100:cl=stereo:d=${gapDur.toFixed(4)}${gapLabel}`);
        aLabels.push(gapLabel);
      }

      filterChains.push(`${aLabels.join("")}concat=n=${aLabels.length}:v=0:a=1[outa]`);
    } else {
      // Complete silence track matching output duration
      filterChains.push(`anullsrc=r=44100:cl=stereo:d=${plan.duration.toFixed(4)}[outa]`);
    }
  }

  const mix = plan.audioMix ?? defaultAudioMix;
  if (!validAudioMix(mix)) throw new Error("Invalid audio mix.");
  let sound = "[outa]";
  if (mix.noiseReduction === true) {
    filterChains.push(`${sound}highpass=f=85,lowpass=f=12000,afftdn=nf=-24[cleaned_dlg]`);
    sound = "[cleaned_dlg]";
  }
  if (mix.dialogue !== 1) {
    filterChains.push(`${sound}volume=${mix.dialogue}[dialogue]`);
    sound = "[dialogue]";
  }
  if (beds.length) {
    const labels = beds.map((clip,i) => {
      const {fadeIn,fadeOut}=musicFades(mix,clip.duration);
      const fades = (fadeIn ? `,afade=t=in:d=${fadeIn}` : "") +
        (fadeOut ? `,afade=t=out:st=${clip.duration-fadeOut}:d=${fadeOut}` : "");
      filterChains.push(`[${fileIndexMap.get(clip.resolvedFilePath)}:a]atrim=start=${clip.sourceStart}:end=${clip.sourceEnd},`+
        `asetpts=PTS-STARTPTS,aformat=sample_rates=44100:channel_layouts=stereo${fades},adelay=${Math.round(clip.timelineStart*1000)}:all=1[m${i}]`);
      return `[m${i}]`;
    });
    const speech = speechOnTimeline(mix,sortedAudioClips.length ? sortedAudioClips : sortedVideoClips.filter(c=>c.hasAudio));
    filterChains.push(`${labels.join("")}amix=inputs=${beds.length}:normalize=0,volume='${mix.music}*(${duckExpression(speech)})':eval=frame[music]`);
    filterChains.push(`${sound}[music]amix=inputs=2:duration=first:normalize=0[mixed]`);
    sound="[mixed]";
  }
  if (mix.normalizeLoudness === true) {
    filterChains.push(`${sound}loudnorm=I=-16:TP=-1.5:LRA=11,alimiter=limit=0.95[norma]`);
    sound = "[norma]";
  }
  let picture = "[outv]";
  for (const [i, clip] of overlays.entries()) {
    const blend=clip.effects?.transition==="dissolve" ? Math.min(clip.duration/2,clip.effects.transitionSeconds??0.18) : 0;
    const alpha=blend ? `,format=yuva420p,fade=t=in:d=${blend}:alpha=1,fade=t=out:st=${clip.duration-blend}:d=${blend}:alpha=1` : "";
    const input = fileIndexMap.get(clip.resolvedFilePath)!;
    filterChains.push(
      `[${input}:v]trim=start=${clip.sourceStart}:end=${clip.sourceEnd},setpts=PTS-STARTPTS,` +
      `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,` +
      `setsar=1,fps=${frameRate}${clipEffectFilters(clip,width,height,frameRate)}${plan.output.monochrome ? ",hue=s=0" : ""}${alpha},setpts=PTS+${clip.timelineStart}/TB[cutaway${i}]`
    );
    filterChains.push(`${picture}[cutaway${i}]overlay=eof_action=pass:repeatlast=0:enable='gte(t,${clip.timelineStart})*lt(t,${clip.timelineEnd})'[layer${i}]`);
    picture = `[layer${i}]`;
  }
  for (const [mIdx, m] of indexedMotions.entries()) {
    const s = m.item.start;
    const dur = Math.min(m.item.duration, Math.max(0.1, plan.duration - s));
    const e = s + dur;
    const enterSec = m.enterSec;
    const exitSec = Math.min(m.exitSec, Math.max(0, dur - enterSec));
    const motChain =
      `[${m.inputIdx}:v]trim=duration=${dur.toFixed(4)},setpts=PTS-STARTPTS,format=rgba` +
      (m.count ? `,fps=${frameRate},crop=iw:${m.layout.plateHeightPx}:0:'${m.layout.plateHeightPx}*floor(min(1,t/${m.count.duration})*${m.count.steps})'` : "") +
      (enterSec > 0.001 ? `,fade=t=in:st=0:d=${enterSec.toFixed(4)}:alpha=1` : "") +
      (exitSec > 0.001 ? `,fade=t=out:st=${Math.max(0, dur - exitSec).toFixed(4)}:d=${exitSec.toFixed(4)}:alpha=1` : "") +
      `,fps=${frameRate},setpts=PTS+${s.toFixed(4)}/TB[mot${mIdx}]`;
    const unitScale = Math.min(width / 1080, height / 1080);
    const slide = 24 * Math.max(0.6, unitScale);
    const xExpr =
      enterSec > 0.001 || exitSec > 0.001
        ? `${m.layout.baseLeftPx}` +
          (enterSec > 0.001
            ? `+if(lt(t-${s.toFixed(4)},${enterSec.toFixed(4)}),${slide.toFixed(2)}*pow(1-min(1,max(0,(t-${s.toFixed(4)})/${enterSec.toFixed(4)})),3),0)`
            : "") +
          (exitSec > 0.001
            ? `-if(gt(t,${(e - exitSec).toFixed(4)}),${(slide * 0.55).toFixed(2)}*pow(1-min(1,max(0,(${e.toFixed(4)}-t)/${exitSec.toFixed(4)})),3),0)`
            : "")
        : `${m.layout.baseLeftPx}`;
    filterChains.push(motChain);
    filterChains.push(
      `${picture}[mot${mIdx}]overlay=x='${xExpr}':y=${m.layout.baseTopPx}:shortest=0:eof_action=pass:repeatlast=0:enable='gte(t,${s.toFixed(4)})*lt(t,${e.toFixed(4)})'[mglayer${mIdx}]`
    );
    picture = `[mglayer${mIdx}]`;
  }
  if (animationFile) {
    if (!/^[a-f0-9-]+\.ass$/.test(animationFile)) throw new Error("Invalid caption filename.");
    filterChains.push(`${picture}ass=${animationFile}[captioned]`);
  }
  const filterComplex = filterChains.join(";");

  return [
    "-y",
    ...inputArgs,
    ...(captions ? ["-f", "srt", "-i", "pipe:0"] : []),
    "-filter_complex",
    filterComplex,
    "-map",
    animationFile ? "[captioned]" : picture,
    "-map",
    sound,
    ...(captions ? ["-map", `${srtInputIdx}:s:0`, "-c:s", "mov_text", "-disposition:s:0", "default"] : []),
    "-c:v",
    "libx264",
    "-pix_fmt",
    plan.output.pixelFormat || "yuv420p",
    "-preset",
    plan.output.preset || "fast",
    "-crf",
    String(plan.output.crf ?? 23),
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    "-progress",
    "pipe:1",
    "-nostats",
    tmpOutputPath
  ];
}

/**
 * Inspects completed MP4 output file using FFprobe.
 * Verifies non-empty file, video stream presence, dimensions, frame rate, duration, and audio stream.
 */
export async function verifyRenderOutput(
  tmpFilePath: string,
  plan: ServerResolvedRenderPlan
): Promise<{ valid: boolean; error?: string; metadata?: FFprobeMetadata }> {
  if (!fs.existsSync(tmpFilePath)) {
    return { valid: false, error: "Output file was not created by FFmpeg." };
  }

  const stat = fs.statSync(tmpFilePath);
  if (stat.size === 0) {
    return { valid: false, error: "Output MP4 file is empty (0 bytes)." };
  }

  try {
    const meta = await inspectVideo(tmpFilePath);

    if (!meta.videoCodec || meta.videoCodec === "unknown") {
      return { valid: false, error: "Output MP4 contains no valid video stream." };
    }

    if (meta.width !== plan.settings.width || meta.height !== plan.settings.height) {
      return {
        valid: false,
        error: `Output video dimensions (${meta.width}x${meta.height}) do not match plan settings (${plan.settings.width}x${plan.settings.height}).`
      };
    }

    // Allow 0.5s tolerance for container frame timing & muxing padding
    if (Math.abs(meta.duration - plan.duration) > 0.5) {
      return {
        valid: false,
        error: `Output video duration (${meta.duration.toFixed(2)}s) does not match expected plan duration (${plan.duration.toFixed(2)}s).`
      };
    }

    if (!meta.audioCodec) {
      return { valid: false, error: "Output MP4 contains no valid AAC audio stream." };
    }

    return { valid: true, metadata: meta };
  } catch (err) {
    return {
      valid: false,
      error: `FFprobe verification error: ${(err as Error).message}`
    };
  }
}

/**
 * Cancels an active render process, terminates child process, removes temporary files,
 * and sets status to "canceled".
 */
export async function cancelActiveRender(jobId: string): Promise<boolean> {
  const active = activeJobs.get(jobId);
  if (!active) {
    return false;
  }

  active.canceled = true;

  try {
    if (active.process && !active.process.killed) {
      active.process.kill("SIGTERM");
      setTimeout(() => {
        try {
          if (active.process && !active.process.killed) {
            active.process.kill("SIGKILL");
          }
        } catch {}
      }, 1000);
    }
  } catch (err) {
    console.error(`[RenderPipeline] Error terminating process for job ${jobId}:`, err);
  }

  // Remove incomplete temp file
  try {
    if (fs.existsSync(active.tmpFilePath)) {
      fs.unlinkSync(active.tmpFilePath);
    }
  } catch (err) {
    console.error(`[RenderPipeline] Error removing temp file for job ${jobId}:`, err);
  }

  activeJobs.delete(jobId);
  await renderJobService.updateRenderJobStatus(jobId, "canceled");
  return true;
}

/**
 * Gracefully shuts down all active render processes and cleans up temporary files on server shutdown.
 */
export function shutdownRenderPipeline(): void {
  if (activeJobs.size === 0) return;
  console.log(`[RenderPipeline] Terminating ${activeJobs.size} active render jobs for shutdown...`);

  for (const [jobId, active] of activeJobs.entries()) {
    active.canceled = true;
    try {
      if (active.process && !active.process.killed) {
        active.process.kill("SIGKILL");
      }
      if (fs.existsSync(active.tmpFilePath)) {
        fs.unlinkSync(active.tmpFilePath);
      }
    } catch (err) {
      console.error(`[RenderPipeline] Shutdown cleanup error for job ${jobId}:`, err);
    }
  }
  activeJobs.clear();
}

// Hook process signals once for graceful shutdown
let shutdownRegistered = false;
export function registerPipelineShutdownHooks(): void {
  if (shutdownRegistered) return;
  shutdownRegistered = true;
  process.on("SIGINT", shutdownRenderPipeline);
  process.on("SIGTERM", shutdownRenderPipeline);
}

/**
 * Orchestrates the full lifecycle of a render job:
 * 1. queued -> validating
 * 2. validating -> rendering
 * 3. FFmpeg process execution with real progress tracking via -progress pipe:1
 * 4. Verification with FFprobe
 * 5. Atomic rename to final output file & metadata recording
 * 6. Clean failure handling & temp file cleanup
 */
export async function executeRenderJob(jobId: string, workerId?:string): Promise<RenderJob | null> {
  // Prevent duplicate concurrent execution of the same job
  if (activeJobs.has(jobId)) {
    console.warn(`[RenderPipeline] Job ${jobId} is already active. Ignoring duplicate execution request.`);
    return null;
  }

  const job = await renderJobService.getRenderJobRawById(jobId);
  if (!job) {
    console.error(`[RenderPipeline] Job ${jobId} not found in database.`);
    return null;
  }

  if (job.status === "completed" || job.status === "failed" || job.status === "canceled") {
    return null;
  }
  if (!workerId || job.workerId!==workerId || job.status!=="validating") return null;

  const { projectId, plan } = job;
  const tmpFileName = `render_${jobId}.tmp.mp4`;
  const finalFileName = `render_${jobId}.mp4`;
  const tmpFilePath = resolveExportFilePath(projectId, tmpFileName);
  const finalFilePath = resolveExportFilePath(projectId, finalFileName);

  // Register active job immediately to allow cancellation during validation
  const active: ActiveRenderJob = {
    jobId,
    projectId,
    tmpFilePath,
    finalFilePath,
    canceled: false,
    startTime: Date.now()
  };
  activeJobs.set(jobId, active);

  // Clean up any stale temp file from earlier run
  if (fs.existsSync(tmpFilePath)) {
    try {
      fs.unlinkSync(tmpFilePath);
    } catch {}
  }

  if (active.canceled) {
    activeJobs.delete(jobId);
    return renderJobService.updateRenderJobStatus(jobId, "canceled");
  }

  // 1. Transition to validating
  await renderJobService.updateRenderJobStatus(jobId, "validating");

  if (active.canceled) {
    activeJobs.delete(jobId);
    return renderJobService.updateRenderJobStatus(jobId, "canceled");
  }

  // Validate server render plan
  const validation = await validateServerRenderPlan(projectId, plan);
  if (active.canceled) {
    activeJobs.delete(jobId);
    return renderJobService.updateRenderJobStatus(jobId, "canceled");
  }

  if (!validation.valid || !validation.resolvedPlan) {
    activeJobs.delete(jobId);
    const errorMsg = validation.errors.join("; ");
    return renderJobService.updateRenderJobStatus(jobId, "failed", { error: errorMsg });
  }

  // Hydrate S3 source clips to local worker scratch paths before FFmpeg/captions (preserving legacy local assets without s3Key)
  try {
    const seen = new Map<string, string>();
    for (const clip of [...validation.resolvedPlan.videoClips, ...validation.resolvedPlan.audioClips]) {
      if (!clip.s3Key && fs.existsSync(clip.resolvedFilePath) && fs.statSync(clip.resolvedFilePath).size > 0) {
        continue;
      }
      const key = clip.s3Key ?? mediaObjectKey(projectId, path.basename(clip.resolvedFilePath));
      if (!seen.has(clip.resolvedFilePath)) {
        seen.set(clip.resolvedFilePath, key);
      }
    }
    await Promise.all(
      Array.from(seen.entries()).map(([localPath, key]) => ensureLocalObject(key, localPath))
    );
  } catch (s3Err) {
    activeJobs.delete(jobId);
    return renderJobService.updateRenderJobStatus(jobId, "failed", {
      error: `Failed to download source media from S3: ${(s3Err as Error).message}`
    });
  }

  // Check FFmpeg availability
  const isFFmpegAvailable = await checkFFmpegAvailable();
  if (active.canceled) {
    activeJobs.delete(jobId);
    return renderJobService.updateRenderJobStatus(jobId, "canceled");
  }

  if (!isFFmpegAvailable) {
    activeJobs.delete(jobId);
    const errorMsg = "FFmpeg binary is not available or executable on the server.";
    return renderJobService.updateRenderJobStatus(jobId, "failed", { error: errorMsg });
  }

  // Build and validate safe arguments
  let args: string[];
  let subtitles = "";
  let animation = "";
  const animationFile = randomUUID() + ".ass";
  const renderDir = path.dirname(tmpFilePath);
  const graphFile = path.join(renderDir,randomUUID()+".ffgraph");
  let graph = "";
  try {
    if (plan.output.includeCaptions === true || plan.output.floatingCaptions === true) {
      const { clips, transcripts } = await loadCaptionSources(projectId, validation.resolvedPlan);
      const edits = plan.captionEdits ?? [];
      if (plan.output.includeCaptions) subtitles = buildCaptionSrt(clips, transcripts, edits);
      if (plan.output.floatingCaptions) animation = buildFloatingCaptions(clips, transcripts, plan.settings.width, plan.settings.height, edits, plan.captionStyle ?? undefined, plan.captionStyleRanges ?? []);
      if (!subtitles && !animation) throw new Error("No transcribed speech falls within the exported clips.");
    }
    const preparedMotions = await prepareMotionAssets(validation.resolvedPlan);
    args = buildFFmpegRenderArgs(validation.resolvedPlan, tmpFilePath, !!subtitles, animation ? animationFile : undefined, preparedMotions);
    validateFFmpegSafety(args);
    const graphIndex=args.indexOf("-filter_complex");
    if (graphIndex >= 0 && args[graphIndex+1].length > 8000) {
      graph = args[graphIndex+1];
      args.splice(graphIndex,2,"-filter_complex_script",graphFile);
    }
  } catch (argErr) {
    activeJobs.delete(jobId);
    return renderJobService.updateRenderJobStatus(jobId, "failed", {
      error: `Command building error: ${(argErr as Error).message}`
    });
  }

  if (active.canceled) {
    activeJobs.delete(jobId);
    return renderJobService.updateRenderJobStatus(jobId, "canceled");
  }

  // 2. Transition to rendering
  await renderJobService.updateRenderJobStatus(jobId, "rendering", { progress: 0 });

  return new Promise<RenderJob | null>((resolve) => {
    const ffmpegBinary = getFFmpegPath();
    let proc: ChildProcess;

    try {
      if (graph) fs.writeFileSync(graphFile,graph,{flag:"wx"});
      if (animation) fs.writeFileSync(path.join(renderDir,animationFile),animation,{flag:"wx"});
      proc = spawn(ffmpegBinary, args, { shell: false, cwd:renderDir });
      active.process = proc;
      if (subtitles) {
        // FFmpeg may exit or be canceled before consuming the complete subtitle stream.
        proc.stdin?.on("error", () => {});
        proc.stdin?.end(subtitles, "utf8");
      }
    } catch (spawnErr) {
      activeJobs.delete(jobId);
      if (fs.existsSync(tmpFilePath)) {
        try { fs.unlinkSync(tmpFilePath); } catch {}
      }
      renderJobService
        .updateRenderJobStatus(jobId, "failed", {
          error: `Failed to spawn FFmpeg: ${(spawnErr as Error).message}`
        })
        .then(resolve);
      return;
    }

    let stderrBuf = "";
    let lastProgressUpdate = 0;
    let currentProgress = 0;

    proc.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      // Parse out_time_us from -progress pipe:1 key-value pairs
      const match = text.match(/out_time_us=(\d+)/);
      if (match && plan.duration > 0) {
        const outTimeUs = parseInt(match[1], 10);
        const outTimeSec = outTimeUs / 1_000_000;
        const progressPercent = Math.min(
          99,
          Math.max(0, Math.floor((outTimeSec / plan.duration) * 100))
        );

        const now = Date.now();
        // Throttle database progress updates to once every 400ms or on percentage increase
        if (progressPercent > currentProgress && now - lastProgressUpdate >= 400) {
          currentProgress = progressPercent;
          lastProgressUpdate = now;
          renderJobService.updateRenderJobStatus(jobId, "rendering", {
            progress: progressPercent
          }).catch(() => {});
        }
      }
    });

    proc.stderr?.on("data", (chunk: Buffer) => {
      const str = chunk.toString();
      stderrBuf += str;
      if (stderrBuf.length > 5000) {
        stderrBuf = stderrBuf.slice(-5000);
      }
    });

    proc.on("error", async (err) => {
      activeJobs.delete(jobId);
      if (fs.existsSync(tmpFilePath)) {
        try { fs.unlinkSync(tmpFilePath); } catch {}
      }
      const updated = await renderJobService.updateRenderJobStatus(jobId, "failed", {
        error: `FFmpeg runtime error: ${err.message}`
      });
      resolve(updated);
    });

    proc.on("close", async (code) => {
      activeJobs.delete(jobId);

      // Handle user cancellation
      if (active.canceled) {
        if (fs.existsSync(tmpFilePath)) {
          try { fs.unlinkSync(tmpFilePath); } catch {}
        }
        const updated = await renderJobService.updateRenderJobStatus(jobId, "canceled");
        resolve(updated);
        return;
      }

      // Handle non-zero exit code
      if (code !== 0) {
        if (fs.existsSync(tmpFilePath)) {
          try { fs.unlinkSync(tmpFilePath); } catch {}
        }
        const snippet = stderrBuf.trim().slice(-600) || "FFmpeg execution failed.";
        const updated = await renderJobService.updateRenderJobStatus(jobId, "failed", {
          error: `FFmpeg exited with code ${code}. ${snippet}`
        });
        resolve(updated);
        return;
      }

      // Exit code 0: Verify completed MP4 file with FFprobe
      const verifyResult = await verifyRenderOutput(tmpFilePath, validation.resolvedPlan!);
      if (!verifyResult.valid) {
        if (fs.existsSync(tmpFilePath)) {
          try { fs.unlinkSync(tmpFilePath); } catch {}
        }
        const updated = await renderJobService.updateRenderJobStatus(jobId, "failed", {
          error: `Output verification failed: ${verifyResult.error}`
        });
        resolve(updated);
        return;
      }

      // Atomic rename of verified temp MP4 to final production MP4
      try {
        fs.renameSync(tmpFilePath, finalFilePath);
      } catch (renameErr) {
        if (fs.existsSync(tmpFilePath)) {
          try { fs.unlinkSync(tmpFilePath); } catch {}
        }
        const updated = await renderJobService.updateRenderJobStatus(jobId, "failed", {
          error: `Failed to finalize render file: ${(renameErr as Error).message}`
        });
        resolve(updated);
        return;
      }

      const stat = fs.statSync(finalFilePath);
      try {
        await putObjectFromFile(
          exportObjectKey(projectId, finalFileName),
          finalFilePath,
          "video/mp4"
        );
      } catch (uploadErr) {
        const updated = await renderJobService.updateRenderJobStatus(jobId, "failed", {
          error: `Failed to upload rendered output to S3: ${(uploadErr as Error).message}`
        });
        resolve(updated);
        return;
      }

      const updated = await renderJobService.updateRenderJobStatus(jobId, "completed", {
        progress: 100,
        outputMetadata: {
          outputFileName: finalFileName,
          fileSizeBytes: stat.size,
          duration: verifyResult.metadata?.duration,
          format: verifyResult.metadata?.format
        }
      });
      resolve(updated);
    });
  }).finally(async () => {
    if (graph) await fs.promises.rm(graphFile,{force:true});
    if (animation) await fs.promises.rm(path.join(renderDir,animationFile), {force:true});
  });
}
