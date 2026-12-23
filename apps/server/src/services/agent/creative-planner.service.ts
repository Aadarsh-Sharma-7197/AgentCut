import type { DirectedShot } from "./auto-stock.js";
import crypto from "node:crypto";
import {
  captionLooks,
  executeEditingPlan,
  sanitizeMotionText,
  MAX_MOTION_TEXT_LENGTH,
  type AgentEditingPlan,
  type BriefMood,
  type BriefPacing,
  type CaptionStyle,
  type CreativeBrief,
  type CreativeDraft,
  type CreativeDraftVariant,
  type DurationTargetMode,
  type MediaAsset,
  type MediaAssetRole,
  type ProposedOperation,
  type ProtectedRange,
  type ReferenceStyleAnalysis,
  type SceneDetectionArtifact,
  type SilenceDetectionArtifact,
  type StoryBeat,
  type Timeline,
  type TranscriptData,
  type TranscriptSegment
} from "@agentcut/shared";
import { computePlanHash } from "./plan-hash.js";
import { rankOwnedCutawayCandidates, type CutawayAssetEvidence } from "./cutaway-ranker.service.js";
import { planMotionOpportunities, type AssembledBeatWindow } from "./motion-planner.service.js";
import type { BeatAnalysisResult } from "../beat-analysis.js";

export interface CreativePlanInput {
  projectId: string;
  baseTimeline: Timeline;
  prompt: string;
  assets: MediaAsset[];
  transcripts: Map<string, TranscriptData>;
  scenes: Map<string, SceneDetectionArtifact>;
  silences: Map<string, SilenceDetectionArtifact>;
  referenceStyle?: ReferenceStyleAnalysis;
  soundtrackBeats?: BeatAnalysisResult;
  suggestBroll?: boolean;
  createMotionGraphics?: boolean;
  portraitBands?: Map<string,number>;
  directedShots?: DirectedShot[];
  explicitFormat?: "9:16" | "16:9" | "1:1";
  explicitDuration?: number;
  lockedRanges?: ProtectedRange[];
  verifiedCutaways?: Map<string, { sourceStart: number; visuallyConfirmed: boolean; reason?: string }>;
}

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export function buildCreativeBrief(input: CreativePlanInput): CreativeBrief {
  const prompt = input.prompt.trim();
  const fieldProvenance: CreativeBrief["fieldProvenance"] = {};

  // 1. Output format (explicit overrides inferred)
  let outputFormat: CreativeBrief["outputFormat"] = input.explicitFormat ?? "16:9";
  if (input.explicitFormat) {
    fieldProvenance.outputFormat = "explicit";
  } else if (/\b(9\s*:\s*16|vertical|reel|reels|short|shorts|tiktok|portrait)\b/i.test(prompt)) {
    outputFormat = "9:16";
    fieldProvenance.outputFormat = "inferred";
  } else if (/\b(1\s*:\s*1|square)\b/i.test(prompt)) {
    outputFormat = "1:1";
    fieldProvenance.outputFormat = "inferred";
  } else if ((input.baseTimeline.settings.height ?? 1080) > (input.baseTimeline.settings.width ?? 1920)) {
    outputFormat = "9:16";
    fieldProvenance.outputFormat = "inferred";
  } else {
    fieldProvenance.outputFormat = "inferred";
  }

  // 2. Target duration + explicit tolerance mode (approximate vs maximum vs exact)
  const durMatch = prompt.match(/\b(\d{1,3})\s*(?:-|\s)?(?:s|sec|secs|second|seconds)\b/i);
  let targetDurationSeconds = input.explicitDuration;
  if (targetDurationSeconds !== undefined) {
    fieldProvenance.targetDurationSeconds = "explicit";
  } else if (durMatch && !/\bfirst\s+\d+\s+seconds?\b/i.test(prompt)) {
    targetDurationSeconds = clamp(Number(durMatch[1]), 6, 300);
    fieldProvenance.targetDurationSeconds = "explicit";
  } else if (outputFormat === "9:16") {
    targetDurationSeconds = 35;
    fieldProvenance.targetDurationSeconds = "inferred";
  }

  let durationMode: DurationTargetMode = "approximate";
  if (/\b(?:exact(?:ly)?|strictly)\s+\d{1,3}\s*(?:-|\s)?(?:s|sec|secs|second|seconds)\b/i.test(prompt)) {
    durationMode = "exact";
  } else if (/\b(?:under|max(?:imum)?|at\s+most|within|no\s+longer\s+than)\s+\d{1,3}\s*(?:-|\s)?(?:s|sec|secs|second|seconds)\b/i.test(prompt)) {
    durationMode = "maximum";
  }

  // 3. Mood & pacing (explicit prompt outranks reference style)
  let mood: BriefMood = "balanced";
  if (/\bphonk\b/i.test(prompt)) {
    mood = "phonk";
    fieldProvenance.mood = "explicit";
  } else if (/\b(calm|gentle|soft|clean|tutorial|minimal|softer)\b/i.test(prompt)) {
    mood = "calm";
    fieldProvenance.mood = "explicit";
  } else if (/\b(punchy|energetic|fast|high[-\s]?energy|hype|tighten)\b/i.test(prompt)) {
    mood = "energetic";
    fieldProvenance.mood = "explicit";
  } else {
    fieldProvenance.mood = "inferred";
  }

  let pacing: BriefPacing =
    mood === "phonk" || mood === "energetic" ? "brisk" : mood === "calm" ? "measured" : "brisk";
  if (input.referenceStyle && fieldProvenance.mood !== "explicit") {
    pacing = input.referenceStyle.pacing;
    fieldProvenance.pacing = "reference";
  } else {
    fieldProvenance.pacing = fieldProvenance.mood === "explicit" ? "explicit" : "inferred";
  }

  // 4. Music policy & voice cleanup intent
  const noMusicExplicit = /\b(no\s+music|without\s+music|mute\s+music|remove\s+music)\b/i.test(prompt);
  const soundtrackAssets = input.assets.filter(
    (a) => a.role === "soundtrack" || (!a.videoCodec && Boolean(a.audioCodec) && a.role !== "reference")
  );
  const musicPolicy: CreativeBrief["musicPolicy"] = noMusicExplicit
    ? "none"
    : soundtrackAssets.length > 0
      ? "supplied_track"
      : "none";
  fieldProvenance.musicPolicy = noMusicExplicit ? "explicit" : "inferred";

  const noiseReduction =
    /\b(clean\s*(?:up)?\s*(?:the\s+)?(?:voice|dialogue|audio|speech)|noise\s+reduction|reduce\s+(?:background\s+)?noise|remove\s+(?:background\s+)?noise|de-?noise|voice\s+clarity)\b/i.test(
      prompt
    );
  const normalizeLoudness =
    noiseReduction ||
    /\b(normalize\s*(?:loudness|audio|volume|levels?)|even\s+out\s+volume|loudness\s+normalization)\b/i.test(prompt);
  const audioCleanupRequested = noiseReduction || normalizeLoudness;

  // 5. Caption treatment
  const noBounce = /\b(no\s+bounce|without\s+bounce|no\s+pop)\b/i.test(prompt);
  const wantYellow = /\byellow\b/i.test(prompt);
  const wantWordHighlight = /\b(highlight|word|emphasis|emphasize|punchy)\b/i.test(prompt);
  const anyWordTimings = Array.from(input.transcripts.values()).some((t) =>
    t.segments.some((s) => Array.isArray(s.words) && s.words.length > 0)
  );
  const hasDialogue = Array.from(input.transcripts.values()).some((t) => t.segments.length > 0);

  let look: CaptionStyle["look"] = wantWordHighlight ? "highlight" : mood === "calm" ? "rise" : "pop";
  let entrance: CaptionStyle["entrance"] = noBounce || mood === "calm" ? "rise" : "pop";
  if (noBounce) {
    look = wantWordHighlight ? "highlight" : "clean";
    entrance = "none";
  }
  if (!wantWordHighlight && input.referenceStyle && !noBounce) {
    look = captionLooks.includes(input.referenceStyle.suggestedCaptionStyle.look)
      ? input.referenceStyle.suggestedCaptionStyle.look
      : look;
    fieldProvenance.captionLook = "reference";
  }

  // Never cover interface detail with bottom-most overlay when lower-third / screen tutorial requested
  const position = /\b(above\s+lower\s+third|lower\s+third|above\s+ui|interface|screen\s+recording)\b/i.test(prompt)
    ? 74
    : 82;

  const captionTreatment: CreativeBrief["captionTreatment"] = {
    enabled: hasDialogue,
    look,
    entrance,
    ...(wantYellow ? { accent: "#ffdf56" } : {}),
    position,
    wordHighlightRequested: wantWordHighlight,
    alignedWordsAvailable: anyWordTimings,
    ...(wantWordHighlight && !anyWordTimings
      ? { fallbackNote: "Word timestamps unavailable; using cue-level emphasis until word alignment runs." }
      : !hasDialogue
        ? { fallbackNote: "Footage has no dialogue transcript; spoken captions omitted rather than invented." }
        : {})
  };

  // 6. Roles & Exclusions
  const sourceRoles: Record<string, MediaAssetRole> = {};
  const referenceAssetIds: string[] = [];
  for (const a of input.assets) {
    const role: MediaAssetRole =
      a.role ?? (a.videoCodec ? "main" : a.audioCodec ? "soundtrack" : "cutaway");
    sourceRoles[a.id] = role;
    if (role === "reference" || a.excludeFromExport) {
      referenceAssetIds.push(a.id);
    }
  }

  // 7. Material Conflict detection
  let conflictQuestion: string | undefined;
  const preserveLongMatch = prompt.match(/\bkeep\s+(?:the\s+)?(?:entire|full|all)\s+(\d+)\s*(?:s|sec|seconds)\b/i);
  if (preserveLongMatch && targetDurationSeconds && Number(preserveLongMatch[1]) > targetDurationSeconds + 2) {
    conflictQuestion = `You asked to keep a ${preserveLongMatch[1]}s section inside a ${targetDurationSeconds}s target. Should AgentCut extend the duration to ${preserveLongMatch[1]}s or trim that section?`;
  }

  const protectedRanges: ProtectedRange[] = [...(input.baseTimeline.settings.protectedRanges ?? []), ...(input.lockedRanges ?? [])];
  const keepFirstMatch = prompt.match(/\bkeep\s+(?:the\s+)?first\s+(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds?)\b/i);
  if (keepFirstMatch) {
    const end = Number(keepFirstMatch[1]);
    if (Number.isFinite(end) && end > 0) {
      protectedRanges.push({
        id: `lock_first_${end}`,
        timelineStart: 0,
        timelineEnd: end,
        reason: `Explicitly locked first ${end}s`,
        lockVideo: true,
        lockAudio: true,
        lockCaptions: true,
        lockEffects: true
      });
    }
  }

  return {
    version: 1,
    objective: prompt,
    outputFormat,
    targetDurationSeconds,
    durationMode,
    mood,
    pacing,
    hookPreference: /\bpayoff|result\s+first|strongest\b/i.test(prompt) ? "payoff-first" : "auto",
    captionTreatment,
    musicPolicy,
    cutawayPolicy: input.suggestBroll === false || /\bno\s+(?:b-?roll|cutaways?)\b/i.test(prompt) ? "none" : "owned_relevant",
    audioCleanupRequested,
    noiseReduction,
    normalizeLoudness,
    preferredTransition:
      mood === "calm"
        ? "dissolve"
        : input.referenceStyle && fieldProvenance.pacing === "reference"
          ? input.referenceStyle.suggestedTransition
          : "cut",
    protectedRanges,
    exclusions: ["reference_pixels", "reference_audio", "reference_logos"],
    referenceAssetIds,
    sourceRoles,
    fieldProvenance,
    ...(conflictQuestion ? { conflictQuestion } : {})
  };
}

function normalizeTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function tokenJaccard(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const x of setA) {
    if (setB.has(x)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Filters out stumbled/aborted repeated takes where a speaker immediately re-records the
 * same opening thought within a short window, keeping the complete clean take.
 */
function deduplicateRepeatedTakes(segments: TranscriptSegment[]): TranscriptSegment[] {
  const dropped = new Set<number>();
  for (let i = 0; i < segments.length; i++) {
    if (dropped.has(i)) continue;
    const tokI = normalizeTokens(segments[i].text);
    if (tokI.length < 3) continue;
    for (let j = i + 1; j < segments.length && j <= i + 3; j++) {
      if (segments[j].start - segments[i].end > 6.0) break;
      const tokJ = normalizeTokens(segments[j].text);
      if (tokJ.length < 3) continue;
      const jac = tokenJaccard(tokI, tokJ);
      const normI = segments[i].text.trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
      const normJ = segments[j].text.trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
      const isRestart = normI.length >= 12 && normJ.startsWith(normI.slice(0, 12));
      if (jac >= 0.55 || isRestart) {
        // Keep the longer / more complete later take
        if (tokJ.length >= tokI.length) {
          dropped.add(i);
          break;
        } else {
          dropped.add(j);
        }
      }
    }
  }
  return segments.filter((_, idx) => !dropped.has(idx));
}

function scoreHookCandidate(text: string, timeRatio: number, isEndScene: boolean): { score: number; reason: string } {
  let score = 0;
  const reasons: string[] = [];
  if (/[?!]|\b(secret|payoff|result|mistake|how|why|finally|best|strongest|worked|faster|cut|latency|launch)\b/i.test(text)) {
    score += 2.2;
    reasons.push("High-interest statement or payoff line");
  }
  if (/\d+(?:\.\d+)?%|\$\d+|\b\d+x\b|\b\d+\s*(?:lakh|million|sec|ms|times)\b/i.test(text)) {
    score += 1.6;
    reasons.push("Grounded metric / proof statement");
  }
  if (isEndScene || timeRatio >= 0.45) {
    score += 1.0;
    reasons.push("Mid/late payoff brought forward");
  }
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  if (words >= 5 && words <= 26) {
    score += 0.8;
  }
  return { score, reason: reasons.join(" · ") || "Strong visual & pacing beat" };
}

interface NarrativeBeatCandidate {
  beat: StoryBeat;
  score: number;
  index: number;
}

/**
 * Groups clean complete sentences into cohesive editorial units preserving natural cue
 * boundaries (no mid-sentence slicing when cues are available).
 */
function extractNarrativeBeats(params: {
  assetId: string;
  baseStart: number;
  baseEnd: number;
  transcript?: TranscriptData;
  scenes?: SceneDetectionArtifact;
  objective: string;
  captionEnabled: boolean;
}): NarrativeBeatCandidate[] {
  const { assetId, baseStart, baseEnd, transcript, scenes, objective, captionEnabled } = params;
  const baseDur = Math.max(1, baseEnd - baseStart);
  const rawCues = (transcript?.segments ?? []).filter(
    (c) => c.end > baseStart + 0.1 && c.start < baseEnd - 0.1 && c.text.trim().length > 0
  );

  if (rawCues.length > 0) {
    const cleanCues = deduplicateRepeatedTakes(rawCues);
    // Group cues into sentence/pause units up to ~11s without cutting across terminal clauses
    const groups: TranscriptSegment[][] = [];
    let currentGroup: TranscriptSegment[] = [];

    for (let i = 0; i < cleanCues.length; i++) {
      const cue = cleanCues[i];
      const prev = currentGroup[currentGroup.length - 1];
      const pauseGap = prev ? cue.start - prev.end : 0;
      const curSpan = prev ? cue.end - currentGroup[0].start : cue.end - cue.start;
      const prevEndedSentence = prev ? /[.!?]\s*$/.test(prev.text.trim()) : false;

      if (currentGroup.length > 0 && (pauseGap > 0.65 || (prevEndedSentence && curSpan >= 6.5) || curSpan > 12)) {
        groups.push(currentGroup);
        currentGroup = [cue];
      } else {
        currentGroup.push(cue);
      }
    }
    if (currentGroup.length > 0) {
      groups.push(currentGroup);
    }

    return groups.map((grp, idx) => {
      // Neighboring speech units share one boundary when their handles overlap.
      const first=grp[0].start, last=grp[grp.length-1].end;
      const prev=groups[idx-1]?.at(-1)?.end, next=groups[idx+1]?.[0].start;
      const sStart = clamp(round3(prev===undefined ? first-0.08 : Math.max(first-0.08,(prev+first)/2)), baseStart, baseEnd - 0.5);
      const sEnd = clamp(round3(next===undefined ? last+0.12 : Math.min(last+0.12,(last+next)/2)), sStart + 0.6, baseEnd);
      const text = grp.map((g) => g.text.trim()).join(" ");
      const ratio = (sStart - baseStart) / baseDur;
      const meta = scoreHookCandidate(text, ratio, idx >= Math.floor(groups.length / 2));
      const isProblem = idx === 0 || /\b(problem|before|slow|manual|hard|struggle|spend)\b/i.test(text);
      const purpose: StoryBeat["purpose"] =
        idx === 0 && isProblem ? "hook" : meta.score >= 2.2 ? "payoff" : idx > 0 && isProblem ? "context" : "detail";

      return {
        index: idx,
        score: meta.score,
        beat: {
          id: `beat_u_${idx}`,
          purpose,
          assetId,
          sourceStart: sStart,
          sourceEnd: sEnd,
          visual: text,
          audioContinuity: captionEnabled ? "speech" : "ambient",
          evidence: [{ type: "speech", assetId, start: grp[0].start, end: grp[grp.length - 1].end, snippet: text }],
          reason: meta.reason
        }
      };
    });
  }

  const sceneList = (scenes?.scenes ?? []).filter(
    (s) => s.end > baseStart + 0.2 && s.start < baseEnd - 0.2
  );
  if (sceneList.length >= 2) {
    return sceneList.map((sc, idx) => {
      const sStart = clamp(round3(sc.start), baseStart, baseEnd - 0.5);
      const sEnd = clamp(round3(Math.min(baseEnd, sc.end)), sStart + 0.6, baseEnd);
      const isMidPeak = idx === Math.floor(sceneList.length / 2);
      return {
        index: idx,
        score: isMidPeak ? 3.0 : idx === 0 ? 1.5 : 2.0,
        beat: {
          id: `beat_sc_${idx}`,
          purpose: isMidPeak ? "payoff" : idx === 0 ? "hook" : "detail",
          assetId,
          sourceStart: sStart,
          sourceEnd: sEnd,
          visual: `Scene ${idx + 1} (${sStart.toFixed(1)}s–${sEnd.toFixed(1)}s)`,
          audioContinuity: "ambient",
          evidence: [{ type: "scene", assetId, start: sc.start, end: sc.end }],
          reason: isMidPeak
            ? `Opens on peak movement/scene change at ${sStart.toFixed(1)}s`
            : `Scene transition unit ${idx + 1}`
        }
      };
    });
  }

  // Fallback single complete footage range
  return [
    {
      index: 0,
      score: 1.0,
      beat: {
        id: "beat_full_0",
        purpose: "hook",
        assetId,
        sourceStart: baseStart,
        sourceEnd: baseEnd,
        visual: objective,
        audioContinuity: captionEnabled ? "speech" : "ambient",
        evidence: [],
        reason: "Continuous source footage range"
      }
    }
  ];
}

function selectMultiBeatSubset(
  candidates: NarrativeBeatCandidate[],
  targetDuration: number | undefined,
  durationMode: DurationTargetMode,
  preferPayoffFirst: boolean
): StoryBeat[] {
  if (candidates.length === 0) return [];
  if (candidates.length === 1) {
    const only = candidates[0].beat;
    const capDur = targetDuration
      ? durationMode === "approximate"
        ? targetDuration * 1.15
        : targetDuration
      : only.sourceEnd - only.sourceStart;
    return [
      {
        ...only,
        sourceEnd: Math.min(only.sourceEnd, only.sourceStart + Math.max(1.5, capDur))
      }
    ];
  }

  const maxAllowed = targetDuration
    ? durationMode === "approximate"
      ? targetDuration * 1.18
      : targetDuration
    : 45;

  // Always retain the top payoff unit plus opening context + top supporting detail units up to maxAllowed
  const sortedByScore = [...candidates].sort((a, b) => b.score - a.score || a.index - b.index);
  const picked = new Map<number, NarrativeBeatCandidate>();
  let totalDur = 0;

  const tryPick = (cand: NarrativeBeatCandidate): boolean => {
    if (picked.has(cand.index)) return true;
    const dur = cand.beat.sourceEnd - cand.beat.sourceStart;
    if (picked.size > 0 && totalDur + dur > maxAllowed + 0.25) {
      return false;
    }
    picked.set(cand.index, cand);
    totalDur += dur;
    return true;
  };

  // Pick highest-scoring payoff first, then opening setup, then filler high-value beats
  const bestPayoff = sortedByScore[0];
  // The existing base clip must be represented. A secondary-only selection
  // would otherwise trim the primary recording using unrelated timestamps.
  if (bestPayoff.beat.assetId !== candidates[0].beat.assetId) tryPick(candidates[0]);
  tryPick(bestPayoff);
  tryPick(candidates[0]);
  for (const cand of sortedByScore) {
    if (picked.size >= 24 || (picked.size >= 4 && (!targetDuration || totalDur >= targetDuration * 0.9))) break;
    tryPick(cand);
  }

  const chrono = Array.from(picked.values()).sort((a, b) => a.index - b.index);
  if (preferPayoffFirst && picked.has(bestPayoff.index) && chrono.length >= 2 && bestPayoff.index !== chrono[0].index) {
    const ordered = [bestPayoff, ...chrono.filter((c) => c.index !== bestPayoff.index)].map((c) => c.beat);
    return adjustExactTailIfRequested(ordered, targetDuration, durationMode);
  }
  return adjustExactTailIfRequested(
    chrono.map((c) => c.beat),
    targetDuration,
    durationMode
  );
}

function adjustExactTailIfRequested(
  beats: StoryBeat[],
  targetDuration: number | undefined,
  mode: DurationTargetMode
): StoryBeat[] {
  if (!targetDuration || mode === "approximate" || beats.length === 0) return beats;
  const total = beats.reduce((s, b) => s + (b.sourceEnd - b.sourceStart), 0);
  if (total <= targetDuration) return beats;
  const last = beats[beats.length - 1];
  const over = total - targetDuration;
  const trimmedEnd = last.sourceEnd - over;
  if (trimmedEnd - last.sourceStart >= 1.2) {
    return [...beats.slice(0, -1), { ...last, sourceEnd: round3(trimmedEnd) }];
  }
  return beats.length > 1 ? beats.slice(0, -1) : [{ ...last, sourceEnd: round3(last.sourceStart + targetDuration) }];
}

function unlockedWindows(locks: ProtectedRange[], end: number) {
  const windows: { timelineStart: number; timelineEnd: number }[] = [];
  let start = 0;
  for (const lock of [...locks].sort((a,b) => a.timelineStart - b.timelineStart)) {
    if (start >= end) break;
    if (lock.timelineStart > start) windows.push({ timelineStart: start, timelineEnd: Math.min(end, lock.timelineStart) });
    start = Math.max(start, lock.timelineEnd);
  }
  if (start < end) windows.push({ timelineStart: start, timelineEnd: end });
  return windows;
}

export function nearestCutawayBeat(preferred: number, times: number[], earliest: number, end: number): number {
  let closest = preferred;
  let distance = 0.251;
  for (const time of times) {
    const delta = Math.abs(time - preferred);
    if (time >= earliest && time < end - 1.2 && delta <= 0.25 && delta < distance) {
      closest = round3(time);
      distance = delta;
    }
  }
  return closest;
}

function buildVariantFromBeats(params: {
  variantId: "A" | "B";
  label: string;
  hookStyle: CreativeDraftVariant["hookStyle"];
  reason: string;
  beats: StoryBeat[];
  baseTimeline: Timeline;
  brief: CreativeBrief;
  assets: MediaAsset[];
  transcripts: Map<string, TranscriptData>;
  cutawayEvidence: CutawayAssetEvidence[];
  soundtrack?: MediaAsset;
  musicBeats?: number[];
  createMotionGraphics?: boolean;
  portraitBands?: Map<string,number>;
  directedShots?: DirectedShot[];
  limitations: string[];
  projectId: string;
  requestId: string;
}): CreativeDraftVariant {
  const {
    variantId,
    label,
    hookStyle,
    reason,
    beats,
    baseTimeline,
    brief,
    assets,
    transcripts,
    cutawayEvidence,
    soundtrack,
    limitations,
    projectId,
    requestId
  } = params;

  const baseTrack =
    baseTimeline.tracks.find((t) => t.type === "video" && !t.role && t.enabled !== false) ??
    baseTimeline.tracks.find((t) => t.type === "video");
  const firstClip = baseTrack?.clips?.[0];

  const preserveMapping = brief.protectedRanges.some(r => r.lockVideo !== false || r.lockAudio !== false ||
    r.lockEffects !== false || r.lockCaptions !== false);
  const preserveAudio = brief.protectedRanges.some(r => r.lockAudio !== false);
  const ops: ProposedOperation[] = [];
  const cutawayPlacements: CreativeDraftVariant["cutawayPlacements"] = [];
  const missingShotSuggestions: string[] = [];
  const changedRanges: CreativeDraftVariant["changedRanges"] = [];
  const assembledWindows: AssembledBeatWindow[] = [];

  if (firstClip && baseTrack && beats.length > 0) {
    const primaryClipBeats = beats.filter((b) => b.assetId === firstClip.assetId);
    const secondaryBeats = beats.filter((b) => b.assetId !== firstClip.assetId);
    const positions = new Map<StoryBeat, number>();
    let sequenceCursor = 0;
    for (const beat of beats) {
      positions.set(beat, sequenceCursor);
      sequenceCursor = round3(sequenceCursor + beat.sourceEnd - beat.sourceStart);
    }
    let totalOutDur = sequenceCursor;
    if (preserveMapping) {
      // Keep source-to-sequence time fixed across disjoint locks. A ripple
      // anywhere before a lock would move its frames even without overlap.
      const clips = [...baseTrack.clips].sort((a,b) => a.timelineStart - b.timelineStart);
      const last = clips[clips.length - 1];
      const protectedEnd = Math.max(...brief.protectedRanges.map(r => r.timelineEnd));
      const target = brief.targetDurationSeconds;
      totalOutDur = 0;
      for (const clip of clips) {
        const end = round3(clip.timelineStart + clip.sourceEnd - clip.sourceStart);
        const stop = clip === last && target && target > clip.timelineStart + 0.5
          ? Math.min(end, Math.max(target, protectedEnd)) : end;
        if (stop < end - 0.001) {
          const sourceEnd = round3(clip.sourceStart + stop - clip.timelineStart);
          ops.push({ id: `op_${variantId}_tail`, type: "trim_clip", trackId: baseTrack.id, clipId: clip.id,
            timeRange: { sourceEnd }, params: { sourceEnd }, description: "Trim unlocked tail without shifting protected frames" });
          changedRanges.push({ start: stop, end, summary: "Trim unlocked tail" });
        }
        totalOutDur = Math.max(totalOutDur, stop);
        const beat = beats.find(b => b.assetId === clip.assetId) ?? beats[0];
        assembledWindows.push({ timelineStart: clip.timelineStart, timelineEnd: stop,
          beat: { ...beat, assetId: clip.assetId, sourceStart: clip.sourceStart,
            sourceEnd: clip.sourceStart + stop - clip.timelineStart } });
      }
      limitations.push("Protected ranges keep source timing fixed. Reordering and global picture effects were skipped.");
    } else if (primaryClipBeats.length <= 1) {
      const primaryBeat = primaryClipBeats[0] ?? beats[0];
      const desiredStart = primaryBeat.sourceStart;
      const desiredEnd = primaryBeat.sourceEnd;
      ops.push({
        id: `op_${variantId}_trim_primary`,
        type: "trim_clip",
        trackId: baseTrack.id,
        clipId: firstClip.id,
        timeRange: { sourceStart: round3(desiredStart), sourceEnd: round3(desiredEnd) },
        params: { sourceStart: round3(desiredStart), sourceEnd: round3(desiredEnd) },
        description: `Focus on ${label.toLowerCase()} (${desiredStart.toFixed(1)}s–${desiredEnd.toFixed(1)}s)`,
        explanation: primaryBeat.reason,
        evidence: primaryBeat.evidence
      });
      sequenceCursor = positions.get(primaryBeat) ?? firstClip.timelineStart;
      if (desiredStart > firstClip.sourceStart + 0.01 || firstClip.timelineStart !== sequenceCursor) {
        ops.push({
          id: `op_${variantId}_shift_origin`,
          type: "move_clip",
          trackId: baseTrack.id,
          clipId: firstClip.id,
          timeRange: { timelineStart: sequenceCursor },
          params: { newTimelineStart: sequenceCursor },
          description: "Position shot in narrative order"
        });
      }
      const dur = round3(desiredEnd - desiredStart);
      assembledWindows.push({
        beat: { ...primaryBeat, sourceStart: round3(desiredStart), sourceEnd: round3(desiredEnd) },
        timelineStart: sequenceCursor,
        timelineEnd: round3(sequenceCursor + dur)
      });
      changedRanges.push({ start: sequenceCursor, end: round3(sequenceCursor + dur), summary: primaryBeat.reason });
      sequenceCursor = round3(sequenceCursor + dur);
    } else {
      // Multi-beat assembly from firstClip using collision-free split_clip -> stage -> trim -> pack!
      const chrono = [...primaryClipBeats].sort((a, b) => a.sourceStart - b.sourceStart);
      const pieceClipIdByBeatId = new Map<string, string>();
      const clipIdsChrono: string[] = [firstClip.id];
      pieceClipIdByBeatId.set(chrono[0].id, firstClip.id);

      let curClipId = firstClip.id;
      let curTimelineStart = firstClip.timelineStart;
      let curSrcStart = firstClip.sourceStart;

      for (let j = 0; j < chrono.length - 1; j++) {
        const leftBeat = chrono[j];
        const rightBeat = chrono[j + 1];
        const splitSrcRaw =
          rightBeat.sourceStart > leftBeat.sourceEnd + 0.02
            ? round3((leftBeat.sourceEnd + rightBeat.sourceStart) / 2)
            : round3(leftBeat.sourceEnd);
        const splitSrc = clamp(splitSrcRaw, curSrcStart + 0.1, rightBeat.sourceEnd - 0.1);
        const splitTlTime = round3(curTimelineStart + (splitSrc - curSrcStart));
        const nextPieceId = `clip_${variantId}_b${j + 1}`;
        ops.push({
          id: `op_${variantId}_split_${j + 1}`,
          type: "split_clip",
          trackId: baseTrack.id,
          clipId: curClipId,
          timeRange: { timelineStart: splitTlTime },
          params: { splitTime: splitTlTime, newClipId: nextPieceId },
          description: `Isolate beat ${j + 2} (${rightBeat.sourceStart.toFixed(1)}s–${rightBeat.sourceEnd.toFixed(1)}s)`,
          evidence: rightBeat.evidence
        });
        clipIdsChrono.push(nextPieceId);
        pieceClipIdByBeatId.set(rightBeat.id, nextPieceId);
        curClipId = nextPieceId;
        curTimelineStart = splitTlTime;
        curSrcStart = splitSrc;
      }

      // Stage segments right-to-left far beyond end of base track to prevent transient overlaps even on 3-hour recordings
      const trackMaxEnd = baseTrack.clips.reduce((m, c) => Math.max(m, c.timelineStart + (c.sourceEnd - c.sourceStart)), 0);
      const stageBase = Math.ceil(trackMaxEnd + 60);
      const stageStride = Math.max(100, Math.ceil(trackMaxEnd + 50));
      for (let j = chrono.length - 1; j >= 0; j--) {
        const cid = clipIdsChrono[j];
        const stagePos = stageBase + j * stageStride;
        ops.push({
          id: `op_${variantId}_stage_${j}`,
          type: "move_clip",
          trackId: baseTrack.id,
          clipId: cid,
          timeRange: { timelineStart: stagePos },
          params: { newTimelineStart: stagePos },
          description: `Stage beat ${j + 1} for tightening`
        });
      }

      // Trim each isolated beat cleanly to its exact sentence boundaries
      for (let j = 0; j < chrono.length; j++) {
        const b = chrono[j];
        const cid = clipIdsChrono[j];
        ops.push({
          id: `op_${variantId}_trim_${j}`,
          type: "trim_clip",
          trackId: baseTrack.id,
          clipId: cid,
          timeRange: { sourceStart: round3(b.sourceStart), sourceEnd: round3(b.sourceEnd) },
          params: { sourceStart: round3(b.sourceStart), sourceEnd: round3(b.sourceEnd) },
          description: `Tighten beat to complete phrasing (${b.sourceStart.toFixed(1)}s–${b.sourceEnd.toFixed(1)}s)`,
          explanation: b.reason,
          evidence: b.evidence
        });
      }

      // Pack sequentially in desired narrative order starting cleanly at 00:00
      for (let j = 0; j < primaryClipBeats.length; j++) {
        const b = primaryClipBeats[j];
        sequenceCursor = positions.get(b)!;
        const cid = pieceClipIdByBeatId.get(b.id)!;
        const dur = round3(b.sourceEnd - b.sourceStart);
        ops.push({
          id: `op_${variantId}_pack_${j}`,
          type: "move_clip",
          trackId: baseTrack.id,
          clipId: cid,
          timeRange: { timelineStart: round3(sequenceCursor) },
          params: { newTimelineStart: round3(sequenceCursor) },
          description: `Place '${b.purpose}' beat at ${sequenceCursor.toFixed(1)}s (${dur.toFixed(1)}s)`
        });
        assembledWindows.push({
          beat: b,
          timelineStart: round3(sequenceCursor),
          timelineEnd: round3(sequenceCursor + dur)
        });
        changedRanges.push({
          start: round3(sequenceCursor),
          end: round3(sequenceCursor + dur),
          summary: `${b.purpose}: ${b.reason}`
        });
        sequenceCursor = round3(sequenceCursor + dur);
      }
    }

    // Secondary main video assets (e.g. multiple screen recordings / footage sources)
    for (let sIdx = 0; !preserveMapping && sIdx < secondaryBeats.length; sIdx++) {
      const sb = secondaryBeats[sIdx];
      const dur = round3(sb.sourceEnd - sb.sourceStart);
      sequenceCursor = positions.get(sb) ?? sequenceCursor;
      ops.push({
        id: `op_${variantId}_insert_sec_${sIdx}`,
        type: "insert_source_range",
        trackId: baseTrack.id,
        assetId: sb.assetId,
        timeRange: {
          sourceStart: round3(sb.sourceStart),
          sourceEnd: round3(sb.sourceEnd),
          timelineStart: round3(sequenceCursor)
        },
        params: { newClipId: `clip_${variantId}_sec_${sIdx}` },
        description: `Insert secondary clip beat (${sb.sourceStart.toFixed(1)}s–${sb.sourceEnd.toFixed(1)}s)`,
        evidence: sb.evidence
      });
      assembledWindows.push({
        beat: sb,
        timelineStart: round3(sequenceCursor),
        timelineEnd: round3(sequenceCursor + dur)
      });
      changedRanges.push({
        start: round3(sequenceCursor),
        end: round3(sequenceCursor + dur),
        summary: sb.reason
      });
      sequenceCursor = round3(sequenceCursor + dur);
    }

    assembledWindows.sort((a, b) => a.timelineStart - b.timelineStart);

    // Visual treatment from brief mood
    if (!preserveMapping && brief.mood === "calm") {
      ops.push({
        id: `op_${variantId}_calm_grade`,
        type: "set_clip_effects",
        trackId: baseTrack.id,
        clipId: firstClip.id,
        params: { fadeIn: 0.25, fadeOut: 0.25 },
        description: "Soft fade-in/out for calm pacing"
      });
    } else if (!preserveMapping && (brief.mood === "phonk" || brief.mood === "energetic")) {
      ops.push({
        id: `op_${variantId}_energetic_zoom`,
        type: "set_clip_effects",
        trackId: baseTrack.id,
        clipId: firstClip.id,
        params: { zoom: 0.25, contrast: 0.2 },
        description: "Dynamic push-in & punchier contrast"
      });
    }

    // Multi-slot Cutaway Placement across assembled beats (avoid overwriting locked ranges or early face hook)
    const usedCutaways = new Set<string>();
    const excludeSourceRanges: Array<{ assetId: string; start: number; end: number }> = [];
    if (brief.cutawayPolicy !== "none" && params.directedShots) {
      const active = assembledWindows.flatMap(w => params.directedShots!.flatMap(shot=>{
        const from=Math.max(w.beat.sourceStart,shot.cueStart);
        const to=Math.min(w.beat.sourceEnd,shot.cueEnd);
        if(w.beat.assetId!==shot.sourceId || to-from<1.5)return [];
        return [{shot,from:w.timelineStart+from-w.beat.sourceStart,to:w.timelineStart+to-w.beat.sourceStart}];
      })).sort((a,b)=>a.from-b.from);
      let previousEnd=-2;
      for (const {shot,from,to} of active) {
        const minStart=Math.max(0.8,from,previousEnd+1.5);
        const length=Math.min(shot.pacing==="quick"?2.1:2.8,shot.usableSeconds??3);
        const preferred=Math.max(minStart,from+(to-from-length)/2);
        const beats=params.musicBeats ?? [];
        const start=round3(nearestCutawayBeat(preferred,beats,minStart,to));
        const limit=Math.min(to,totalOutDur-0.2,start+shot.asset.duration-shot.inPoint,start+(shot.usableSeconds??Infinity));
        const end=round3(Math.min(limit,nearestCutawayBeat(start+length,beats,start+1.5,limit+1.2)));
        if(end-start<1.4 || usedCutaways.has(shot.asset.id) ||
          brief.protectedRanges.some(r=>start<r.timelineEnd && end>r.timelineStart) ||
          baseTimeline.tracks.some(t=>t.role==="broll" && t.clips.some(c=>start<c.timelineStart+c.sourceEnd-c.sourceStart && end>c.timelineStart)))continue;
        const chosen={assetId:shot.asset.id,assetName:shot.asset.originalName,sourceStart:shot.inPoint,
          sourceEnd:round3(shot.inPoint+end-start),score:shot.score??1,visuallyConfirmed:shot.verified===true,
          reason:"Transcript topic: "+[shot.topic,shot.asset.rights?.license,shot.evidence].filter(Boolean).join(" · ")};
        const id=variantId+"_directed_"+usedCutaways.size;
        cutawayPlacements.push({beatId:id,timelineStart:start,duration:round3(end-start),selected:chosen,alternatives:[chosen,
          ...(shot.alternatives??[]).filter(a=>Math.min(a.usableSeconds??0,a.asset.duration-a.inPoint)>=end-start).map(a=>({
            assetId:a.asset.id,assetName:a.asset.originalName,sourceStart:a.inPoint,sourceEnd:round3(a.inPoint+end-start),
            score:a.score??0,reason:[a.topic,a.asset.rights?.license,a.evidence].join(" · "),visuallyConfirmed:a.verified===true
          }))]});
        ops.push({id:"op_"+id,type:"add_broll_overlay",assetId:chosen.assetId,
          timeRange:{timelineStart:start,sourceStart:chosen.sourceStart,sourceEnd:chosen.sourceEnd},
          params:{dissolveSeconds:beats.length || shot.pacing==="quick" ? 0.09 : 0.18},
          description:"Dissolve to "+chosen.assetName+" at "+start+"s · "+chosen.reason});
        previousEnd=end;
        usedCutaways.add(chosen.assetId);
      }
      if (!usedCutaways.size) missingShotSuggestions.push("No visually usable stock match for this edit. Keep the presenter or add your own shot.");
    } else if (brief.cutawayPolicy !== "none" && totalOutDur >= 4) {
      const targetSlots = totalOutDur >= 26 ? 3 : totalOutDur >= 14 ? 2 : 1;
      const slotWindows: Array<{ anchorStart: number; win: AssembledBeatWindow }> = [];
      if (targetSlots === 1) {
        const anchorStart = clamp(round3(totalOutDur * 0.35), 1.5, Math.max(1.5, totalOutDur - 2.0));
        const win =
          assembledWindows.find((w) => anchorStart >= w.timelineStart && anchorStart < w.timelineEnd) ??
          assembledWindows[assembledWindows.length - 1];
        slotWindows.push({ anchorStart, win });
      } else {
        // Pick distinct non-overlapping timeline slots anchored to beat boundaries (keeping opening 2s clear when possible)
        const baseAnchors =
          targetSlots === 2
            ? [clamp(round3(totalOutDur * 0.28), 2.0, totalOutDur - 5.0), clamp(round3(totalOutDur * 0.65), 6.0, totalOutDur - 2.0)]
            : [
                clamp(round3(totalOutDur * 0.22), 2.2, totalOutDur - 9.0),
                clamp(round3(totalOutDur * 0.52), 7.5, totalOutDur - 5.5),
                clamp(round3(totalOutDur * 0.78), 13.0, totalOutDur - 2.0)
              ];
        // Also prioritize any beat explicitly mentioning cutaway/visual demo nouns when >= 3 beats exist
        const laterBeatWin = assembledWindows.find(
          (w) => w.timelineStart >= totalOutDur * 0.45 && w.timelineEnd - w.timelineStart >= 2.2 && /\b(dashboard|demo|screen|show|chart|app|feature|product|automate)\b/i.test(w.beat.visual)
        );
        for (let idx = 0; idx < baseAnchors.length; idx++) {
          let anchorStart = baseAnchors[idx];
          if (idx === baseAnchors.length - 1 && laterBeatWin && laterBeatWin.timelineStart < totalOutDur - 2.0) {
            anchorStart = round3(Math.max(anchorStart, laterBeatWin.timelineStart + 0.35));
          }
          const win =
            assembledWindows.find((w) => anchorStart >= w.timelineStart && anchorStart < w.timelineEnd) ??
            assembledWindows[assembledWindows.length - 1];
          slotWindows.push({ anchorStart, win });
        }
      }

      let lastSlotEnd = 0;
      for (let slotIdx = 0; slotIdx < slotWindows.length; slotIdx++) {
        const preferred = Math.max(lastSlotEnd + 1.5, slotWindows[slotIdx].anchorStart);
        // Snap only overlay cuts. Never truncate speech to chase a beat.
        const anchorStart = nearestCutawayBeat(preferred, params.musicBeats ?? [], lastSlotEnd + 1.5, totalOutDur);
        if (anchorStart >= totalOutDur - 1.2) continue;
        const winForSlot =
          assembledWindows.find((w) => anchorStart >= w.timelineStart && anchorStart < w.timelineEnd) ??
          slotWindows[slotIdx].win;
        const maxSlotLen = Math.min(3.8, Math.max(1.5, totalOutDur - anchorStart - 0.5));
        const slotLocked = (brief.protectedRanges ?? []).some(
          (lr) => anchorStart < lr.timelineEnd && anchorStart + maxSlotLen > lr.timelineStart
        );
        if (slotLocked) continue;

        const decision = rankOwnedCutawayCandidates(
          { ...winForSlot.beat, id: `${winForSlot.beat.id}_slot_${slotIdx}`, purpose: "detail" },
          round3(anchorStart),
          round3(maxSlotLen),
          cutawayEvidence,
          usedCutaways,
          {
            protectFaceOrPayoff: false,
            allowSubtleStillMotion: true,
            excludeSourceRanges
          }
        );
        cutawayPlacements.push(decision);
        if (decision.missingShotSuggestion && slotIdx === 0) {
          missingShotSuggestions.push(decision.missingShotSuggestion);
        }
        if (decision.selected) {
          usedCutaways.add(decision.selected.assetId);
          excludeSourceRanges.push({
            assetId: decision.selected.assetId,
            start: decision.selected.sourceStart,
            end: decision.selected.sourceEnd
          });
          ops.push({
            id: `op_${variantId}_broll_${slotIdx + 1}`,
            type: "add_broll_overlay",
            assetId: decision.selected.assetId,
            timeRange: {
              sourceStart: decision.selected.sourceStart,
              sourceEnd: decision.selected.sourceEnd,
              timelineStart: decision.timelineStart
            },
            params: {},
            description: `Overlay '${decision.selected.assetName}' at ${decision.timelineStart.toFixed(1)}s (${decision.selected.reason})`
          });
          lastSlotEnd = round3(decision.timelineStart + (decision.selected.sourceEnd - decision.selected.sourceStart));
        }
      }
    }

    // Context-Aware Motion Opportunity Planning mapped onto assembled timeline windows
    const motionOps = params.createMotionGraphics === false ? [] : planMotionOpportunities({
      objective: brief.objective,
      mood: brief.mood,
      format: brief.outputFormat,
      portraitBands: params.portraitBands,
      assembledBeats: assembledWindows,
      transcripts,
      protectedRanges: brief.protectedRanges,
      existingMotionItems: baseTimeline.settings.motionItems,
      sequenceDuration: totalOutDur,
      variantId
    });

    for (let mIdx = 0; mIdx < motionOps.length; mIdx++) {
      const m = motionOps[mIdx];
      ops.push({
        id: `op_${variantId}_callout_${mIdx + 1}`,
        type: "add_motion_item",
        timeRange: { timelineStart: m.start },
        params: {
          preset: m.preset,
          duration: m.duration,
          text: m.text,
          position: m.position
        },
        description: `${m.reason}: "${m.text}" (${m.start.toFixed(1)}s)`
      });
    }
  }

  // Captions if dialogue exists (never fabricate captions on silent footage!)
  if (brief.captionTreatment.enabled) {
    // Limit spelling corrections to explicit introductions and matching demo phrases.
    const spelling = brief.objective.match(/\b(?:product name|brand spelling)\s*(?:is|:)\s*([A-Z][A-Za-z0-9_-]{2,24})\b/i)?.[1];
    if (spelling && !preserveMapping) {
      for (const assetId of new Set(assembledWindows.map(w=>w.beat.assetId))) {
        for (const cue of transcripts.get(assetId)?.segments ?? []) {
          if (!assembledWindows.some(w=>w.beat.assetId===assetId && cue.start<w.beat.sourceEnd && cue.end>w.beat.sourceStart))continue;
          if (baseTimeline.settings.captionEdits?.some(e=>e.assetId===assetId && e.segmentId===cue.id))continue;
          const corrected = correctProductSpelling(cue.text,spelling);
          if (corrected!==cue.text)ops.push({id:"spelling_"+assetId+"_"+cue.id,type:"edit_caption",assetId,
            params:{segmentId:cue.id,captionText:corrected},description:"Use the requested product spelling: "+spelling});
        }
      }
    }
    const cs: Partial<CaptionStyle> = {
      ...(brief.outputFormat==="9:16" ? {font:"Verdana" as const,size:5.8,outline:6,duration:210} : {}),
      look: brief.captionTreatment.look ?? "rise",
      entrance: brief.captionTreatment.entrance ?? "rise",
      ...(brief.captionTreatment.accent ? { accent: brief.captionTreatment.accent } : {}),
      ...(brief.captionTreatment.position !== undefined ? { position: brief.captionTreatment.position } : {})
    };
    const locks = brief.protectedRanges.filter(r => r.lockCaptions !== false);
    const windows = locks.length ? unlockedWindows(locks, Math.max(0, ...assembledWindows.map(w => w.timelineEnd))) : [undefined];
    for (const [index, timeRange] of windows.entries()) {
      ops.push({
        id: `op_${variantId}_captions_${index}`,
        type: "add_floating_captions",
        ...(timeRange ? { timeRange } : {}),
        params: { captionStyle: cs },
        description: `Style dialogue captions (${cs.look}, ${cs.entrance} entrance)`
      });
    }
  }

  // Soundtrack & Audio cleanup mix
  if (preserveAudio) {
    limitations.push("Protected audio kept its existing mix.");
  } else if (brief.musicPolicy === "supplied_track" && soundtrack) {
    const mixDur = Math.min(soundtrack.duration, 45, Math.max(...assembledWindows.map(w => w.timelineEnd), 0));
    ops.push({
      id: `op_${variantId}_music_bed`,
      type: "add_music_bed",
      assetId: soundtrack.id,
      timeRange: { sourceStart: 0, sourceEnd: mixDur, timelineStart: 0 },
      params: {},
      description: `Add soundtrack '${soundtrack.originalName}'`
    });
    ops.push({
      id: `op_${variantId}_audio_mix`,
      type: "set_audio_mix",
      params: {
        dialogue: 1.0,
        music: 0.25,
        duck: brief.captionTreatment.enabled,
        ...(brief.noiseReduction ? { noiseReduction: true } : {}),
        ...(brief.normalizeLoudness ? { normalizeLoudness: true } : {}),
        fadeIn: 0.5,
        fadeOut: 0.8
      },
      description: "Balance dialogue above soundtrack"
    });
  } else if (brief.musicPolicy === "none" && (brief.audioCleanupRequested || soundtrack === undefined)) {
    ops.push({
      id: `op_${variantId}_audio_mix`,
      type: "set_audio_mix",
      params: {
        dialogue: 1.0,
        music: 0,
        duck: false,
        fadeIn: 0,
        fadeOut: 0,
        ...(brief.noiseReduction ? { noiseReduction: true } : {}),
        ...(brief.normalizeLoudness ? { normalizeLoudness: true } : {})
      },
      description: brief.audioCleanupRequested
        ? "Clean dialogue noise & normalize loudness (music muted)"
        : "Dialogue only (music muted)"
    });
  }

  const execRes = executeEditingPlan(baseTimeline, { operations: ops }, { assets, transcripts });
  const previewTimeline = execRes.success ? execRes.timeline : baseTimeline;
  if (!execRes.success && execRes.error) {
    limitations.push(`Operation adjusted/skipped: ${execRes.error}`);
  }

  const planId = crypto.randomUUID();
  const targetRev = baseTimeline.revision ?? 1;
  const planHash = computePlanHash({
    requestId,
    projectId,
    planId,
    targetTimelineRevision: targetRev,
    operations: ops
  });

  const editingPlan: AgentEditingPlan = {
    id: planId,
    requestId,
    projectId,
    timelineId: baseTimeline.id,
    targetTimelineRevision: targetRev,
    planHash,
    summary: `${label}: ${reason}`,
    operations: ops,
    warnings: [...limitations, ...missingShotSuggestions],
    assumptions: [
      `Output format: ${brief.outputFormat} (${brief.fieldProvenance.outputFormat})`,
      `Mood/pacing: ${brief.mood} / ${brief.pacing}`
    ],
    status: "proposed",
    createdAt: new Date().toISOString()
  };

  return {
    id: variantId,
    label,
    hookStyle,
    reason,
    changedRanges,
    skippedItems: missingShotSuggestions.map((s) => ({
      item: "B-roll cutaway",
      reason: s,
      nextAction: "Attach a matching cutaway shot in Studio"
    })),
    beats: preserveMapping ? assembledWindows.map(w => w.beat) : beats,
    cutawayPlacements,
    missingShotSuggestions,
    operations: ops,
    timelinePreview: previewTimeline,
    editingPlan,
    planHash,
    limitations: [...limitations],
    generatedBy: "local-fallback"
  };
}

export function composeCreativeDraft(input: CreativePlanInput): CreativeDraft {
  const brief = buildCreativeBrief(input);
  const requestId = crypto.randomUUID();
  const draftId = crypto.randomUUID();

  const mainAssets = input.assets.filter(
    (a) => a.videoCodec && a.role !== "reference" && !a.excludeFromExport
  );
  const soundtrack =
    brief.musicPolicy === "supplied_track"
      ? input.assets.find(
          (a) => a.role === "soundtrack" || (!a.videoCodec && Boolean(a.audioCodec) && a.role !== "reference")
        )
      : undefined;

  const limitations: string[] = [];
  if (brief.captionTreatment.fallbackNote) limitations.push(brief.captionTreatment.fallbackNote);
  if (brief.mood === "phonk" && !soundtrack) {
    limitations.push("No soundtrack supplied; beat-synced cuts unavailable (using speech/scene changes instead).");
  } else if (soundtrack && input.soundtrackBeats && !input.soundtrackBeats.reliable) {
    limitations.push(input.soundtrackBeats.reason);
  }
  if (brief.referenceAssetIds.length > 0 && !input.referenceStyle) {
    limitations.push("Reference pacing analysis still running or pending scenes; using brief pacing defaults cleanly.");
  }

  const baseTrack = input.baseTimeline.tracks.find((t) => t.type === "video" && !t.role);
  const baseClip = baseTrack?.clips?.[0];
  const primaryAsset =
    mainAssets.find((a) => a.id === baseClip?.assetId) ??
    mainAssets.find((a) => a.role === "main") ??
    mainAssets[0];
  const baseStart = baseClip?.sourceStart ?? 0;
  const baseEnd = baseClip?.sourceEnd ?? primaryAsset?.duration ?? 15;

  const tx = primaryAsset ? input.transcripts.get(primaryAsset.id) : undefined;
  const sc = primaryAsset ? input.scenes.get(primaryAsset.id) : undefined;
  const cutawayEvidence: CutawayAssetEvidence[] = input.assets.map((asset) => {
    const v = input.verifiedCutaways?.get(asset.id);
    return {
      asset,
      transcript: input.transcripts.get(asset.id),
      scenes: input.scenes.get(asset.id),
      ...(v ? { visualConfirmed: v.visuallyConfirmed, verifiedStart: v.sourceStart, verifiedReason: v.reason } : {})
    };
  });

  // 1. Extract sentence-preserving narrative beats from primary recording (and optional additional main clips)
  const primaryCandidates = extractNarrativeBeats({
    assetId: primaryAsset?.id || "",
    baseStart,
    baseEnd,
    transcript: tx,
    scenes: sc,
    objective: brief.objective,
    captionEnabled: brief.captionTreatment.enabled
  });

  const secondaryMainAssets = mainAssets.filter((a) => a.id !== primaryAsset?.id && a.role === "main");
  const allCandidates: NarrativeBeatCandidate[] = [...primaryCandidates];
  for (const sec of secondaryMainAssets) {
    const secBeats = extractNarrativeBeats({
      assetId: sec.id,
      baseStart: 0,
      baseEnd: sec.duration,
      transcript: input.transcripts.get(sec.id),
      scenes: input.scenes.get(sec.id),
      objective: brief.objective,
      captionEnabled: brief.captionTreatment.enabled
    });
    const candidate = secBeats[0];
    if (candidate) allCandidates.push({
      ...candidate,
      index: allCandidates.length,
      beat: { ...candidate.beat, id: `${sec.id}_${candidate.beat.id}` }
    });
  }

  // For a near-full-length pitch preserve the argument, including the
  // setup and reveal. Select a sentence boundary near the requested end.
  const target = brief.targetDurationSeconds;
  const keepContinuity = target && target >= (baseEnd - baseStart) * 0.8 &&
    secondaryMainAssets.length === 0 && primaryCandidates.length > 1 &&
    brief.durationMode === "approximate" && !!tx?.segments.length &&
    !/\b(remove (?:repeated|duplicate)|payoff.first|reorder)\b/i.test(input.prompt);
  let continuous: StoryBeat[] | undefined;
  if (keepContinuity && target && tx) {
    const start = primaryCandidates[0].beat.sourceStart;
    const sentences = tx.segments.filter(c => c.start >= start && c.end <= baseEnd && /[.?!]\s*$/.test(c.text));
    const ordered=/\b(?:in order|chronological|original order|keep the story)\b/i.test(input.prompt);
    const lastCue=tx.segments.filter(c=>c.start>=start && c.end<=baseEnd).at(-1);
    const best = ordered && lastCue && Math.abs(lastCue.end-start-target)<=target*0.1
      ? lastCue : sentences.sort((a,b) => Math.abs(a.end-start-target) - Math.abs(b.end-start-target))[0];
    if (best && Math.abs(best.end - start - target) <= target * 0.1) {
      const end = Math.min(baseEnd, round3(best.end + 0.08));
      continuous = [{ ...primaryCandidates[0].beat, sourceStart: start, sourceEnd: end,
        reason: "Preserve the original story through the nearest complete ending",
        visual: tx.segments.filter(c => c.start >= start && c.start < best.end).map(c => c.text).join(" ") }];
    }
  }
  const preserveOrder=/\b(?:in order|chronological|original order|keep the story)\b/i.test(input.prompt);
  const payoffBeats = continuous ?? selectMultiBeatSubset(
    allCandidates,
    brief.targetDurationSeconds,
    brief.durationMode ?? "approximate",
    !preserveOrder
  );
  const buildupBeats = continuous ?? selectMultiBeatSubset(
    allCandidates,
    brief.targetDurationSeconds,
    brief.durationMode ?? "approximate",
    false
  );

  const distinctOpeningExists =
    payoffBeats.length > 0 &&
    buildupBeats.length > 0 &&
    (Math.abs(payoffBeats[0].sourceStart - buildupBeats[0].sourceStart) >= 2.0 || payoffBeats[0].assetId !== buildupBeats[0].assetId);

  // The proposed music bed starts at source and timeline zero.
  const musicBeats = soundtrack && input.soundtrackBeats?.reliable
    ? input.soundtrackBeats.beats.filter(t => Number.isFinite(t) && t >= 0 && t < Math.min(soundtrack.duration, 45))
    : [];
  const variantA = buildVariantFromBeats({
    variantId: "A",
    label: distinctOpeningExists ? "Opening A · Payoff first" : "Opening A · Best available cut",
    hookStyle: distinctOpeningExists ? "payoff-first" : "single",
    reason: payoffBeats[0]?.reason || "Multi-beat narrative assembly",
    beats: payoffBeats,
    baseTimeline: input.baseTimeline,
    brief,
    assets: input.assets,
    transcripts: input.transcripts,
    cutawayEvidence,
    soundtrack,
    musicBeats,
    createMotionGraphics: input.createMotionGraphics,
    portraitBands: input.portraitBands,
    directedShots: input.directedShots,
    limitations: [...limitations],
    projectId: input.projectId,
    requestId
  });

  const variants: CreativeDraftVariant[] = [variantA];
  let singleVariantReason: string | undefined;

  if (distinctOpeningExists) {
    const variantB = buildVariantFromBeats({
      variantId: "B",
      label: "Opening B · Buildup / setup first",
      hookStyle: "problem-first",
      reason: buildupBeats[0]?.reason || "Chronological buildup sequence",
      beats: buildupBeats,
      baseTimeline: input.baseTimeline,
      brief,
      assets: input.assets,
      transcripts: input.transcripts,
      cutawayEvidence,
      soundtrack,
      musicBeats,
      createMotionGraphics: input.createMotionGraphics,
    portraitBands: input.portraitBands,
    directedShots: input.directedShots,
      limitations: [...limitations],
      projectId: input.projectId,
      requestId
    });
    variants.push(variantB);
  } else {
    singleVariantReason =
      "Source footage contains one continuous usable opening segment; showing the single defensible opening rather than duplicating it.";
  }

  const sourceAssetVersions: Record<string, string> = {};
  for (const a of input.assets) {
    sourceAssetVersions[a.id] = `${a.fileSize}:${a.createdAt}`;
  }

  const now = new Date().toISOString();
  return {
    id: draftId,
    projectId: input.projectId,
    baseRevision: input.baseTimeline.revision ?? 1,
    brief,
    activeVariant: "A",
    variants,
    ...(singleVariantReason ? { singleVariantReason } : {}),
    lockedRanges: [...brief.protectedRanges],
    sourceAssetVersions,
    createdAt: now,
    updatedAt: now
  };
}

/**
 * Applies a scoped follow-up instruction to the active draft variant WITHOUT touching locked ranges
 * or manually corrected captions inside locked regions.
 */
export function reviseDraftVariantScoped(params: {
  draft: CreativeDraft;
  instruction: string;
  baseTimeline: Timeline;
  assets: MediaAsset[];
  transcripts: Map<string, TranscriptData>;
}): { draft: CreativeDraft; summary: string; affectedRange: { start: number; end: number } } {
  const { draft, instruction, baseTimeline, assets, transcripts } = params;
  const activeIdx = Math.max(
    0,
    draft.variants.findIndex((v) => v.id === draft.activeVariant)
  );
  const currentVar = draft.variants[activeIdx];
  const changed: CreativeDraftVariant["changedRanges"] = [];
  const locks = [...draft.lockedRanges].sort((a,b) => a.timelineStart - b.timelineStart);

  let nextOps = currentVar.operations.map((op) => ({ ...op, params: { ...op.params } }));
  const notes: string[] = [];

  const removedStarts = new Set<number>();
  const removeSecond = /\bremove\s+(?:the\s+)?second\s+cutaway\b/i.test(instruction);
  if (removeSecond || /\bremove\s+(?:all\s+)?(?:cutaways?|b-?roll)\b/i.test(instruction)) {
    const overlays = nextOps.filter(op => op.type === "add_broll_overlay")
      .sort((a, b) => (a.timeRange?.timelineStart ?? 0) - (b.timeRange?.timelineStart ?? 0));
    nextOps = nextOps.filter(op => {
      if (op.type !== "add_broll_overlay" || (removeSecond && op !== overlays[1])) return true;
      const range = op.timeRange;
      if (range?.timelineStart === undefined || range.sourceStart === undefined || range.sourceEnd === undefined) return true;
      const start = range.timelineStart;
      const end = start + range.sourceEnd - range.sourceStart;
      if (draft.lockedRanges.some(r => start < r.timelineEnd && end > r.timelineStart) ||
          currentVar.cutawayPlacements.some(p => p.locked && Math.abs(p.timelineStart - start) < 0.001)) return true;
      changed.push({ start, end, summary: "Removed cutaway" });
      removedStarts.add(start);
      return false;
    });
    notes.push(removedStarts.size ? 'Removed ' + removedStarts.size + ' unlocked cutaway(s).' : 'No matching unlocked cutaway.');
  }

  if (/\b(calmer|gentler|softer)\b/i.test(instruction)) {
    const baseOpsOnly = nextOps.filter((op) => op.type !== "add_floating_captions");
    const basePreview = executeEditingPlan(baseTimeline, { operations: baseOpsOnly }, { assets, transcripts });
    const seqDur = basePreview.success
      ? basePreview.timeline.tracks.reduce(
          (mx, t) => Math.max(mx, ...t.clips.map((c) => c.timelineStart + (c.sourceEnd - c.sourceStart)), 0),
          0
        )
      : 0;
    const captions = nextOps.find(op => op.type === "add_floating_captions");
    if (captions && seqDur > 0) {
      // Retain the original global style under protected sections.
      for (const timeRange of unlockedWindows(locks.filter(r => r.lockCaptions !== false), seqDur)) {
        nextOps.push({
          id: crypto.randomUUID(), type: "add_floating_captions", timeRange,
          params: { captionStyle: { look: "rise", entrance: "rise" } },
          description: "Soften captions outside protected footage"
        });
        changed.push({ start: timeRange.timelineStart, end: timeRange.timelineEnd, summary: "Softened captions" });
      }
      if (nextOps.length > currentVar.operations.length - removedStarts.size) notes.push("Softened unlocked captions.");
    }
  }

  const execRes = executeEditingPlan(baseTimeline, { operations: nextOps }, { assets, transcripts });
  if (!execRes.success) {
    throw new Error(execRes.error || "Revised draft operations failed timeline validation.");
  }
  const previewTimeline = execRes.timeline;
  const planId = crypto.randomUUID();
  const planHash = computePlanHash({
    requestId: currentVar.editingPlan.requestId,
    projectId: draft.projectId,
    planId,
    targetTimelineRevision: draft.baseRevision,
    operations: nextOps
  });

  const updatedVar: CreativeDraftVariant = {
    ...currentVar,
    cutawayPlacements: currentVar.cutawayPlacements.map(p =>
      removedStarts.has(p.timelineStart) ? { ...p, selected: undefined } : p),
    operations: nextOps,
    timelinePreview: previewTimeline,
    changedRanges: changed,
    editingPlan: {
      ...currentVar.editingPlan,
      id: planId,
      planHash,
      operations: nextOps,
      status: "proposed",
      summary: `${currentVar.label} (revised: ${notes.join("; ") || instruction})`
    },
    planHash
  };

  const nextVariants = draft.variants.map((v, i) => (i === activeIdx ? updatedVar : v));
  return {
    draft: { ...draft, variants: nextVariants, updatedAt: new Date().toISOString() },
    summary: notes.join(" ") || "No matching unlocked edits.",
    affectedRange: changed.length
      ? { start: Math.min(...changed.map(r => r.start)), end: Math.max(...changed.map(r => r.end)) }
      : { start: 0, end: 0 }
  };
}

export function correctProductSpelling(text:string,name:string){
  return text.replace(/\b(built|introducing|called) ([A-Z][a-zA-Z0-9_-]{2,24})\b/, "$1 "+name)
    .replace(/\b([Hh]ow (?:the )?)([A-Z][a-zA-Z0-9_-]{2,24})(?= works\b)/g,
      (phrase,prefix,word)=>word[0].toLowerCase()===name[0].toLowerCase() &&
        word.slice(-1).toLowerCase()===name.slice(-1).toLowerCase() ? prefix+name : phrase);
}
