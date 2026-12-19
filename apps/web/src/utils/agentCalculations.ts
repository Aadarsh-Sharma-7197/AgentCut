import type {
  ProposedOperation,
  Timeline,
  Track,
  Clip,
  MediaAsset
} from "@agentcut/shared";
import { validStylePatch } from "@agentcut/shared";

function captionChanges(op: ProposedOperation): string {
  const changes: string[] = [];
  if (typeof op.params.captionText === "string") changes.push(op.params.captionText);
  const style = op.params.captionStyle;
  if (validStylePatch(style)) {
    for (const [key, value] of Object.entries(style)) {
      const unit = key === "duration" ? " ms" : ["outline", "position", "size"].includes(key) ? "%" : "";
      changes.push(`${key} · ${value}${unit}`);
    }
  }
  const range = op.timeRange;
  if (range?.sourceStart !== undefined) changes.push(`Source in · ${range.sourceStart}s`);
  if (range?.sourceEnd !== undefined) changes.push(`Source out · ${range.sourceEnd}s`);
  return changes.join("  /  ") || "Enable captions from the transcript.";
}

export interface OperationDiffSummary {
  opId: string;
  typeLabel: string;
  rawType: string;
  description: string;
  explanation?: string;
  targetTrackName: string;
  targetClipName?: string;
  before?: {
    timelineStart?: number;
    timelineEnd?: number;
    duration?: number;
    sourceRange?: string;
    trackName?: string;
  };
  after?: {
    timelineStart?: number;
    timelineEnd?: number;
    duration?: number;
    sourceRange?: string;
    trackName?: string;
    segment2?: {
      timelineStart: number;
      duration: number;
      sourceRange: string;
    };
  };
  deltaSummary: string;
  warnings: string[];
}

function formatSec(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.floor((seconds % 1) * 1000);
  const pad = (n: number, w = 2) => n.toString().padStart(w, "0");
  return `${pad(m)}:${pad(s)}.${pad(ms, 3)}`;
}

function findClipAndTrack(
  timeline: Timeline | null,
  clipId?: string
): { clip: Clip; track: Track } | null {
  if (!timeline || !clipId) return null;
  for (const track of timeline.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) {
      return { clip, track };
    }
  }
  return null;
}

function findTrack(timeline: Timeline | null, trackId?: string): Track | null {
  if (!timeline || !trackId) return null;
  return timeline.tracks.find((t) => t.id === trackId) || null;
}

/**
 * Derives a human-readable comparison and preview diff for a proposed operation
 * against the current live timeline state. Never mutates the timeline.
 */
export function deriveOperationDiff(
  op: ProposedOperation,
  timeline: Timeline | null,
  mediaAssets: MediaAsset[] = []
): OperationDiffSummary {
  const warnings: string[] = [];
  const assetMap = new Map<string, MediaAsset>(mediaAssets.map((a) => [a.id, a]));

  const found = findClipAndTrack(timeline, op.clipId);
  const explicitTrack = findTrack(timeline, op.trackId);
  const track = found?.track || explicitTrack;
  const clip = found?.clip;

  const trackName = track?.name || (op.trackId ? `Track ${op.trackId}` : "Unspecified Track");
  const asset = clip ? assetMap.get(clip.assetId) : op.assetId ? assetMap.get(op.assetId) : undefined;
  const clipName = clip?.name || asset?.originalName || (clip ? `Clip (${clip.id.slice(0, 8)})` : op.clipId ? `Clip ${op.clipId}` : undefined);

  switch (op.type) {
    case "split_clip": {
      const splitTime =
        typeof op.params?.splitTime === "number"
          ? op.params.splitTime
          : typeof op.timeRange?.timelineStart === "number"
          ? op.timeRange.timelineStart
          : typeof op.params?.time === "number"
          ? op.params.time
          : undefined;

      if (!clip) {
        warnings.push(`Target clip '${op.clipId || "unknown"}' not found on current timeline.`);
        return {
          opId: op.id,
          typeLabel: "Split Clip",
          rawType: op.type,
          description: op.description || `Split clip at ${splitTime !== undefined ? formatSec(splitTime) : "specified time"}`,
          explanation: op.explanation,
          targetTrackName: trackName,
          targetClipName: clipName,
          deltaSummary: `Split target not located on current timeline.`,
          warnings
        };
      }

      const origDuration = clip.sourceEnd - clip.sourceStart;
      const before = {
        timelineStart: clip.timelineStart,
        timelineEnd: clip.timelineStart + origDuration,
        duration: origDuration,
        sourceRange: `${clip.sourceStart.toFixed(2)}s – ${clip.sourceEnd.toFixed(2)}s`,
        trackName
      };

      if (splitTime === undefined) {
        warnings.push("Operation missing split time parameter.");
        return {
          opId: op.id,
          typeLabel: "Split Clip",
          rawType: op.type,
          description: op.description || "Split clip",
          explanation: op.explanation,
          targetTrackName: trackName,
          targetClipName: clipName,
          before,
          deltaSummary: "Missing split time parameter",
          warnings
        };
      }

      const clipTimelineEnd = clip.timelineStart + origDuration;
      if (splitTime <= clip.timelineStart || splitTime >= clipTimelineEnd) {
        warnings.push(`Split time ${formatSec(splitTime)} is outside clip boundaries [${formatSec(clip.timelineStart)} – ${formatSec(clipTimelineEnd)}].`);
      }

      const seg1Duration = Math.max(0, splitTime - clip.timelineStart);
      const seg2Duration = Math.max(0, origDuration - seg1Duration);
      const splitSourceOffset = clip.sourceStart + seg1Duration;

      const after = {
        timelineStart: clip.timelineStart,
        timelineEnd: splitTime,
        duration: seg1Duration,
        sourceRange: `${clip.sourceStart.toFixed(2)}s – ${splitSourceOffset.toFixed(2)}s`,
        trackName,
        segment2: {
          timelineStart: splitTime,
          duration: seg2Duration,
          sourceRange: `${splitSourceOffset.toFixed(2)}s – ${clip.sourceEnd.toFixed(2)}s`
        }
      };

      return {
        opId: op.id,
        typeLabel: "Split Clip",
        rawType: op.type,
        description: op.description || `Split ${clipName} at ${formatSec(splitTime)}`,
        explanation: op.explanation,
        targetTrackName: trackName,
        targetClipName: clipName,
        before,
        after,
        deltaSummary: `Splits 1 clip (${origDuration.toFixed(2)}s) into 2 segments (${seg1Duration.toFixed(2)}s + ${seg2Duration.toFixed(2)}s) at ${formatSec(splitTime)}`,
        warnings
      };
    }

    case "trim_clip": {
      if (!clip) {
        warnings.push(`Target clip '${op.clipId || "unknown"}' not found on current timeline.`);
        return {
          opId: op.id,
          typeLabel: "Trim Clip",
          rawType: op.type,
          description: op.description || "Trim clip",
          explanation: op.explanation,
          targetTrackName: trackName,
          targetClipName: clipName,
          deltaSummary: "Target clip not found on live timeline.",
          warnings
        };
      }

      const origDuration = clip.sourceEnd - clip.sourceStart;
      const before = {
        timelineStart: clip.timelineStart,
        timelineEnd: clip.timelineStart + origDuration,
        duration: origDuration,
        sourceRange: `${clip.sourceStart.toFixed(2)}s – ${clip.sourceEnd.toFixed(2)}s`,
        trackName
      };

      const newSourceStart =
        typeof op.params?.newSourceStart === "number"
          ? op.params.newSourceStart
          : typeof op.params?.sourceStart === "number"
          ? op.params.sourceStart
          : typeof op.timeRange?.sourceStart === "number"
          ? op.timeRange.sourceStart
          : clip.sourceStart;

      const newSourceEnd =
        typeof op.params?.newSourceEnd === "number"
          ? op.params.newSourceEnd
          : typeof op.params?.sourceEnd === "number"
          ? op.params.sourceEnd
          : typeof op.timeRange?.sourceEnd === "number"
          ? op.timeRange.sourceEnd
          : clip.sourceEnd;

      const newDuration = Math.max(0, newSourceEnd - newSourceStart);
      const deltaDuration = newDuration - origDuration;
      const deltaSign = deltaDuration >= 0 ? "+" : "";

      // Left trim shifts timelineStart
      const deltaLeft = newSourceStart - clip.sourceStart;
      const newTimelineStart = clip.timelineStart + deltaLeft;

      const after = {
        timelineStart: newTimelineStart,
        timelineEnd: newTimelineStart + newDuration,
        duration: newDuration,
        sourceRange: `${newSourceStart.toFixed(2)}s – ${newSourceEnd.toFixed(2)}s`,
        trackName
      };

      return {
        opId: op.id,
        typeLabel: "Trim Clip",
        rawType: op.type,
        description: op.description || `Trim ${clipName} to ${newSourceStart.toFixed(2)}s–${newSourceEnd.toFixed(2)}s`,
        explanation: op.explanation,
        targetTrackName: trackName,
        targetClipName: clipName,
        before,
        after,
        deltaSummary: `Duration: ${origDuration.toFixed(2)}s → ${newDuration.toFixed(2)}s (${deltaSign}${deltaDuration.toFixed(2)}s)`,
        warnings
      };
    }

    case "move_clip": {
      if (!clip) {
        warnings.push(`Target clip '${op.clipId || "unknown"}' not found on current timeline.`);
        return {
          opId: op.id,
          typeLabel: "Move Clip",
          rawType: op.type,
          description: op.description || "Move clip",
          explanation: op.explanation,
          targetTrackName: trackName,
          targetClipName: clipName,
          deltaSummary: "Target clip not found on live timeline.",
          warnings
        };
      }

      const origDuration = clip.sourceEnd - clip.sourceStart;
      const before = {
        timelineStart: clip.timelineStart,
        timelineEnd: clip.timelineStart + origDuration,
        duration: origDuration,
        sourceRange: `${clip.sourceStart.toFixed(2)}s – ${clip.sourceEnd.toFixed(2)}s`,
        trackName
      };

      const newStart =
        typeof op.params?.newTimelineStart === "number"
          ? op.params.newTimelineStart
          : typeof op.params?.timelineStart === "number"
          ? op.params.timelineStart
          : typeof op.timeRange?.timelineStart === "number"
          ? op.timeRange.timelineStart
          : clip.timelineStart;

      const destTrackId = typeof op.params?.targetTrackId === "string" ? op.params.targetTrackId : op.trackId || clip.trackId;
      const destTrack = findTrack(timeline, destTrackId);
      const destTrackName = destTrack?.name || (destTrackId ? `Track ${destTrackId}` : trackName);

      const after = {
        timelineStart: newStart,
        timelineEnd: newStart + origDuration,
        duration: origDuration,
        sourceRange: `${clip.sourceStart.toFixed(2)}s – ${clip.sourceEnd.toFixed(2)}s`,
        trackName: destTrackName
      };

      const trackChanged = destTrackId !== clip.trackId;
      const deltaSummary = trackChanged
        ? `Moves from ${formatSec(clip.timelineStart)} on '${trackName}' → ${formatSec(newStart)} on '${destTrackName}'`
        : `Moves start time: ${formatSec(clip.timelineStart)} → ${formatSec(newStart)}`;

      return {
        opId: op.id,
        typeLabel: "Move Clip",
        rawType: op.type,
        description: op.description || `Move ${clipName} to ${formatSec(newStart)}`,
        explanation: op.explanation,
        targetTrackName: destTrackName,
        targetClipName: clipName,
        before,
        after,
        deltaSummary,
        warnings
      };
    }

    case "add_music_bed":
      return {opId:op.id,typeLabel:"Add music bed",targetTrackName:"Audio",
        rawType:op.type,description:op.description,deltaSummary:op.description,warnings};
    case "set_audio_mix": {
      const details = [
        typeof op.params.dialogue === "number" ? `dialogue ${Math.round(op.params.dialogue * 100)}%` : null,
        typeof op.params.music === "number" ? `music ${Math.round(op.params.music * 100)}%` : null,
        typeof op.params.duck === "boolean" ? `ducking ${op.params.duck ? "on" : "off"}` : null,
        typeof op.params.noiseReduction === "boolean" ? `noise reduction ${op.params.noiseReduction ? "on" : "off"}` : null,
        typeof op.params.normalizeLoudness === "boolean" ? `loudness normalization ${op.params.normalizeLoudness ? "on" : "off"}` : null,
        typeof op.params.fadeIn === "number" ? `fade in ${op.params.fadeIn}s` : null,
        typeof op.params.fadeOut === "number" ? `fade out ${op.params.fadeOut}s` : null
      ].filter(Boolean).join(" · ");
      return {
        opId:op.id,
        typeLabel:"Audio mix",
        targetTrackName:"Audio",
        rawType:op.type,
        description:op.description,
        deltaSummary: details || op.description,
        warnings
      };
    }
    case "set_clip_effects":
      return {opId:op.id,typeLabel:"Clip effects",targetTrackName:trackName,targetClipName:clipName,rawType:op.type,description:op.description,
        deltaSummary:Object.entries(op.params).map(([key,value]) => key === "monochrome" ? `Black & white ${Number(value)*100}%` :
          ["warmth","contrast","zoom","vignette"].includes(key) ? `${key} ${Math.round(Number(value)*100)}%` : key==="transition" ? `Incoming cut: ${value}` :
          `${key==="transitionSeconds"?"Transition duration":key === "fadeIn" ? "Fade from black" : "Fade to black"} ${value}s`).join(" · "),warnings};
    case "edit_caption":
      return {opId:op.id,typeLabel:"Edit caption",targetTrackName:"Captions",rawType:op.type,description:`Source cue ${op.params.segmentId}`,
        deltaSummary:captionChanges(op),warnings};
    case "insert_source_range": {
      const sStart = op.timeRange?.sourceStart ?? 0;
      const sEnd = op.timeRange?.sourceEnd ?? sStart;
      const tStart = op.timeRange?.timelineStart ?? 0;
      const dur = Math.max(0, sEnd - sStart);
      const srcAsset = op.assetId ? assetMap.get(op.assetId) : undefined;
      return {
        opId: op.id,
        typeLabel: "Insert Segment",
        rawType: op.type,
        description: op.description,
        explanation: op.explanation,
        targetTrackName: trackName,
        targetClipName: srcAsset?.originalName ?? op.assetId,
        after: {
          timelineStart: tStart,
          timelineEnd: tStart + dur,
          duration: dur,
          sourceRange: `${formatSec(sStart)} – ${formatSec(sEnd)}`,
          trackName
        },
        deltaSummary: `Insert ${formatSec(sStart)}–${formatSec(sEnd)} at ${formatSec(tStart)}${op.params?.ripple ? " (ripple shift later clips)" : ""}`,
        warnings
      };
    }
    case "add_broll_overlay":
      return {opId:op.id,typeLabel:"B-roll overlay",targetTrackName:"B-roll",rawType:op.type,description:op.description,
        deltaSummary:`Cover the picture at ${op.timeRange?.timelineStart}s and retain the original audio.`,warnings};
    case "add_floating_captions":
      return {opId:op.id,typeLabel:"Floating captions",targetTrackName:"Sequence",rawType:op.type,
        description:op.timeRange?.timelineEnd !== undefined ? `Timeline ${op.timeRange.timelineStart ?? 0}s to ${op.timeRange.timelineEnd}s` : "Sequence captions",
        deltaSummary:captionChanges(op),warnings};
    case "add_motion_item": {
      const start = typeof op.timeRange?.timelineStart === "number" ? op.timeRange.timelineStart : Number(op.params.start ?? 0);
      const duration = typeof op.params.duration === "number"
        ? op.params.duration
        : (typeof op.timeRange?.timelineStart === "number" && typeof op.timeRange?.timelineEnd === "number"
          ? Math.max(0.2, op.timeRange.timelineEnd - op.timeRange.timelineStart)
          : 2.4);
      const headline = typeof op.params.text === "string" ? op.params.text : op.description;
      return {
        opId: op.id,
        typeLabel: "Add Callout",
        rawType: op.type,
        description: op.description || `Add callout "${headline}"`,
        explanation: op.explanation,
        targetTrackName: "Graphics",
        after: {
          timelineStart: start,
          timelineEnd: start + duration,
          duration
        },
        deltaSummary: `Callout "${headline}" (${formatSec(start)} – ${formatSec(start + duration)})`,
        warnings
      };
    }
    case "update_motion_item": {
      const motionId = typeof op.params.motionId === "string" ? op.params.motionId : "";
      const existing = timeline?.settings.motionItems?.find((m) => m.id === motionId);
      const nextStart = typeof op.timeRange?.timelineStart === "number"
        ? op.timeRange.timelineStart
        : (typeof op.params.start === "number" ? op.params.start : existing?.start);
      const nextDuration = typeof op.params.duration === "number" ? op.params.duration : existing?.duration;
      return {
        opId: op.id,
        typeLabel: "Update Callout",
        rawType: op.type,
        description: op.description || `Update callout ${existing?.text ? `"${existing.text}"` : motionId}`,
        explanation: op.explanation,
        targetTrackName: "Graphics",
        ...(existing ? {
          before: {
            timelineStart: existing.start,
            timelineEnd: existing.start + existing.duration,
            duration: existing.duration
          }
        } : {}),
        ...(nextStart !== undefined && nextDuration !== undefined ? {
          after: {
            timelineStart: nextStart,
            timelineEnd: nextStart + nextDuration,
            duration: nextDuration
          }
        } : {}),
        deltaSummary: typeof op.params.text === "string" ? `Update text to "${op.params.text}"` : op.description,
        warnings
      };
    }
    case "remove_motion_item": {
      const motionId = typeof op.params.motionId === "string" ? op.params.motionId : "";
      const existing = timeline?.settings.motionItems?.find((m) => m.id === motionId);
      return {
        opId: op.id,
        typeLabel: "Remove Callout",
        rawType: op.type,
        description: op.description || `Remove callout ${existing?.text ? `"${existing.text}"` : motionId}`,
        explanation: op.explanation,
        targetTrackName: "Graphics",
        ...(existing ? {
          before: {
            timelineStart: existing.start,
            timelineEnd: existing.start + existing.duration,
            duration: existing.duration
          }
        } : {}),
        deltaSummary: existing ? `Removes callout "${existing.text}"` : `Removes callout ${motionId}`,
        warnings
      };
    }
    case "delete_clip": {
      if (!clip) {
        warnings.push(`Target clip '${op.clipId || "unknown"}' not found on current timeline.`);
        return {
          opId: op.id,
          typeLabel: "Delete Clip",
          rawType: op.type,
          description: op.description || `Delete clip ${op.clipId || ""}`,
          explanation: op.explanation,
          targetTrackName: trackName,
          targetClipName: clipName,
          deltaSummary: "Target clip not found on live timeline.",
          warnings
        };
      }

      const origDuration = clip.sourceEnd - clip.sourceStart;
      const before = {
        timelineStart: clip.timelineStart,
        timelineEnd: clip.timelineStart + origDuration,
        duration: origDuration,
        sourceRange: `${clip.sourceStart.toFixed(2)}s – ${clip.sourceEnd.toFixed(2)}s`,
        trackName
      };

      return {
        opId: op.id,
        typeLabel: "Delete Clip",
        rawType: op.type,
        description: op.description || `Delete ${clipName} from ${trackName}`,
        explanation: op.explanation,
        targetTrackName: trackName,
        targetClipName: clipName,
        before,
        deltaSummary: `Removes clip entirely (frees ${origDuration.toFixed(2)}s interval [${formatSec(clip.timelineStart)} – ${formatSec(clip.timelineStart + origDuration)}])`,
        warnings
      };
    }

    case "remove_silence": {
      const silenceStart = typeof op.params?.start === "number" ? op.params.start : typeof op.timeRange?.sourceStart === "number" ? op.timeRange.sourceStart : 0;
      const silenceEnd = typeof op.params?.end === "number" ? op.params.end : typeof op.timeRange?.sourceEnd === "number" ? op.timeRange.sourceEnd : 0;
      const silenceDuration = Math.max(0, silenceEnd - silenceStart);

      return {
        opId: op.id,
        typeLabel: "Remove Silence",
        rawType: op.type,
        description: op.description || `Cut silence interval [${formatSec(silenceStart)} – ${formatSec(silenceEnd)}]`,
        explanation: op.explanation,
        targetTrackName: trackName,
        targetClipName: clipName,
        deltaSummary: `Cuts ${silenceDuration.toFixed(2)}s silent interval and ripples downstream clips left`,
        warnings
      };
    }

    default: {
      // Graceful fallback for unknown or future operation types
      return {
        opId: op.id,
        typeLabel: `Operation: ${String(op.type || "unknown")}`,
        rawType: String(op.type || "unknown"),
        description: op.description || `Execute operation '${op.type}'`,
        explanation: op.explanation,
        targetTrackName: trackName,
        targetClipName: clipName,
        deltaSummary: `Custom parameter changes: ${JSON.stringify(op.params || {})}`,
        warnings
      };
    }
  }
}

