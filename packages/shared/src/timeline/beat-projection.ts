import type { Timeline } from "./types.js";

export interface TimelineBeatMarker {
  id: string;
  timelineTime: number;
  sourceTime: number;
  assetId: string;
  clipId: string;
  trackId: string;
  beatIndex: number;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Pure deterministic projection from source-relative beats onto active sequence times.
 * Respects clip placement, trims, splits, disabled tracks, and track ordering.
 *
 * Formula: timelineBeat = clip.timelineStart + (sourceBeat - clip.sourceStart)
 * for every sourceBeat where clip.sourceStart <= sourceBeat < clip.sourceEnd.
 */
export function projectSourceBeatsToTimeline(
  timeline: Timeline,
  assetId: string,
  sourceBeats: readonly number[]
): TimelineBeatMarker[] {
  if (!assetId || !Array.isArray(sourceBeats) || sourceBeats.length === 0) {
    return [];
  }

  const markers: TimelineBeatMarker[] = [];
  const sortedSourceBeats = [...sourceBeats]
    .filter((b) => typeof b === "number" && Number.isFinite(b) && b >= 0)
    .sort((a, b) => a - b);

  for (const track of timeline.tracks) {
    if (track.enabled === false) continue;

    for (const clip of track.clips) {
      if (clip.assetId !== assetId) continue;

      for (let idx = 0; idx < sortedSourceBeats.length; idx++) {
        const sourceBeat = sortedSourceBeats[idx];
        if (sourceBeat < clip.sourceStart - 1e-6) continue;
        if (sourceBeat >= clip.sourceEnd - 1e-6) continue;

        const timelineTime = round3(clip.timelineStart + (sourceBeat - clip.sourceStart));
        if (timelineTime < 0) continue;

        markers.push({
          id: `${clip.id}_b${idx}`,
          timelineTime,
          sourceTime: round3(sourceBeat),
          assetId,
          clipId: clip.id,
          trackId: track.id,
          beatIndex: idx
        });
      }
    }
  }

  markers.sort((a, b) => a.timelineTime - b.timelineTime || a.beatIndex - b.beatIndex);

  // Deduplicate simultaneous overlapping occurrences of the same timestamp
  const deduped: TimelineBeatMarker[] = [];
  for (const m of markers) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.timelineTime - m.timelineTime) < 0.002) {
      continue;
    }
    deduped.push(m);
  }
  return deduped;
}

/**
 * Finds the closest timeline beat marker within `maxSnapSec` (default 120ms).
 */
export function snapTimeToVisibleBeats(
  timeSec: number,
  timelineBeats: readonly TimelineBeatMarker[],
  maxSnapSec = 0.12
): { snapped: boolean; time: number; beat?: TimelineBeatMarker } {
  if (!Number.isFinite(timeSec) || timelineBeats.length === 0) {
    return { snapped: false, time: round3(Math.max(0, timeSec || 0)) };
  }
  let best: TimelineBeatMarker | undefined;
  let bestDist = maxSnapSec + 1e-6;
  for (const marker of timelineBeats) {
    const dist = Math.abs(marker.timelineTime - timeSec);
    if (dist <= bestDist) {
      bestDist = dist;
      best = marker;
    }
  }
  if (!best) {
    return { snapped: false, time: round3(Math.max(0, timeSec)) };
  }
  return {
    snapped: true,
    time: best.timelineTime,
    beat: best
  };
}
