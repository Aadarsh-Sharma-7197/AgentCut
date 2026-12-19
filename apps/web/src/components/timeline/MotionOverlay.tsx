import { kineticFont, motionAccents } from "@agentcut/shared";
import React from "react";
import { evaluateMotionItem, motionLabelAt, motionStepAt, motionPlateFrames, revealWidth, type Timeline } from "@agentcut/shared";

interface MotionOverlayProps {
  timeline: Timeline;
  time: number;
  selectedMotionId?: string | null;
}

/**
 * Pure deterministic browser preview layer for timeline motion graphics.
 * Renders strictly above video + B-roll layers and beneath subtitles.
 */
export const MotionOverlay: React.FC<MotionOverlayProps> = ({
  timeline,
  time,
  selectedMotionId
}) => {
  const items = timeline.settings.motionItems;
  if (!items || items.length === 0) return null;

  const width = timeline.settings.width ?? 1920;
  const height = timeline.settings.height ?? 1080;
  const unitScale = Math.min(width / 1080, height / 1080);
  const cornerRadius = Math.max(4, Math.round(8 * unitScale));

  const visibleEvaluations = items
    .map((item) => ({
      item,
      ev: evaluateMotionItem(item, time, { width, height })
    }))
    .filter(({ ev }) => ev.visible);

  if (visibleEvaluations.length === 0) return null;

  return (
    <svg
      aria-label="Motion graphics overlay"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        pointerEvents: "none",
        zIndex: 1
      }}
    >
      {visibleEvaluations.map(({ item, ev }) => {
        const isSelected = selectedMotionId === item.id;
        const steps = motionPlateFrames(item).length-1;
        const sweep = revealWidth(ev.metrics.plateWidthPx,motionStepAt(item,time,steps),steps);
        const frame=motionStepAt(item,time,steps);
        const accents=motionAccents(item.preset,ev.metrics.plateWidthPx,ev.metrics.plateHeightPx,frame,steps);
        const trimH = Math.max(2, Math.round(ev.metrics.plateHeightPx * 0.06));
        const simple=item.preset==="key-idea-v1" || item.preset==="lower-third-v1";
        const borderColor=isSelected?item.style.accentColor:simple?"rgba(255,255,255,0.16)":"none";
        const borderWidth=isSelected?Math.max(2,Math.round(2.5*unitScale)):1;
        return (
          <g
            key={item.id}
            data-testid="motion-overlay-item"
            data-motion-id={item.id}
            data-motion-preset={item.preset}
            opacity={ev.opacity}
          >
            <rect
              x={ev.xPx}
              y={ev.yPx}
              width={ev.metrics.plateWidthPx}
              height={ev.metrics.plateHeightPx}
              rx={cornerRadius}
              ry={cornerRadius}
              fill={item.style.backgroundColor}
              fillOpacity={0.92}
              stroke={borderColor}
              strokeWidth={borderWidth}
            />
            {simple && <rect
              x={ev.xPx}
              y={ev.yPx}
              width={ev.metrics.accentWidthPx}
              height={ev.metrics.plateHeightPx}
              rx={Math.min(cornerRadius, Math.max(2, Math.round(ev.metrics.accentWidthPx / 2)))}
              fill={item.style.accentColor}
            />}
            {item.preset==="lower-third-v1" && (
              <rect
                x={ev.xPx}
                y={ev.yPx + ev.metrics.plateHeightPx - trimH}
                width={ev.metrics.plateWidthPx}
                height={trimH}
                fill={item.style.accentColor}
                fillOpacity={0.9}
              />
            )}
            <text
              textAnchor={steps ? "middle" : "start"}
              x={ev.xPx + (steps ? ev.metrics.plateWidthPx/2 : ev.metrics.accentWidthPx + ev.metrics.paddingXPx)}
              y={ev.yPx + ev.metrics.plateHeightPx / 2}
              dominantBaseline="central"
              fill={item.style.textColor}
              fontFamily="Arial, Helvetica, sans-serif"
              fontWeight={700}
              fontSize={kineticFont(ev.metrics.fontSizePx,motionStepAt(item,time,steps),steps)}
              letterSpacing={0.2 * unitScale}
            >
              {motionLabelAt(item, time)}
            </text>
            {item.preset==="product-reveal-v1" && sweep<ev.metrics.plateWidthPx && <>
              <rect x={ev.xPx+sweep} y={ev.yPx} width={ev.metrics.plateWidthPx-sweep}
                height={ev.metrics.plateHeightPx} fill={item.style.backgroundColor} fillOpacity={0.96}/>
              <rect x={ev.xPx+sweep} y={ev.yPx} width={Math.min(trimH,ev.metrics.plateWidthPx-sweep)}
                height={ev.metrics.plateHeightPx} fill={item.style.accentColor}/>
            </>}
            {accents.map((box,i)=><rect key={i} x={ev.xPx+box.x} y={ev.yPx+box.y}
              width={box.w} height={box.h} fill={item.style.accentColor} fillOpacity={box.opacity}/>)}
          </g>
        );
      })}
    </svg>
  );
};
