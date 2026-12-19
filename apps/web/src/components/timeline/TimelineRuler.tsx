import React, { useMemo } from "react";
import type { TimelineBeatMarker } from "@agentcut/shared";
import { getRulerTicks, timeToPixels, pixelsToTime } from "../../utils/timelineCalculations";

interface TimelineRulerProps {
  timelineDuration: number;
  pps: number;
  timelineWidth: number;
  visiblePixels?: [number, number];
  beatMarkers?: TimelineBeatMarker[];
  onSeek: (time: number) => void;
  onDeselect?: () => void;
}

export const TimelineRuler: React.FC<TimelineRulerProps> = ({
  timelineDuration,
  pps,
  timelineWidth,
  visiblePixels,
  beatMarkers,
  onSeek,
  onDeselect
}) => {
  const ticks = useMemo(() => {
    const startSec = visiblePixels ? Math.max(0, pixelsToTime(visiblePixels[0], pps)) : 0;
    const endSec = visiblePixels
      ? Math.min(Math.max(timelineDuration, 10), pixelsToTime(visiblePixels[1], pps))
      : timelineDuration;
    return getRulerTicks(timelineDuration, pps, startSec, endSec);
  }, [timelineDuration, pps, visiblePixels]);

  const visibleBeats = useMemo(() => {
    if (!beatMarkers || beatMarkers.length === 0) return [];
    const minSec = visiblePixels ? Math.max(0, pixelsToTime(visiblePixels[0], pps) - 1) : 0;
    const maxSec = visiblePixels ? pixelsToTime(visiblePixels[1], pps) + 1 : timelineDuration + 5;
    return beatMarkers.filter((b) => b.timelineTime >= minSec && b.timelineTime <= maxSec);
  }, [beatMarkers, visiblePixels, pps, timelineDuration]);

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (onDeselect) onDeselect();
    const rect = e.currentTarget.getBoundingClientRect();
    const xOffset = Math.max(0, e.clientX - rect.left);
    const clickedTime = pixelsToTime(xOffset, pps);
    onSeek(Math.max(0, clickedTime));
  };

  return (
    <div className="timeline-ruler-row">
      <div className="timeline-ruler-spacer">
        <span>Timecode</span>
      </div>

      <div
        className="timeline-ruler-track"
        style={{ width: `${timelineWidth}px` }}
        onPointerDown={handleRulerPointerDown}
        title="Click to jump playhead"
      >
        {ticks.map((tick, idx) => {
          const leftPx = timeToPixels(tick.time, pps);
          return (
            <div
              key={`${tick.time}-${idx}`}
              className={`ruler-tick ${tick.isMajor ? "ruler-tick-major" : "ruler-tick-minor"}`}
              style={{ left: `${leftPx}px` }}
            >
              {tick.label && <span className="ruler-label">{tick.label}</span>}
            </div>
          );
        })}
        {visibleBeats.map((beat) => {
          const leftPx = timeToPixels(beat.timelineTime, pps);
          return (
            <div
              key={beat.id}
              data-testid="ruler-beat-marker"
              className="ruler-beat-marker"
              style={{ left: `${leftPx}px` }}
              title={`Beat ${beat.beatIndex + 1} · ${beat.timelineTime.toFixed(2)}s`}
            />
          );
        })}
      </div>
    </div>
  );
};
