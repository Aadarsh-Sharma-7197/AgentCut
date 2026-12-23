import React, { useEffect, useMemo, useState } from "react";
import type { MediaAsset, Timeline } from "@agentcut/shared";
import {
  approveBeatProposalApi,
  suggestBeatsApi,
  type BeatProposalBatchClient,
  type BeatProposalSuggestionClient,
  type BeatSyncModeClient
} from "../../api/drafts";

export interface BeatMapClientData {
  id: string;
  projectId: string;
  assetId: string;
  analysisVersion: string;
  status: "queued" | "processing" | "completed" | "failed" | "canceled";
  reliable: boolean;
  tempoBpm?: number;
  confidence?: number;
  duration?: number;
  beats: number[];
  reason?: string;
  error?: string;
}

export type BeatSyncSuggestionClient = BeatProposalSuggestionClient;

interface BeatInspectorProps {
  projectId: string;
  timeline: Timeline;
  assets: MediaAsset[];
  locked?: boolean;
  beatMap: BeatMapClientData | null;
  showBeatMarkers: boolean;
  snapToBeats: boolean;
  projectedCount: number;
  onBeatMapLoaded: (data: BeatMapClientData | null) => void;
  onToggleShowMarkers: (show: boolean) => void;
  onToggleSnapToBeats: (snap: boolean) => void;
  onApplyBeatTimeline: (timeline: Timeline, executionId: string, appliedCount: number) => void;
  onBeforeApplyBeatProposal?: () => Promise<void>;
  onBeatApplyError?: () => void;
  onSeek?: (time: number) => void;
}

export const BeatInspector: React.FC<BeatInspectorProps> = ({
  projectId,
  timeline,
  assets,
  locked = false,
  beatMap,
  showBeatMarkers,
  snapToBeats,
  projectedCount,
  onBeatMapLoaded,
  onToggleShowMarkers,
  onToggleSnapToBeats,
  onApplyBeatTimeline,
  onBeforeApplyBeatProposal,
  onBeatApplyError,
  onSeek
}) => {
  const audioCandidates = useMemo(() => {
    const timelineMusicIds = new Set(
      timeline.tracks
        .filter((t) => (t.role === "music" || t.type === "audio") && t.clips.length > 0)
        .flatMap((t) => t.clips.map((c) => c.assetId))
    );
    const list = assets.filter(
      (a) => a.role === "soundtrack" || timelineMusicIds.has(a.id) || (Boolean(a.audioCodec) && !a.videoCodec)
    );
    return list.length > 0 ? list : assets.filter((a) => Boolean(a.audioCodec));
  }, [assets, timeline.tracks]);

  const [selectedAssetId, setSelectedAssetId] = useState<string>("");
  const [syncMode, setSyncMode] = useState<BeatSyncModeClient>("gentle");
  const [busy, setBusy] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [applying, setApplying] = useState(false);
  const [proposalBatch, setProposalBatch] = useState<BeatProposalBatchClient | null>(null);
  const [selectedClipIds, setSelectedClipIds] = useState<Set<string>>(new Set());
  const [message, setMessage] = useState<string>("");
  const suggestions = proposalBatch?.suggestions ?? null;

  useEffect(() => {
    if (!selectedAssetId && audioCandidates.length > 0) {
      setSelectedAssetId(audioCandidates[0].id);
    }
  }, [audioCandidates, selectedAssetId]);

  useEffect(() => {
    if (!selectedAssetId) {
      onBeatMapLoaded(null);
      return;
    }
    const ctrl = new AbortController();
    fetch(`/api/projects/${projectId}/media/${selectedAssetId}/beats`, { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!ctrl.signal.aborted) {
          onBeatMapLoaded(json?.data ?? null);
        }
      })
      .catch(() => {});
    return () => ctrl.abort();
  }, [projectId, selectedAssetId, onBeatMapLoaded]);

  async function detectBeats(force = false) {
    if (!selectedAssetId || busy || locked) return;
    setBusy(true);
    setMessage("");
    setProposalBatch(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/media/${selectedAssetId}/beats`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force })
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Beat detection failed.");
      onBeatMapLoaded(json.data);
      if (json.data?.reliable) {
        onToggleShowMarkers(true);
      }
      setMessage(json.data?.reason || "Beat detection complete.");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Could not analyze beats.");
    } finally {
      setBusy(false);
    }
  }

  async function cancelBeats() {
    if (!selectedAssetId) return;
    try {
      const res = await fetch(`/api/projects/${projectId}/media/${selectedAssetId}/beats/cancel`, {
        method: "POST"
      });
      const json = await res.json();
      if (res.ok && json?.data) {
        onBeatMapLoaded(json.data);
      }
    } catch {}
    setBusy(false);
  }

  async function loadSuggestions() {
    if (!selectedAssetId || suggesting || locked) return;
    setSuggesting(true);
    setMessage("");
    try {
      const batch = await suggestBeatsApi(projectId, {
        assetId: selectedAssetId,
        syncMode,
        lockedRanges: timeline.settings.protectedRanges
      });
      setProposalBatch(batch);
      setSelectedClipIds(new Set(batch.suggestions.map((s) => s.clipId)));
      setMessage(batch.summary || "");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Could not generate synced edit suggestions.");
    } finally {
      setSuggesting(false);
    }
  }

  async function applyApprovedProposal() {
    if (!proposalBatch || applying || locked) return;
    const chosen = proposalBatch.suggestions
      .map((s) => s.clipId)
      .filter((id) => selectedClipIds.has(id));
    if (chosen.length === 0) {
      setMessage("Select at least one timing adjustment to apply.");
      return;
    }
    setApplying(true);
    setMessage("");
    try {
      if (onBeforeApplyBeatProposal) {
        await onBeforeApplyBeatProposal();
      }
      const res = await approveBeatProposalApi(projectId, proposalBatch.proposalId, {
        proposalHash: proposalBatch.proposalHash,
        expectedTimelineRevision: proposalBatch.baseTimelineRevision,
        selectedClipIds: chosen
      });
      setProposalBatch(null);
      setSelectedClipIds(new Set());
      onApplyBeatTimeline(res.timeline, res.executionId, res.appliedCount);
      setMessage(`Applied ${res.appliedCount} signed beat adjustment(s) cleanly.`);
    } catch (err) {
      onBeatApplyError?.();
      setMessage(err instanceof Error ? err.message : "Could not apply beat suggestions.");
    } finally {
      setApplying(false);
    }
  }

  return (
    <section className="clip-effects beat-inspector" aria-label="Music Beat Sync">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
        <h3 style={{ margin: 0 }}>Music Beat Sync</h3>
        <span style={{ fontSize: "0.72rem", color: "var(--desk-muted)" }}>librosa</span>
      </div>

      {audioCandidates.length === 0 ? (
        <p style={{ color: "var(--desk-muted)", margin: 0 }}>
          Import music or add an audio clip to analyze musical beats.
        </p>
      ) : (
        <>
          <label>
            <span>Track source</span>
            <select
              value={selectedAssetId}
              disabled={busy || locked}
              onChange={(e) => {
                setSelectedAssetId(e.target.value);
                setProposalBatch(null);
                setMessage("");
              }}
            >
              {audioCandidates.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.originalName} ({a.role ?? "audio"})
                </option>
              ))}
            </select>
          </label>

          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy || locked || !selectedAssetId}
              onClick={() => void detectBeats(false)}
            >
              {busy ? "Analyzing beats…" : beatMap?.status === "completed" ? "Detect Beats" : "Analyze Beats"}
            </button>
            {beatMap?.status === "completed" && !busy && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={locked}
                onClick={() => void detectBeats(true)}
              >
                Reanalyze
              </button>
            )}
            {busy && (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void cancelBeats()}>
                Cancel
              </button>
            )}
          </div>

          {beatMap && (
            <div className="beat-status-box" data-reliable={beatMap.reliable}>
              {beatMap.reliable ? (
                <>
                  <strong>{beatMap.tempoBpm ?? "—"} BPM</strong> · {beatMap.beats.length} source beats ·{" "}
                  {projectedCount} on timeline
                </>
              ) : (
                <span>{beatMap.reason || beatMap.error || `Status: ${beatMap.status}`}</span>
              )}
            </div>
          )}

          {beatMap?.reliable && (
            <>
              <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  style={{ width: "auto" }}
                  type="checkbox"
                  checked={showBeatMarkers}
                  onChange={(e) => onToggleShowMarkers(e.target.checked)}
                />
                Show beat markers on timeline ruler
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  style={{ width: "auto" }}
                  type="checkbox"
                  checked={snapToBeats}
                  onChange={(e) => onToggleSnapToBeats(e.target.checked)}
                />
                Snap clips &amp; callouts to beat markers
              </label>

              <label>
                <span>Sync style</span>
                <select
                  value={syncMode}
                  disabled={suggesting || applying || locked}
                  onChange={(e) => {
                    setSyncMode(e.target.value as BeatSyncModeClient);
                    setProposalBatch(null);
                  }}
                >
                  <option value="gentle">Gentle (±180 ms)</option>
                  <option value="balanced">Balanced (±300 ms)</option>
                  <option value="energetic">Energetic (±420 ms)</option>
                </select>
              </label>

              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={suggesting || applying || locked || projectedCount === 0}
                onClick={() => void loadSuggestions()}
              >
                {suggesting ? "Checking B-roll timing…" : "Suggest synced B-roll cuts"}
              </button>
            </>
          )}

          {suggestions && suggestions.length > 0 && proposalBatch && (
            <div className="beat-suggestions-review">
              <small style={{ color: "var(--ac-accent)", fontWeight: 650 }}>
                Review signed timing shifts ({selectedClipIds.size}/{suggestions.length}) · Rev {proposalBatch.baseTimelineRevision}
              </small>
              <ul style={{ margin: "0.35rem 0", paddingLeft: "0.2rem", listStyle: "none", fontSize: "0.76rem", display: "grid", gap: "0.35rem" }}>
                {suggestions.map((s) => (
                  <li key={s.clipId} style={{ display: "flex", alignItems: "center", gap: "0.4rem", flexWrap: "wrap" }}>
                    <input
                      type="checkbox"
                      style={{ width: "auto" }}
                      aria-label={`Select beat shift for ${s.clipId}`}
                      checked={selectedClipIds.has(s.clipId)}
                      disabled={applying || locked}
                      onChange={(e) => {
                        setSelectedClipIds((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(s.clipId);
                          else next.delete(s.clipId);
                          return next;
                        });
                      }}
                    />
                    <span>{s.reason}</span>{" "}
                    <small style={{ color: "var(--desk-muted)" }}>
                      ({s.beforeMs}ms → {s.afterMs}ms)
                    </small>
                    {onSeek && (
                      <button
                        type="button"
                        style={{ marginLeft: "auto", padding: "1px 6px", fontSize: "0.68rem" }}
                        onClick={() => onSeek(s.afterSec)}
                      >
                        Peek
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={locked || applying || selectedClipIds.size === 0}
                  onClick={() => void applyApprovedProposal()}
                >
                  {applying ? "Applying…" : "Apply Selected Edits"}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={applying}
                  onClick={() => setProposalBatch(null)}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {message && <small style={{ color: "var(--desk-muted)", lineHeight: 1.4 }}>{message}</small>}
        </>
      )}
    </section>
  );
};
