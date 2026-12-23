import type {
  CutawayCandidateScore,
  CutawayPlacementDecision,
  MediaAsset,
  SceneDetectionArtifact,
  StoryBeat,
  TranscriptData
} from "@agentcut/shared";

export const MIN_CUTAWAY_SCORE = 0.3;

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "over", "about",
  "show", "make", "edit", "clip", "video", "shot", "scene", "here", "then", "when"
]);

function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s_-]+/g, " ")
      .split(/[\s_-]+/)
      .filter((t) => t.length >= 3 && !STOP_WORDS.has(t))
  );
}

export interface CutawayAssetEvidence {
  asset: MediaAsset;
  transcript?: TranscriptData;
  scenes?: SceneDetectionArtifact;
  visualConfirmed?: boolean;
  verifiedStart?: number;
  verifiedReason?: string;
}

/**
 * Pure calibrated candidate selector for B-roll / cutaway overlays using ONLY owned project media.
 * Excludes style references, soundtracks, low-resolution assets, and redundant ranges.
 */
export function rankOwnedCutawayCandidates(
  beat: StoryBeat,
  timelineStart: number,
  targetDuration: number,
  evidenceList: CutawayAssetEvidence[],
  alreadyUsedAssetIds: Set<string>,
  options?: {
    minScore?: number;
    protectFaceOrPayoff?: boolean;
    allowSubtleStillMotion?: boolean;
    excludeSourceRanges?: Array<{ assetId: string; start: number; end: number }>;
  }
): CutawayPlacementDecision {
  const minScore = options?.minScore ?? MIN_CUTAWAY_SCORE;

  // Protect hook/payoff faces and explicit locked beats when requested
  if (beat.locked || (options?.protectFaceOrPayoff && (beat.purpose === "payoff" || beat.purpose === "hook"))) {
    return {
      beatId: beat.id,
      timelineStart,
      duration: targetDuration,
      alternatives: [],
      locked: beat.locked,
      missingShotSuggestion: undefined
    };
  }

  const queryTokens = tokenize(
    `${beat.visual} ${beat.reason} ${beat.evidence.map((e) => e.snippet || "").join(" ")}`
  );

  const scored: CutawayCandidateScore[] = [];

  for (const item of evidenceList) {
    const { asset } = item;
    // Strict provenance & stream filtering: NEVER use reference, excluded, soundtrack, or non-video assets
    if (
      asset.role === "reference" ||
      asset.excludeFromExport === true ||
      asset.role === "soundtrack" ||
      !asset.videoCodec ||
      asset.width < 160 ||
      asset.height < 90 ||
      asset.duration < 0.8
    ) {
      continue;
    }

    // Avoid overlaying the exact same main footage over itself at the same moment unless cutaway role
    if (asset.id === beat.assetId && asset.role !== "cutaway") {
      continue;
    }

    const corpusText = [
      asset.originalName.replace(/\.[a-z0-9]+$/i, ""),
      ...(item.transcript?.segments.map((s) => s.text) ?? [])
    ].join(" ");
    const candidateTokens = tokenize(corpusText);

    let overlapCount = 0;
    const matchedTerms: string[] = [];
    for (const token of queryTokens) {
      if (candidateTokens.has(token)) {
        overlapCount++;
        matchedTerms.push(token);
      }
    }

    const excludedForAsset = (options?.excludeSourceRanges ?? []).filter((r) => r.assetId === asset.id);
    const overlapsExcluded = (s: number, e: number) =>
      excludedForAsset.some((r) => s < r.end - 0.1 && e > r.start + 0.1);

    // Pick a meaningful representative visual scene window, avoiding blank fade-in openings and already-used sub-windows
    const scenesList = item.scenes?.scenes ?? [];
    const usableScene =
      scenesList.find(
        (s) =>
          s.start >= 0.4 &&
          s.end - s.start >= Math.min(2, targetDuration * 0.6) &&
          !overlapsExcluded(s.start, s.end)
      ) ??
      scenesList.find((s) => !overlapsExcluded(s.start, s.end)) ??
      scenesList.find((s) => s.start >= 0.4 && s.end - s.start >= Math.min(2, targetDuration * 0.6)) ??
      scenesList[1] ??
      scenesList[0];
    let sourceStart =
      typeof item.verifiedStart === "number" &&
      Number.isFinite(item.verifiedStart) &&
      !overlapsExcluded(item.verifiedStart, item.verifiedStart + 1.0) &&
      !usableScene
        ? item.verifiedStart
        : usableScene
          ? Math.max(0, usableScene.start)
          : asset.duration > targetDuration * 2.2
            ? Math.round(Math.min(asset.duration * 0.2, 1.5) * 1000) / 1000
            : 0;
    if (
      typeof item.verifiedStart === "number" &&
      item.verifiedStart > sourceStart &&
      !overlapsExcluded(item.verifiedStart, item.verifiedStart + 1.0) &&
      asset.duration - item.verifiedStart >= 1.0
    ) {
      sourceStart = item.verifiedStart;
    }
    if (!usableScene && overlapsExcluded(sourceStart, sourceStart + Math.min(targetDuration, 1.5))) {
      const nextWindowStart = excludedForAsset.reduce((m, r) => Math.max(m, r.end + 0.2), sourceStart);
      if (asset.duration - nextWindowStart >= 1.2) {
        sourceStart = Math.round(nextWindowStart * 1000) / 1000;
      }
    }
    const availableLen = Math.max(0.5, asset.duration - sourceStart - 0.02);
    const usableDuration = Math.min(targetDuration, availableLen, 8);
    if (usableDuration < 0.8) continue;

    const hasDistinctSubwindow = alreadyUsedAssetIds.has(asset.id) && !overlapsExcluded(sourceStart, sourceStart + usableDuration);
    const semanticScore =
      queryTokens.size > 0 ? Math.min(0.6, (overlapCount / Math.min(4, queryTokens.size)) * 0.6) : 0;
    const roleBonus = asset.role === "cutaway" ? 0.2 : 0.05;
    const sceneBonus = item.scenes?.scenes?.length ? 0.1 : 0;
    const visualBonus = item.visualConfirmed ? 0.15 : 0;
    const redundancyPenalty =
      hasDistinctSubwindow
        ? (asset.role === "cutaway" ? 0 : 0.08)
        : alreadyUsedAssetIds.has(asset.id)
          ? 0.25
          : 0;

    // Require at least semantic alignment OR explicit user-tagged cutaway when multiple assets exist
    const totalScore = Math.max(
      0,
      Math.round((semanticScore + roleBonus + sceneBonus + visualBonus - redundancyPenalty) * 100) / 100
    );

    const isStillPhoto = /\.(png|jpe?g)$/i.test(asset.originalName);
    const reasons: string[] = [];
    if (matchedTerms.length > 0) reasons.push(`matches '${matchedTerms.slice(0, 3).join(", ")}'`);
    if (asset.role === "cutaway") reasons.push("tagged cutaway");
    if (item.verifiedReason) reasons.push(item.verifiedReason);
    else if (item.visualConfirmed) reasons.push("visual keyframes checked");
    if (!reasons.length) reasons.push("weak topical overlap");

    scored.push({
      assetId: asset.id,
      assetName: asset.originalName,
      sourceStart: Math.round(sourceStart * 1000) / 1000,
      sourceEnd: Math.round((sourceStart + usableDuration) * 1000) / 1000,
      score: totalScore,
      reason: reasons.join(" · "),
      visuallyConfirmed: Boolean(item.visualConfirmed),
      recommendedZoom:
        options?.allowSubtleStillMotion !== false && isStillPhoto ? 0.22 : undefined
    });
  }

  scored.sort((a, b) => b.score - a.score || a.assetName.localeCompare(b.assetName));
  const eligible = scored.filter((c) => c.score >= minScore).slice(0, 3);

  if (eligible.length === 0) {
    return {
      beatId: beat.id,
      timelineStart,
      duration: targetDuration,
      alternatives: scored.slice(0, 3),
      missingShotSuggestion: `Add a cutaway matching '${beat.visual.slice(0, 60)}' rather than inserting unrelated footage.`
    };
  }

  return {
    beatId: beat.id,
    timelineStart,
    duration: Math.min(targetDuration, eligible[0].sourceEnd - eligible[0].sourceStart),
    selected: eligible[0],
    alternatives: eligible
  };
}
