import React, { useEffect, useMemo, useRef, useState } from "react";
import type { CreativeDraft, MediaAsset, Timeline } from "@agentcut/shared";
import { getTimelineDuration } from "@agentcut/shared";
import { Lock, RotateCcw, SlidersHorizontal, Sparkles, Unlock, X } from "lucide-react";
import {
  approveDraftApi,
  createDraftApi,
  reviseDraftApi,
  selectDraftVariantApi,
  swapCutawayApi,
  updateDraftLocksApi
} from "../../api/drafts";
import type { ApproveAgentRequestResponse } from "../../api/agent";
import { TimelinePreview } from "../timeline/TimelinePreview";
import { PlanReviewCard } from "./PlanReviewCard";
import { Button } from "../ui/controls";

interface DraftReviewStageProps {
  projectId: string;
  draft: CreativeDraft & { stale?: boolean };
  liveTimeline: Timeline;
  mediaAssets: MediaAsset[];
  onDraftUpdated: (draft: CreativeDraft) => void;
  onBeforeApprove: () => Promise<void>;
  onApproveError?: () => void;
  onApproved: (res: ApproveAgentRequestResponse) => Promise<void>;
  onExitToTimeline: () => void;
}

export const DraftReviewStage: React.FC<DraftReviewStageProps> = ({
  projectId,
  draft,
  liveTimeline,
  mediaAssets,
  onDraftUpdated,
  onBeforeApprove,
  onApproveError,
  onApproved,
  onExitToTimeline
}) => {
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [followUp, setFollowUp] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const detailsTriggerRef = useRef<HTMLButtonElement>(null);
  const closeDetailsRef = useRef<HTMLButtonElement>(null);
  const approvingRef = useRef(false);

  const activeVariant = useMemo(
    () => draft.variants.find((v) => v.id === draft.activeVariant) ?? draft.variants[0],
    [draft]
  );

  const previewTimeline = activeVariant?.timelinePreview ?? liveTimeline;
  const totalDuration = useMemo(() => getTimelineDuration(previewTimeline), [previewTimeline]);

  useEffect(() => {
    if (!detailsOpen) return;
    closeDetailsRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDetailsOpen(false);
        detailsTriggerRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [detailsOpen]);

  const handleSelectVariant = async (id: "A" | "B") => {
    if (busy || id === draft.activeVariant) return;
    setBusy(true);
    setErrorMessage(null);
    setIsPlaying(false);
    setCurrentTime(0);
    try {
      const updated = await selectDraftVariantApi(projectId, draft.id, id);
      onDraftUpdated(updated);
      setStatusMessage(`Switched preview to Opening ${id} (persisted timeline unchanged).`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not switch opening.");
    } finally {
      setBusy(false);
    }
  };

  const toggleLockFirst7 = async () => {
    if (busy) return;
    const has7 = draft.lockedRanges.some((r) => r.timelineStart === 0 && Math.abs(r.timelineEnd - 7) < 0.1);
    const nextLocks = has7
      ? draft.lockedRanges.filter((r) => !(r.timelineStart === 0 && Math.abs(r.timelineEnd - 7) < 0.1))
      : [
          ...draft.lockedRanges,
          {
            id: "lock_first_7s",
            timelineStart: 0,
            timelineEnd: Math.min(7, Math.max(1, totalDuration)),
            reason: "User locked opening segment",
            lockVideo: true,
            lockAudio: true,
            lockCaptions: true,
            lockEffects: true
          }
        ];
    setBusy(true);
    try {
      const updated = await updateDraftLocksApi(projectId, draft.id, nextLocks);
      onDraftUpdated(updated);
      setStatusMessage(has7 ? "Unlocked opening 7s." : "Locked first 7s (video, audio, captions, and effects protected).");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not update locks.");
    } finally {
      setBusy(false);
    }
  };

  const handleRevise = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = followUp.trim();
    if (!clean || busy) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await reviseDraftApi(projectId, draft.id, clean);
      onDraftUpdated(res.draft);
      setFollowUp("");
      setCurrentTime(res.affectedRange.start);
      setIsPlaying(true);
      setStatusMessage(`${res.summary} Replaying from ${res.affectedRange.start.toFixed(1)}s.`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not revise draft.");
    } finally {
      setBusy(false);
    }
  };

  const handleApproveDraft = async () => {
    if (approvingRef.current || busy || !activeVariant) return;
    approvingRef.current = true;
    setBusy(true);
    setErrorMessage(null);
    try {
      await onBeforeApprove();
      const res = await approveDraftApi(projectId, draft.id, {
        variantId: activeVariant.id,
        planHash: activeVariant.planHash,
        expectedTimelineRevision: liveTimeline.revision ?? 1
      });
      await onApproved(res);
      onExitToTimeline();
    } catch (err) {
      onApproveError?.();
      setErrorMessage(err instanceof Error ? err.message : "Approval failed.");
    } finally {
      approvingRef.current = false;
      setBusy(false);
    }
  };

  const handleCutawayAction = async (
    beatId: string,
    action: "swap" | "remove" | "adjust" | "lock",
    extra?: { newAssetId?: string; timelineStart?: number; duration?: number; locked?: boolean }
  ) => {
    if (busy) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const updated = await swapCutawayApi(projectId, draft.id, { beatId, action, ...extra });
      onDraftUpdated(updated);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : "Could not update cutaway.");
    } finally {
      setBusy(false);
    }
  };

  const hasFirst7Locked = draft.lockedRanges.some((r) => r.timelineStart === 0 && Math.abs(r.timelineEnd - 7) < 0.1);
  const ownedCutawayAssets = mediaAssets.filter((a) => a.videoCodec && a.role !== "reference" && !a.excludeFromExport);

  return (
    <section className="draft-stage" aria-label="Playable first-cut draft review">
      <header className="draft-stage-header">
        <div>
          <span className="composer-kicker">
            Playable Draft · {activeVariant?.generatedBy === "local-fallback" ? "Local analysis cut (Gemini not required)" : "AI-grounded cut"}
          </span>
          <h2>{activeVariant?.label || "First cut draft"}</h2>
          <p className="draft-reason">{activeVariant?.reason}</p>
        </div>
        <div className="draft-header-actions">
          {!draft.lockedRanges.length && !activeVariant.cutawayPlacements.some(p => p.locked) && (
            <Button type="button" variant="outline" size="sm" disabled={busy || !!draft.stale}
              title="Start a new proposal from the original brief and current timeline"
              onClick={async () => {
                setBusy(true);
                setIsPlaying(false);
                setErrorMessage(null);
                try {
                  const updated = await createDraftApi(projectId, {
                    prompt: draft.brief.objective,
                    format: draft.brief.outputFormat,
                    targetDurationSeconds: draft.brief.targetDurationSeconds
                  });
                  setCurrentTime(0);
                  onDraftUpdated(updated);
                  setStatusMessage("New proposal ready. Your timeline is unchanged.");
                } catch (err) {
                  setErrorMessage(err instanceof Error ? err.message : "Could not rebuild the proposal.");
                } finally {
                  setBusy(false);
                }
              }}>
              <RotateCcw size={14} /> Rebuild from brief
            </Button>
          )}
          <Button
            ref={detailsTriggerRef}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setDetailsOpen(true)}
          >
            <SlidersHorizontal size={14} /> Technical details
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={onExitToTimeline}>
            Open full editor directly
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={busy || Boolean(draft.stale) || Boolean(draft.brief.conflictQuestion)}
            onClick={() => void handleApproveDraft()}
          >
            <Sparkles size={14} /> Approve &amp; commit cut
          </Button>
        </div>
      </header>

      {draft.brief.conflictQuestion && (
        <div className="error-banner" role="alert">
          <span>{draft.brief.conflictQuestion}</span>
        </div>
      )}

      {draft.stale && (
        <div className="error-banner" role="alert">
          <span>The timeline changed since this draft was generated (base rev {draft.baseRevision}, live rev {liveTimeline.revision ?? 1}). Re-generate a fresh draft before approving.</span>
        </div>
      )}

      {activeVariant && activeVariant.limitations.length > 0 && (
        <div className="draft-limitations" role="note">
          {activeVariant.limitations.map((lim, i) => (
            <div key={i}>• {lim}</div>
          ))}
        </div>
      )}

      <div className="draft-ab-bar" role="tablist" aria-label="Compare openings">
        {draft.variants.map((v) => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={v.id === draft.activeVariant}
            className={`btn btn-sm ${v.id === draft.activeVariant ? "btn-primary" : "btn-secondary"}`}
            disabled={busy}
            onClick={() => void handleSelectVariant(v.id)}
          >
            Opening {v.id} · {v.hookStyle === "payoff-first" ? "Payoff first" : v.hookStyle === "problem-first" ? "Buildup first" : "Best cut"}
          </button>
        ))}
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => {
            setCurrentTime(0);
            setIsPlaying(true);
          }}
        >
          <RotateCcw size={13} /> Replay opening
        </button>
        <button
          type="button"
          className={`btn btn-sm ${hasFirst7Locked ? "btn-primary" : "btn-secondary"}`}
          disabled={busy}
          onClick={() => void toggleLockFirst7()}
        >
          {hasFirst7Locked ? <Lock size={13} /> : <Unlock size={13} />}
          {hasFirst7Locked ? "First 7s locked" : "Lock first 7s"}
        </button>
      </div>

      {draft.singleVariantReason && (
        <p className="draft-single-note">{draft.singleVariantReason}</p>
      )}

      <div className="draft-monitor-wrap">
        <TimelinePreview
          projectId={projectId}
          timeline={previewTimeline}
          currentTime={currentTime}
          totalDuration={totalDuration}
          isPlaying={isPlaying}
          onTogglePlay={() => setIsPlaying((p) => !p)}
          onSeek={setCurrentTime}
          mediaAssets={mediaAssets}
          frameRate={previewTimeline.settings.frameRate || 30}
        />
      </div>

      {statusMessage && <p className="draft-status" role="status">{statusMessage}</p>}
      {errorMessage && <div className="error-banner" role="alert">{errorMessage}</div>}

      {/* Phase 4 Cutaway Controls */}
      {activeVariant && (activeVariant.cutawayPlacements.length > 0 || activeVariant.missingShotSuggestions.length > 0) && (
        <section className="draft-cutaways" aria-label="Cutaway controls">
          <h3>Cutaways &amp; B-roll</h3>
          {activeVariant.cutawayPlacements.map((p) => (
            <div key={p.beatId} className="draft-cutaway-row">
              {p.selected ? (
                <>
                  <span>
                    <strong>{p.selected.assetName}</strong> @ {p.timelineStart.toFixed(1)}s ({p.duration.toFixed(1)}s) — {p.selected.reason}
                  </span>
                  <div className="draft-cutaway-actions">
                    {p.alternatives.length > 1 && (
                      <select
                        aria-label="Swap cutaway candidate"
                        value={p.selected.assetId}
                        disabled={busy || p.locked}
                        onChange={(e) => void handleCutawayAction(p.beatId, "swap", { newAssetId: e.target.value })}
                      >
                        {p.alternatives.map((alt) => (
                          <option key={alt.assetId} value={alt.assetId}>
                            {alt.assetName} ({Math.round(alt.score * 100)}%)
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy}
                      onClick={() => void handleCutawayAction(p.beatId, "lock", { locked: !p.locked })}
                    >
                      {p.locked ? "Unlock" : "Lock"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={busy || p.locked}
                      onClick={() => void handleCutawayAction(p.beatId, "remove")}
                    >
                      Remove
                    </button>
                  </div>
                </>
              ) : (
                <div className="draft-missing-shot">
                  <span>{p.missingShotSuggestion || "No relevant owned cutaway matched this beat."}</span>
                  {ownedCutawayAssets.length > 0 && (
                    <select
                      aria-label="Assign owned shot"
                      defaultValue=""
                      onChange={(e) => {
                        if (e.target.value) {
                          void handleCutawayAction(p.beatId, "swap", { newAssetId: e.target.value });
                        }
                      }}
                    >
                      <option value="">Choose owned clip…</option>
                      {ownedCutawayAssets.map((a) => (
                        <option key={a.id} value={a.id}>{a.originalName}</option>
                      ))}
                    </select>
                  )}
                </div>
              )}
            </div>
          ))}
        </section>
      )}

      {/* Scoped Follow-up Revision */}
      <form onSubmit={handleRevise} className="draft-revise-form">
        <label htmlFor="draft-follow-up" className="sr-only">Explain what to refine</label>
        <input
          id="draft-follow-up"
          type="text"
          value={followUp}
          disabled={busy}
          onChange={(e) => setFollowUp(e.target.value)}
          placeholder="Refine this draft (e.g. 'Keep the first 7 seconds, remove second cutaway and make the rest calmer')"
        />
        <Button type="submit" size="sm" disabled={busy || !followUp.trim()}>
          Refine draft
        </Button>
      </form>

      {/* Right-side accessible technical details overlay */}
      {detailsOpen && (
        <aside className="draft-details-overlay" role="dialog" aria-modal="true" aria-label="Technical draft details">
          <div className="draft-details-head">
            <h3>Technical plan &amp; brief</h3>
            <button
              ref={closeDetailsRef}
              type="button"
              className="btn btn-secondary btn-sm"
              aria-label="Close technical details"
              onClick={() => {
                setDetailsOpen(false);
                detailsTriggerRef.current?.focus();
              }}
            >
              <X size={15} /> Close
            </button>
          </div>
          <div className="draft-details-body">
            <h4>Creative brief provenance</h4>
            <ul>
              <li>Format: {draft.brief.outputFormat} ({draft.brief.fieldProvenance.outputFormat})</li>
              <li>Mood / pacing: {draft.brief.mood} / {draft.brief.pacing}</li>
              <li>Music policy: {draft.brief.musicPolicy}</li>
              <li>Style reference assets excluded from export: {draft.brief.referenceAssetIds.length}</li>
            </ul>
            {activeVariant && (
              <PlanReviewCard
                plan={activeVariant.editingPlan}
                timeline={liveTimeline}
                mediaAssets={mediaAssets}
                isApproving={busy}
                onApprove={() => void handleApproveDraft()}
                onReject={() => setDetailsOpen(false)}
              />
            )}
          </div>
        </aside>
      )}
    </section>
  );
};
