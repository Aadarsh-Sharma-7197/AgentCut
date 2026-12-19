import React, { useState } from "react";
import type { MotionItem } from "@agentcut/shared";

interface MotionLaneProps {
  items: MotionItem[];
  pps: number;
  timelineWidth: number;
  timelineDuration: number;
  currentTime: number;
  snapPoints?: number[];
  visiblePixels: [number, number];
  selectedMotionId: string | null;
  locked?: boolean;
  onSelect: (motionId: string) => void;
  onSeek?: (time: number) => void;
  onAddCallout: () => void;
  onDraftChange?: (draft: MotionItem | null) => void;
  onCommitTiming: (motionId: string, start: number, duration: number) => void;
}

interface MotionInteraction {
  mode: "move" | "trim-left" | "trim-right";
  item: MotionItem;
  startClientX: number;
  draftStart: number;
  draftDuration: number;
  hasMoved: boolean;
}

const MIN_CALLOUT_DURATION = 0.25;
const MAX_CALLOUT_DURATION = 60;
const SNAP_PX = 8;

export const MotionLane: React.FC<MotionLaneProps> = ({
  items,
  pps,
  timelineWidth,
  timelineDuration,
  currentTime,
  snapPoints = [],
  visiblePixels,
  selectedMotionId,
  locked = false,
  onSelect,
  onSeek,
  onAddCallout,
  onDraftChange,
  onCommitTiming
}) => {
  const [interaction, setInteraction] = useState<MotionInteraction | null>(null);

  const snapTime = (raw: number): number => {
    const thresholdSec = SNAP_PX / Math.max(10, pps);
    const candidates = [0, currentTime, ...snapPoints];
    let best = raw;
    let bestDist = thresholdSec;
    for (const c of candidates) {
      const dist = Math.abs(raw - c);
      if (dist <= bestDist) {
        best = c;
        bestDist = dist;
      }
    }
    return Math.round(best * 1000) / 1000;
  };

  const maxSequenceDuration = timelineDuration > 0 ? timelineDuration : 3600;

  const beginMove = (item: MotionItem, e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelect(item.id);
    if (locked) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setInteraction({
      mode: "move",
      item,
      startClientX: e.clientX,
      draftStart: item.start,
      draftDuration: item.duration,
      hasMoved: false
    });
  };

  const beginTrim = (
    item: MotionItem,
    edge: "left" | "right",
    e: React.PointerEvent<HTMLDivElement>
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    onSelect(item.id);
    if (locked) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setInteraction({
      mode: edge === "left" ? "trim-left" : "trim-right",
      item,
      startClientX: e.clientX,
      draftStart: item.start,
      draftDuration: item.duration,
      hasMoved: false
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!interaction || locked) return;
    const dx = e.clientX - interaction.startClientX;
    if (!interaction.hasMoved && Math.abs(dx) < 3) return;
    const dt = dx / Math.max(10, pps);
    const orig = interaction.item;
    const origEnd = orig.start + orig.duration;

    let nextStart = orig.start;
    let nextDuration = orig.duration;

    if (interaction.mode === "move") {
      const snapped = snapTime(orig.start + dt);
      const maxStart = Math.max(0, maxSequenceDuration - orig.duration);
      nextStart = Math.max(0, Math.min(maxStart, snapped));
    } else if (interaction.mode === "trim-left") {
      const maxStart = origEnd - Math.max(MIN_CALLOUT_DURATION, (orig.animation.enterMs + orig.animation.exitMs) / 1000);
      const candidateStart = snapTime(orig.start + dt);
      nextStart = Math.max(0, Math.min(maxStart, candidateStart));
      nextDuration = Math.round((origEnd - nextStart) * 1000) / 1000;
    } else {
      const minDur = Math.max(MIN_CALLOUT_DURATION, (orig.animation.enterMs + orig.animation.exitMs) / 1000);
      const maxDur = Math.min(MAX_CALLOUT_DURATION, Math.max(minDur, maxSequenceDuration - orig.start));
      const candidateEnd = snapTime(origEnd + dt);
      nextDuration = Math.max(minDur, Math.min(maxDur, Math.round((candidateEnd - orig.start) * 1000) / 1000));
    }

    const updated: MotionInteraction = {
      ...interaction,
      draftStart: nextStart,
      draftDuration: nextDuration,
      hasMoved: true
    };
    setInteraction(updated);
    onDraftChange?.({ ...orig, start: nextStart, duration: nextDuration });
  };

  const finishInteraction = () => {
    if (!interaction) return;
    const { item, draftStart, draftDuration, hasMoved } = interaction;
    setInteraction(null);
    onDraftChange?.(null);
    if (
      hasMoved &&
      (Math.abs(draftStart - item.start) > 0.001 || Math.abs(draftDuration - item.duration) > 0.001)
    ) {
      onCommitTiming(item.id, draftStart, draftDuration);
    }
  };

  const [visStartPx, visEndPx] = visiblePixels;

  return (
    <div
      className="timeline-track-row timeline-motion-row"
      data-testid="motion-lane"
      onPointerMove={handlePointerMove}
      onPointerUp={finishInteraction}
      onPointerCancel={finishInteraction}
    >
      <div className="timeline-track-header">
        <div className="track-header-top">
          <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", minWidth: 0 }}>
            <span className="track-type-badge" style={{ color: "#f5c451", borderColor: "rgba(245,196,81,0.4)" }}>
              GFX
            </span>
            <span className="track-name" title="Motion Graphics">
              Graphics
            </span>
            <span style={{ fontSize: "0.68rem", color: "var(--text-muted)" }}>({items.length})</span>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={locked}
            onClick={(e) => {
              e.stopPropagation();
              onAddCallout();
            }}
            title="Add key idea callout at playhead"
            style={{ padding: "0.1rem 0.4rem", fontSize: "0.7rem" }}
          >
            ＋ Callout
          </button>
        </div>
      </div>

      <div
        className="timeline-track-clips timeline-motion-track"
        style={{ width: `${timelineWidth}px` }}
        onClick={(e) => {
          if (!onSeek) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const x = Math.max(0, e.clientX - rect.left);
          onSeek(x / Math.max(10, pps));
        }}
      >
        {items.map((item) => {
          const isActive = interaction?.item.id === item.id;
          const start = isActive ? interaction.draftStart : item.start;
          const duration = isActive ? interaction.draftDuration : item.duration;
          const left = start * pps;
          const width = Math.max(26, duration * pps);

          if (!isActive && selectedMotionId !== item.id && (left + width < visStartPx - 80 || left > visEndPx + 80)) {
            return null;
          }

          const isSelected = selectedMotionId === item.id;

          return (
            <div
              key={item.id}
              data-testid={`motion-block-${item.id}`}
              className={`timeline-clip timeline-clip-motion ${isSelected ? "timeline-clip-selected" : ""}`}
              style={{
                left: `${left}px`,
                width: `${width}px`,
                borderLeft: `4px solid ${item.style.accentColor}`
              }}
              onPointerDown={(e) => beginMove(item, e)}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(item.id);
              }}
              title={`${item.text} (${start.toFixed(2)}s · ${duration.toFixed(2)}s)`}
            >
              <div
                className="clip-trim-handle clip-trim-handle-left"
                onPointerDown={(e) => beginTrim(item, "left", e)}
                title="Trim start"
              />
              <div className="clip-title-row" style={{ gap: "0.3rem", paddingInline: "0.35rem" }}>
                <span aria-hidden="true" style={{ color: item.style.accentColor, fontSize: "0.7rem" }}>
                  ◆
                </span>
                <span className="clip-name">{item.text}</span>
                <span className="clip-duration">{duration.toFixed(1)}s</span>
              </div>
              <div
                className="clip-trim-handle clip-trim-handle-right"
                onPointerDown={(e) => beginTrim(item, "right", e)}
                title="Trim end"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
};
