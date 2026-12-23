import {
  sanitizeMotionText,
  resolveCollisionFreeMotionY,
  getMotionPresetMeta,
  MAX_MOTION_TEXT_LENGTH,
  type BriefMood,
  type MotionItem,
  type MotionPreset,
  type ProtectedRange,
  type StoryBeat,
  type TranscriptData
} from "@agentcut/shared";

export type MotionOpportunityKind = "statistic" | "product" | "chapter" | "keyword";

export interface AssembledBeatWindow {
  beat: StoryBeat;
  timelineStart: number;
  timelineEnd: number;
}

export interface PlannedMotionOpportunity {
  id: string;
  opportunityKind: MotionOpportunityKind;
  preset: MotionPreset;
  start: number;
  duration: number;
  text: string;
  position: { x: number; y: number };
  reason: string;
  evidenceText: string;
}

const STATISTIC_RE = /(?:^|[\s(])(\d+(?:\.\d+)?%|\$\d+[\d.,]*[kKmMbB]?\b|\d+(?:\.\d+)?x\b|\d+[\d.,]*\s*(?:lakh|lakhs|crore|crores|million|billion|thousand|ms|sec|secs|seconds?|minutes?|mins?|hours?|days?)\b)/i;
const PRODUCT_CALLOUT_RE = /\b(?:called|introducing|meet|built|using|platform|app|tool)\s+([A-Z][a-zA-Z0-9_-]{2,20})\b/;

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function summarizePhrase(rawText: string, maxLen = 40): string {
  const cleaned = sanitizeMotionText(rawText)
    .replace(/\b(um+|uh+|so|basically|actually|you know|like)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  const words = cleaned.split(/\s+/);
  let acc = "";
  for (const w of words) {
    const next = acc ? `${acc} ${w}` : w;
    if (next.length > maxLen) break;
    acc = next;
  }
  return acc || cleaned.slice(0, maxLen).trim();
}

function overlapsProtectedOrExisting(
  start: number,
  end: number,
  protectedRanges: readonly ProtectedRange[],
  existing: Array<{ start: number; duration: number }>,
  minGapSec: number
): boolean {
  for (const pr of protectedRanges) {
    if (start < pr.timelineEnd - 0.01 && end > pr.timelineStart + 0.01) {
      return true;
    }
  }
  for (const item of existing) {
    const iEnd = item.start + item.duration;
    if (start < iEnd + minGapSec * 0.4 && end + minGapSec * 0.4 > item.start) {
      return true;
    }
    if (Math.abs(start - item.start) < minGapSec) {
      return true;
    }
  }
  return false;
}

/**
 * Identifies context-aware motion graphic opportunities mapped accurately onto output
 * timeline timestamps from assembled editorial beats and transcripts, enforcing
 * visual restraint, spacing, lock respect, and zero fabricated facts.
 */
export function planMotionOpportunities(params: {
  objective: string;
  mood: BriefMood;
  format: "9:16" | "16:9" | "1:1";
  assembledBeats: AssembledBeatWindow[];
  transcripts: Map<string, TranscriptData>;
  protectedRanges?: ProtectedRange[];
  existingMotionItems?: MotionItem[];
  portraitBands?: Map<string,number>;
  captionPositionPct?: number;
  sequenceDuration: number;
  variantId?: string;
}): PlannedMotionOpportunity[] {
  const {
    objective,
    mood,
    format,
    assembledBeats,
    transcripts,
    protectedRanges = [],
    existingMotionItems = [],
    sequenceDuration,
    variantId = "A"
  } = params;

  if (sequenceDuration < 3.5) return [];
  if (/\b(no\s+(?:motion|graphics?|callouts?|text\s+overlays?)|without\s+(?:motion|graphics?))\b/i.test(objective)) {
    return [];
  }

  const wantsGraphics = /\b(intro|introduction|callout|headline|stat|statistic|metrics?|reveal|graphic|graphics|pitch|highlight|key\s+(?:idea|point)|product)\b/i.test(
    objective
  );

  // Respect restraint: calm edits emit fewer graphics; energetic/pitch sequences allow up to 3 well-spaced items
  const maxItems =
    sequenceDuration < 10
      ? 1
      : mood === "calm"
        ? Math.min(2, Math.floor(sequenceDuration / 9))
        : Math.min(3, Math.max(1, Math.floor(sequenceDuration / 8)));
  if (maxItems <= 0) return [];

  const minGapSec = mood === "calm" ? 5.5 : 3.8;
  const safeTopY = format === "9:16" ? 0.095 : 0.18;
  const captionPositionPct = params.captionPositionPct ?? 82;
  const canvasDims = format === "9:16" ? { width: 1080, height: 1920 } : format === "1:1" ? { width: 1080, height: 1080 } : { width: 1920, height: 1080 };

  type Candidate = PlannedMotionOpportunity & { score: number };
  const candidates: Candidate[] = [];
  const seenNormalizedText = new Set<string>();

  for (const win of assembledBeats) {
    const tx = transcripts.get(win.beat.assetId);
    const cues = tx?.segments.filter(
      (s) => s.end > win.beat.sourceStart + 0.1 && s.start < win.beat.sourceEnd - 0.1
    ) ?? [];

    if (cues.length === 0) {
      if (wantsGraphics) {
        const headline = summarizePhrase(win.beat.visual, MAX_MOTION_TEXT_LENGTH);
        if (headline.length >= 4) {
          candidates.push({
            id: `mot_${variantId}_${candidates.length}`,
            opportunityKind: win.beat.purpose === "payoff" || win.beat.purpose === "hook" ? "chapter" : "keyword",
            preset: "key-idea-v1",
            start: round3(Math.min(sequenceDuration - 2.0, win.timelineStart + 0.45)),
            duration: round3(Math.min(2.4, Math.max(1.2, win.timelineEnd - win.timelineStart - 0.6))),
            text: headline,
            position: { x: 0.5, y: safeTopY },
            reason: `Highlights visual beat (${win.beat.reason})`,
            evidenceText: win.beat.visual,
            score: win.beat.purpose === "payoff" ? 2.1 : 1.4
          });
        }
      }
      continue;
    }

    for (const cue of cues) {
      const statMatch = cue.text.match(STATISTIC_RE);
      const prodMatch = cue.text.match(PRODUCT_CALLOUT_RE);
      const anchor = (statMatch?.[1] ?? prodMatch?.[1])?.split(/\s+/)[0].toLowerCase();
      const word = anchor ? cue.words?.find(w=>w.word.trim().toLowerCase().replace(/[.,!?;:]+$/, "")===anchor &&
        w.start>=cue.start && w.start<cue.end) : undefined;
      const clampedStart = Math.max(win.beat.sourceStart, word?.start ?? cue.start);
      const rawOutStart = win.timelineStart + (clampedStart - win.beat.sourceStart);
      const outStart = Math.max(0.25, rawOutStart);
      if (outStart >= win.timelineEnd - 1.0 || outStart > sequenceDuration - 1.6) continue;

      const requestedName = objective.match(/\b([A-Z][a-zA-Z0-9_-]{2,20})\s+(?:product\s+)?reveal\b/)?.[1];

      let kind: MotionOpportunityKind | null = null;
      let labelText = "";
      let score = 0;
      let reason = "";

      if (statMatch) {
        const statToken = statMatch[1];
        kind = "statistic";
        const after = cue.text.slice(cue.text.indexOf(statToken) + statToken.length);
        labelText = statToken + (/^(?:\s+plus\b|\+)/i.test(after) ? "+" : "");
        score = 4.2;
        reason = `Visualizes verified metric '${statToken}' spoken at ${clampedStart.toFixed(1)}s`;
      } else if (prodMatch && prodMatch[1]) {
        const name = requestedName ?? prodMatch[1];
        kind = "product";
        labelText = summarizePhrase(
          /\b(?:introducing|meet)\b/i.test(cue.text) ? `Meet ${name}` : name,
          MAX_MOTION_TEXT_LENGTH
        );
        score = 3.4;
        reason = `Introduces named subject '${name}' at ${clampedStart.toFixed(1)}s`;
      } else if (win.beat.purpose === "payoff" || win.beat.purpose === "hook" || wantsGraphics) {
        const isHookCue = cue === cues[0] && (win.beat.purpose === "payoff" || win.beat.purpose === "hook");
        if (isHookCue || /[?!]|\b(faster|cut|shipped|result|secret|how|why)\b/i.test(cue.text)) {
          kind = isHookCue ? "chapter" : "keyword";
          if (cue.text.trim().length > 34) continue;
          labelText = summarizePhrase(cue.text, 34);
          score = isHookCue ? 2.8 : 2.0;
          reason = `${isHookCue ? "Frames opening hook" : "Emphasizes key point"} at ${outStart.toFixed(1)}s`;
        }
      }

      if (!kind || labelText.length < 3) continue;
      const normKey = labelText.toLowerCase();
      if (seenNormalizedText.has(normKey)) continue;
      seenNormalizedText.add(normKey);

      const preset: MotionPreset =
        kind === "statistic"
          ? "number-reveal-v1"
          : kind === "product"
            ? "product-reveal-v1"
            : kind === "keyword"
              ? "keyword-sequence-v1"
              : "key-idea-v1";
      const presetMeta = getMotionPresetMeta(preset);

      const dur = round3(Math.min(2.6, win.timelineEnd-outStart, sequenceDuration-outStart-0.15, Math.max(1.5,cue.end-clampedStart)));
      const band = format==="9:16" ? params.portraitBands?.get(win.beat.assetId+":"+cue.start) : undefined;
      const resolvedY = resolveCollisionFreeMotionY(
        {
          id: "tmp",
          kind: "callout",
          preset,
          start: round3(outStart),
          duration: dur,
          text: labelText,
          position: { x: 0.5, y: band ?? safeTopY },
          style: presetMeta.defaultStyle,
          animation: presetMeta.defaultAnimation
        },
        captionPositionPct,
        canvasDims
      );
      candidates.push({
        id: `mot_${variantId}_${candidates.length}`,
        opportunityKind: kind,
        preset,
        start: round3(outStart),
        duration: dur,
        text: labelText,
        position: { x: 0.5, y: resolvedY },
        reason,
        evidenceText: cue.text,
        score
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.start - b.start);

  const selected: PlannedMotionOpportunity[] = [];
  const occupied: Array<{ start: number; duration: number }> = existingMotionItems.map((m) => ({
    start: m.start,
    duration: m.duration
  }));

  for (const cand of candidates) {
    if (selected.length >= maxItems) break;
    if (
      !overlapsProtectedOrExisting(
        cand.start,
        cand.start + cand.duration,
        protectedRanges,
        occupied,
        minGapSec
      )
    ) {
      occupied.push({ start: cand.start, duration: cand.duration });
      selected.push({
        id: `mot_${variantId}_${selected.length + 1}`,
        opportunityKind: cand.opportunityKind,
        preset: cand.preset,
        start: cand.start,
        duration: cand.duration,
        text: cand.text,
        position: cand.position,
        reason: cand.reason,
        evidenceText: cand.evidenceText
      });
    }
  }

  return selected.sort((a, b) => a.start - b.start);
}
