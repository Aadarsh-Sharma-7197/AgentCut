import React, { useEffect, useMemo, useState } from "react";
import {
  computeMotionPlateLayout,
  KEY_IDEA_V1_DEFAULTS,
  MAX_MOTION_TEXT_LENGTH,
  MOTION_PRESET_METADATA,
  sanitizeMotionText,
  type MotionItem,
  type MotionPreset,
  type Timeline,
  type UpdateMotionItemPatch
} from "@agentcut/shared";

interface MotionInspectorProps {
  timeline: Timeline;
  sequenceDuration: number;
  playhead: number;
  selectedMotionId: string | null;
  locked?: boolean;
  onSelect: (motionId: string | null) => void;
  onSeek: (time: number) => void;
  onReplay: (item: MotionItem) => void;
  onAddCallout: (startTime?: number) => void;
  onDuplicate: (motionId: string) => void;
  onRemove: (motionId: string) => void;
  onCommitUpdate: (motionId: string, patch: UpdateMotionItemPatch) => void;
  onDraftChange: (draft: MotionItem | null) => void;
}

const ANCHORS: ReadonlyArray<{ label: string; x: number; y: number }> = [
  { label: "TL", x: 0.22, y: 0.16 },
  { label: "TC", x: 0.5, y: 0.16 },
  { label: "TR", x: 0.78, y: 0.16 },
  { label: "ML", x: 0.22, y: 0.5 },
  { label: "MC", x: 0.5, y: 0.5 },
  { label: "MR", x: 0.78, y: 0.5 },
  { label: "BL", x: 0.22, y: 0.78 },
  { label: "BC", x: 0.5, y: 0.78 },
  { label: "BR", x: 0.78, y: 0.78 }
];

const ACCENT_PALETTE = [
  { name: "Gold", hex: "#f5c451" },
  { name: "Mint", hex: "#4ade80" },
  { name: "Sky", hex: "#38bdf8" },
  { name: "Coral", hex: "#fb7185" }
] as const;

export const MotionInspector: React.FC<MotionInspectorProps> = ({
  timeline,
  sequenceDuration,
  playhead,
  selectedMotionId,
  locked = false,
  onSelect,
  onSeek,
  onReplay,
  onAddCallout,
  onDuplicate,
  onRemove,
  onCommitUpdate,
  onDraftChange
}) => {
  const items = timeline.settings.motionItems ?? [];
  const selectedItem = useMemo(
    () => items.find((m) => m.id === selectedMotionId) ?? null,
    [items, selectedMotionId]
  );

  const [draft, setDraft] = useState<MotionItem | null>(selectedItem);

  useEffect(() => {
    setDraft(selectedItem);
    onDraftChange(null);
    return () => onDraftChange(null);
  }, [selectedItem, onDraftChange]);

  const width = timeline.settings.width ?? 1920;
  const height = timeline.settings.height ?? 1080;

  const layoutMetrics = useMemo(() => {
    if (!draft) return null;
    return computeMotionPlateLayout(draft, { width, height });
  }, [draft, width, height]);

  const hasChanges = Boolean(
    selectedItem &&
      draft &&
      (draft.preset !== selectedItem.preset ||
        draft.text !== selectedItem.text ||
        draft.start !== selectedItem.start ||
        draft.duration !== selectedItem.duration ||
        draft.position.x !== selectedItem.position.x ||
        draft.position.y !== selectedItem.position.y ||
        draft.style.accentColor !== selectedItem.style.accentColor ||
        draft.style.textColor !== selectedItem.style.textColor ||
        draft.style.backgroundColor !== selectedItem.style.backgroundColor ||
        draft.animation.enterMs !== selectedItem.animation.enterMs ||
        draft.animation.exitMs !== selectedItem.animation.exitMs)
  );

  const updateDraft = (updater: (prev: MotionItem) => MotionItem) => {
    if (!draft || locked) return;
    const next = updater(draft);
    setDraft(next);
    onDraftChange(next);
  };

  const applyDraft = () => {
    if (!draft || !selectedItem || locked) return;
    const cleanText = sanitizeMotionText(draft.text);
    if (!cleanText) return;
    const maxEnd = sequenceDuration > 0 ? sequenceDuration : draft.start + draft.duration;
    const start = Math.max(0, Math.min(Math.max(0, maxEnd - 0.2), draft.start));
    const duration = Math.max(0.2, Math.min(60, Math.min(maxEnd - start || 60, draft.duration)));
    const maxFade = Math.floor(duration * 1000);
    let enterMs = Math.max(0, Math.round(draft.animation.enterMs));
    let exitMs = Math.max(0, Math.round(draft.animation.exitMs));
    if (enterMs + exitMs > maxFade) {
      const ratio = maxFade / Math.max(1, enterMs + exitMs);
      enterMs = Math.floor(enterMs * ratio);
      exitMs = Math.floor(exitMs * ratio);
    }

    onCommitUpdate(selectedItem.id, {
      preset: draft.preset,
      text: cleanText.slice(0, MAX_MOTION_TEXT_LENGTH),
      start,
      duration,
      position: draft.position,
      style: draft.style,
      animation: { enterMs, exitMs }
    });
    onDraftChange(null);
  };

  return (
    <section className="motion-inspector" aria-label="Motion graphics inspector">
      <div className="motion-inspector-head">
        <div>
          <h3>Motion Graphics</h3>
          <small>Animated native callouts</small>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={locked}
          onClick={() => onAddCallout(playhead)}
        >
          ＋ Add Callout
        </button>
      </div>

      {items.length > 0 && (
        <div className="motion-item-list" role="list" aria-label="Callouts on timeline">
          {items.map((item) => {
            const active = item.id === selectedMotionId;
            return (
              <button
                key={item.id}
                type="button"
                role="listitem"
                aria-pressed={active}
                className={`motion-list-pill ${active ? "is-active" : ""}`}
                onClick={() => {
                  onSelect(item.id);
                  onSeek(item.start);
                }}
              >
                <span className="motion-pill-swatch" style={{ background: item.style.accentColor }} />
                <span className="motion-pill-text">{item.text}</span>
                <small>{item.start.toFixed(1)}s</small>
              </button>
            );
          })}
        </div>
      )}

      {!selectedItem || !draft ? (
        <p className="motion-empty-hint">
          Select a callout block in the Graphics lane or add a new Key Idea Callout at the playhead.
        </p>
      ) : (
        <fieldset disabled={locked} className="motion-inspector-fields">
          <div className="motion-preset-gallery">
            <span>Preset Style</span>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.35rem", marginTop: "0.25rem" }}>
              {MOTION_PRESET_METADATA.map((pm) => {
                const active = draft.preset === pm.id;
                return (
                  <button
                    key={pm.id}
                    type="button"
                    aria-pressed={active}
                    title={pm.description}
                    onClick={() =>
                      updateDraft((p) => ({
                        ...p,
                        preset: pm.id as MotionPreset,
                        style: { ...pm.defaultStyle },
                        position: pm.id === "lower-third-v1" ? { ...pm.defaultPosition } : p.position
                      }))
                    }
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "0.35rem",
                      padding: "0.35rem 0.45rem",
                      borderRadius: "6px",
                      fontSize: "0.72rem",
                      textAlign: "left",
                      background: active ? "rgba(255,255,255,0.12)" : pm.defaultStyle.backgroundColor,
                      color: pm.defaultStyle.textColor,
                      border: `1px solid ${active ? pm.defaultStyle.accentColor : "rgba(255,255,255,0.14)"}`,
                      borderLeft: `4px solid ${pm.defaultStyle.accentColor}`
                    }}
                  >
                    <span>{pm.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <label>
            <span>
              Callout Text <small>({sanitizeMotionText(draft.text).length}/{MAX_MOTION_TEXT_LENGTH})</small>
            </span>
            <input
              type="text"
              maxLength={MAX_MOTION_TEXT_LENGTH}
              value={draft.text}
              onChange={(e) => updateDraft((p) => ({ ...p, text: e.target.value.replace(/[\r\n<>]/g, "") }))}
              placeholder="Key takeaway headline"
            />
          </label>
          {layoutMetrics?.fontScaleWarning && (
            <p className="motion-warning">{layoutMetrics.fontScaleWarning}</p>
          )}

          <div className="motion-grid-2">
            <label>
              <span>Start (s)</span>
              <input
                type="number"
                step={0.1}
                min={0}
                max={Math.max(0, sequenceDuration - 0.2)}
                value={Number(draft.start.toFixed(2))}
                onChange={(e) =>
                  updateDraft((p) => ({
                    ...p,
                    start: Math.max(0, Number(e.target.value) || 0)
                  }))
                }
              />
            </label>
            <label>
              <span>Duration (s)</span>
              <input
                type="number"
                step={0.1}
                min={0.2}
                max={Math.min(60, Math.max(0.2, sequenceDuration - draft.start || 60))}
                value={Number(draft.duration.toFixed(2))}
                onChange={(e) =>
                  updateDraft((p) => ({
                    ...p,
                    duration: Math.max(0.2, Number(e.target.value) || 0.2)
                  }))
                }
              />
            </label>
          </div>

          <div className="motion-grid-2">
            <label>
              <span>Enter (ms)</span>
              <input
                type="number"
                step={20}
                min={0}
                max={2000}
                value={draft.animation.enterMs}
                onChange={(e) =>
                  updateDraft((p) => ({
                    ...p,
                    animation: { ...p.animation, enterMs: Math.max(0, Number(e.target.value) || 0) }
                  }))
                }
              />
            </label>
            <label>
              <span>Exit (ms)</span>
              <input
                type="number"
                step={20}
                min={0}
                max={2000}
                value={draft.animation.exitMs}
                onChange={(e) =>
                  updateDraft((p) => ({
                    ...p,
                    animation: { ...p.animation, exitMs: Math.max(0, Number(e.target.value) || 0) }
                  }))
                }
              />
            </label>
          </div>

          <div className="motion-anchor-block">
            <span>Canvas Position</span>
            <div className="motion-anchor-grid" role="group" aria-label="Position anchors">
              {ANCHORS.map((a) => {
                const near =
                  Math.abs(draft.position.x - a.x) < 0.04 && Math.abs(draft.position.y - a.y) < 0.04;
                return (
                  <button
                    key={a.label}
                    type="button"
                    aria-pressed={near}
                    onClick={() => updateDraft((p) => ({ ...p, position: { x: a.x, y: a.y } }))}
                  >
                    {a.label}
                  </button>
                );
              })}
            </div>
            <div className="motion-grid-2">
              <label>
                <span>X · {Math.round(draft.position.x * 100)}%</span>
                <input
                  type="range"
                  min={0.08}
                  max={0.92}
                  step={0.01}
                  value={draft.position.x}
                  onChange={(e) =>
                    updateDraft((p) => ({ ...p, position: { ...p.position, x: Number(e.target.value) } }))
                  }
                />
              </label>
              <label>
                <span>Y · {Math.round(draft.position.y * 100)}%</span>
                <input
                  type="range"
                  min={0.08}
                  max={0.92}
                  step={0.01}
                  value={draft.position.y}
                  onChange={(e) =>
                    updateDraft((p) => ({ ...p, position: { ...p.position, y: Number(e.target.value) } }))
                  }
                />
              </label>
            </div>
          </div>

          <div className="motion-style-block">
            <span>Accent &amp; Plate Colors</span>
            <div className="motion-swatch-row">
              {ACCENT_PALETTE.map((sw) => (
                <button
                  key={sw.hex}
                  type="button"
                  title={sw.name}
                  aria-pressed={draft.style.accentColor.toLowerCase() === sw.hex}
                  style={{ background: sw.hex }}
                  onClick={() =>
                    updateDraft((p) => ({ ...p, style: { ...p.style, accentColor: sw.hex } }))
                  }
                />
              ))}
            </div>
            <div className="motion-grid-3">
              <label>
                <span>Accent</span>
                <input
                  type="color"
                  value={draft.style.accentColor}
                  onChange={(e) =>
                    updateDraft((p) => ({ ...p, style: { ...p.style, accentColor: e.target.value } }))
                  }
                />
              </label>
              <label>
                <span>Text</span>
                <input
                  type="color"
                  value={draft.style.textColor}
                  onChange={(e) =>
                    updateDraft((p) => ({ ...p, style: { ...p.style, textColor: e.target.value } }))
                  }
                />
              </label>
              <label>
                <span>Plate</span>
                <input
                  type="color"
                  value={draft.style.backgroundColor}
                  onChange={(e) =>
                    updateDraft((p) => ({
                      ...p,
                      style: { ...p.style, backgroundColor: e.target.value }
                    }))
                  }
                />
              </label>
            </div>
          </div>

          <div className="motion-actions-row">
            <button type="button" onClick={() => onReplay(draft)}>
              ▶ Replay
            </button>
            <button type="button" onClick={() => onDuplicate(selectedItem.id)}>
              Duplicate
            </button>
            <button
              type="button"
              onClick={() =>
                updateDraft((p) => ({
                  ...p,
                  position: { ...KEY_IDEA_V1_DEFAULTS.position },
                  style: { ...KEY_IDEA_V1_DEFAULTS.style },
                  animation: { ...KEY_IDEA_V1_DEFAULTS.animation }
                }))
              }
            >
              Reset Style
            </button>
            <button
              type="button"
              className="btn-danger-outline"
              onClick={() => onRemove(selectedItem.id)}
            >
              Remove
            </button>
          </div>

          <div className="motion-commit-row">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!hasChanges || !sanitizeMotionText(draft.text)}
              onClick={applyDraft}
            >
              Apply callout
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={!hasChanges}
              onClick={() => {
                setDraft(selectedItem);
                onDraftChange(null);
              }}
            >
              Discard
            </button>
          </div>
        </fieldset>
      )}
    </section>
  );
};
