import type { TranscriptData } from "../analysis/types.js";
import type { CaptionEdit, Clip, Timeline, Track } from "./types.js";
import { validateTimeline } from "./validation.js";

export interface DerivedShortSequence {
  id: string;
  index: number;
  title: string;
  reason: string;
  masterStart: number;
  masterEnd: number;
  timeline: Timeline;
}

export interface DeriveShortsResult {
  shorts: DerivedShortSequence[];
  requested: number;
  limitationReason?: string;
}

interface ProjectedMasterCue {
  id: string;
  masterStart: number;
  masterEnd: number;
  text: string;
}

interface CandidateWindow {
  id: string;
  start: number;
  end: number;
  title: string;
  reason: string;
  score: number;
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

function projectMasterDialogueCues(
  masterTimeline: Timeline,
  transcripts: Map<string, TranscriptData>
): ProjectedMasterCue[] {
  const enabledTracks = masterTimeline.tracks.filter((t) => t.enabled !== false && t.role !== "broll" && t.role !== "music");
  const audioDialogue = enabledTracks.filter((t) => t.type === "audio" && t.clips.length > 0);
  const dialogueTracks = audioDialogue.length > 0 ? audioDialogue : enabledTracks.filter((t) => t.type === "video" && t.clips.length > 0);

  const editsByKey = new Map<string, CaptionEdit>();
  for (const edit of masterTimeline.settings.captionEdits ?? []) {
    editsByKey.set(`${edit.assetId}:${edit.segmentId}`, edit);
  }

  const clips = dialogueTracks
    .flatMap((t) => t.clips)
    .slice()
    .sort((a, b) => a.timelineStart - b.timelineStart);

  const projected: ProjectedMasterCue[] = [];
  for (const clip of clips) {
    const tx = transcripts.get(clip.assetId);
    if (!tx?.segments?.length) continue;

    for (const seg of tx.segments) {
      const edit = editsByKey.get(`${clip.assetId}:${seg.id}`);
      const segStart = edit?.start ?? seg.start;
      const segEnd = edit?.end ?? seg.end;
      const text = (edit?.text ?? seg.text ?? "").trim();
      if (!text || !Number.isFinite(segStart) || !Number.isFinite(segEnd)) continue;

      const overlapStart = Math.max(segStart, clip.sourceStart);
      const overlapEnd = Math.min(segEnd, clip.sourceEnd);
      if (overlapEnd - overlapStart <= 0.08) continue;

      const masterStart = round3(clip.timelineStart + (overlapStart - clip.sourceStart));
      const masterEnd = round3(clip.timelineStart + (overlapEnd - clip.sourceStart));
      projected.push({
        id: `${clip.id}:${seg.id}`,
        masterStart,
        masterEnd,
        text
      });
    }
  }

  return projected.sort((a, b) => a.masterStart - b.masterStart);
}

function scoreWindow(cues: ProjectedMasterCue[]): CandidateWindow | null {
  if (!cues.length) return null;
  const start = cues[0].masterStart;
  const end = cues[cues.length - 1].masterEnd;
  const duration = round3(end - start);
  const fullText = cues.map((c) => c.text).join(" ").trim();
  const words = fullText.split(/\s+/u).filter(Boolean);
  if (duration < 1.5 || words.length < 3) return null;

  const firstText = cues[0].text;
  const lastText = cues[cues.length - 1].text;
  const hookMatch = firstText.match(/[?？]|\b(why|how|secret|mistake|instead|learned|surprising|important|never|stop|actually)\b/i);
  const complete = /[.!?。！？]$/.test(lastText);
  const wps = words.length / Math.max(0.5, duration);
  const score = (hookMatch ? 2.4 : 0) + (complete ? 1.0 : 0) + Math.min(1.2, wps / 2.8) + (duration >= 5 && duration <= 40 ? 0.5 : 0);

  const reasons: string[] = [];
  if (hookMatch) {
    reasons.push(firstText.includes("?") ? "Question hook" : `Hook trigger ('${hookMatch[0]}')`);
  }
  if (start > 25) reasons.push(`Mid-sequence moment at ${start.toFixed(1)}s`);
  if (complete) reasons.push("Complete sentence ending");
  reasons.push(`${duration.toFixed(1)}s edited master window`);

  const snippet = firstText.split(/\s+/).slice(0, 9).join(" ");
  return {
    id: `short_${cues[0].id}`,
    start,
    end,
    title: snippet + (firstText.split(/\s+/).length > 9 ? "…" : ""),
    reason: reasons.join(" · "),
    score
  };
}

function sliceTimelineWindow(
  master: Timeline,
  shortId: string,
  wStart: number,
  wEnd: number
): Timeline {
  const usedAssets = new Set<string>();
  const tracks: Track[] = [];

  for (const track of master.tracks) {
    if (track.enabled === false) continue;
    const slicedClips: Clip[] = [];
    for (const clip of track.clips) {
      const clipDur = clip.sourceEnd - clip.sourceStart;
      const clipEnd = clip.timelineStart + clipDur;
      const oStart = Math.max(wStart, clip.timelineStart);
      const oEnd = Math.min(wEnd, clipEnd);
      if (oEnd - oStart < 0.05) continue;

      const sStart = round3(clip.sourceStart + (oStart - clip.timelineStart));
      const sEnd = round3(clip.sourceStart + (oEnd - clip.timelineStart));
      if (sEnd <= sStart) continue;

      usedAssets.add(clip.assetId);
      slicedClips.push({
        ...clip,
        id: `${shortId}_${clip.id}_${slicedClips.length}`,
        effects: clip.effects ? { ...clip.effects } : undefined,
        sourceStart: sStart,
        sourceEnd: sEnd,
        timelineStart: round3(oStart - wStart)
      });
    }

    if (slicedClips.length > 0) {
      tracks.push({
        ...track,
        clips: slicedClips
      });
    }
  }

  const shiftedRanges = (master.settings.captionStyleRanges ?? [])
    .map((r) => ({
      ...r,
      start: round3(Math.max(wStart, r.start) - wStart),
      end: round3(Math.min(wEnd, r.end) - wStart)
    }))
    .filter((r) => r.end > r.start);

  const shiftedMotionItems = (master.settings.motionItems ?? [])
    .map((m) => {
      const mStart = m.start;
      const mEnd = m.start + m.duration;
      const oStart = Math.max(wStart, mStart);
      const oEnd = Math.min(wEnd, mEnd);
      const dur = round3(oEnd - oStart);
      if (dur <= 0.1) return null;
      const maxFadeTotal = Math.floor(dur * 1000);
      let enterMs = m.animation.enterMs;
      let exitMs = m.animation.exitMs;
      if (enterMs + exitMs > maxFadeTotal) {
        const ratio = maxFadeTotal / Math.max(1, enterMs + exitMs);
        enterMs = Math.floor(enterMs * ratio);
        exitMs = Math.floor(exitMs * ratio);
      }
      return {
        ...m,
        id: `${shortId}_${m.id}`,
        start: round3(oStart - wStart),
        duration: dur,
        position: { ...m.position },
        style: { ...m.style },
        animation: { enterMs, exitMs }
      };
    })
    .filter((m): m is NonNullable<typeof m> => m !== null);

  const now = new Date().toISOString();
  const shortTl: Timeline = {
    id: `${master.id}_${shortId}`,
    projectId: master.projectId,
    tracks,
    settings: {
      ...master.settings,
      width: 1080,
      height: 1920,
      cropXOffset: master.settings.cropXOffset ?? 0,
      floatingCaptions: master.settings.floatingCaptions ?? true,
      captionEdits: master.settings.captionEdits?.filter((e) => usedAssets.has(e.assetId)),
      captionStyleRanges: shiftedRanges.length ? shiftedRanges : undefined,
      motionItems: shiftedMotionItems.length ? shiftedMotionItems : undefined
    },
    revision: 1,
    createdAt: now,
    updatedAt: now
  };

  const validation = validateTimeline(shortTl);
  if (!validation.valid) {
    const details = validation.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
    throw new Error(`Derived portrait Short timeline failed validation: ${details}`);
  }
  return shortTl;
}

/**
 * Derives up to `maxShorts` independently editable 9:16 portrait Short sequences from
 * the edited master timeline. Excludes cut/deleted takes and inherits overlays, effects, mix, and captions.
 */
export function deriveShortsFromEditedTimeline(
  masterTimeline: Timeline,
  transcripts: Map<string, TranscriptData>,
  options?: { maxShorts?: number; minDuration?: number; maxDuration?: number; idGenerator?: () => string }
): DeriveShortsResult {
  const maxShorts = options?.maxShorts ?? 3;
  const maxDuration = options?.maxDuration ?? 45;
  const minDuration = options?.minDuration ?? 2.0;

  const cues = projectMasterDialogueCues(masterTimeline, transcripts);
  if (cues.length === 0) {
    return {
      shorts: [],
      requested: maxShorts,
      limitationReason: "No transcribed dialogue overlaps the active master timeline clips. Transcribe your footage first."
    };
  }

  const rawWindows: CandidateWindow[] = [];
  let group: ProjectedMasterCue[] = [];
  const flush = () => {
    const cand = scoreWindow(group);
    if (cand && cand.end - cand.start >= minDuration) {
      rawWindows.push(cand);
    }
    group = [];
  };

  for (const cue of cues) {
    if (
      group.length > 0 &&
      (cue.masterStart - group[group.length - 1].masterEnd > 2.0 || cue.masterEnd - group[0].masterStart > maxDuration)
    ) {
      flush();
    }
    group.push(cue);
    if (cue.masterEnd - group[0].masterStart >= 14 && /[.!?。！？]$/.test(cue.text)) {
      flush();
    }
  }
  flush();

  // Pick top non-overlapping candidates
  const chosen: CandidateWindow[] = [];
  for (const cand of [...rawWindows].sort((a, b) => b.score - a.score || a.start - b.start)) {
    if (chosen.every((existing) => cand.end <= existing.start || cand.start >= existing.end)) {
      chosen.push(cand);
    }
    if (chosen.length === maxShorts) break;
  }

  // Fallback partition by distinct cue groups if continuous dialogue produced fewer than maxShorts chunks
  if (chosen.length < maxShorts && cues.length >= maxShorts) {
    const step = Math.ceil(cues.length / maxShorts);
    const partitioned: CandidateWindow[] = [];
    for (let i = 0; i < cues.length && partitioned.length < maxShorts; i += step) {
      const slice = cues.slice(i, Math.min(cues.length, i + step));
      const w = scoreWindow(slice);
      if (w && w.end - w.start >= minDuration) {
        if (partitioned.every((p) => w.end <= p.start || w.start >= p.end)) {
          partitioned.push(w);
        }
      }
    }
    if (partitioned.length > chosen.length) {
      chosen.splice(0, chosen.length, ...partitioned);
    }
  }

  chosen.sort((a, b) => a.start - b.start);

  const shorts: DerivedShortSequence[] = chosen.map((w, idx) => {
    const shortId = options?.idGenerator ? options.idGenerator() : `short_${idx + 1}`;
    return {
      id: shortId,
      index: idx + 1,
      title: w.title || `Short ${idx + 1}`,
      reason: w.reason,
      masterStart: w.start,
      masterEnd: w.end,
      timeline: sliceTimelineWindow(masterTimeline, shortId, w.start, w.end)
    };
  });

  let limitationReason: string | undefined;
  if (shorts.length < maxShorts) {
    limitationReason =
      shorts.length === 0
        ? `No continuous spoken moments of >= ${minDuration}s remained in the edited master timeline.`
        : `Only ${shorts.length} distinct spoken moment(s) of >= ${minDuration}s were available in the edited master timeline.`;
  }

  return { shorts, requested: maxShorts, ...(limitationReason ? { limitationReason } : {}) };
}
