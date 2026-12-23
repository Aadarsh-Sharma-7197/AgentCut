import React, { useState, useEffect, useRef, useCallback } from "react";
import { planRequiresExplicitReview, type AgentRequest, type Timeline, type EditorSelection, type MediaAsset } from "@agentcut/shared";
import {
  createAgentRequestApi,
  getAgentRequestApi,
  listAgentRequestsApi,
  approveAgentRequestApi,
  rejectAgentRequestApi,
  cancelAgentRequestApi,
  type ApproveAgentRequestResponse,
  type AgentApiError
} from "../../api/agent";
import { PlanReviewCard } from "./PlanReviewCard";
import { ShortsReview } from "./ShortsReview";
import type { ProjectShort } from "../../api/shorts";
import { useProjectEvents } from "../../hooks/useProjectEvents";
import "./agent.css";

interface AgentAssistantPanelProps {
  projectId: string;
  timeline: Timeline | null;
  mediaAssets: MediaAsset[];
  selection: EditorSelection;
  onApplyExecution: (res: ApproveAgentRequestResponse) => Promise<void> | void;
  onRefreshTimeline: () => Promise<void> | void;
  onSelectShort?: (short: ProjectShort) => void;
  onShortsChanged?: (shorts: ProjectShort[]) => void;
  initialPrompt?: string;
  onInitialPromptConsumed?: () => void;
  onClose?: () => void;
  onBeforeApprove?: () => Promise<void>;
  onExecutionStateChange?: (isExecuting: boolean) => void;
}

export const AgentAssistantPanel: React.FC<AgentAssistantPanelProps> = ({
  projectId,
  timeline,
  mediaAssets,
  selection,
  onApplyExecution,
  onRefreshTimeline,
  onSelectShort,
  onShortsChanged,
  initialPrompt,
  onInitialPromptConsumed,
  onClose,
  onBeforeApprove,
  onExecutionStateChange
}) => {
  const [autoApply, setAutoApply] = useState(false);
  const [shortsSource,setShortsSource]=useState<MediaAsset>();
  const automaticRequest = useRef<string | null>(null);
  const applying = useRef(false);
  const [history, setHistory] = useState<AgentRequest[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyError, setHistoryError] = useState("");
  useEffect(() => {
    if (!historyOpen) return;
    let current = true;
    setHistoryError("");
    listAgentRequestsApi(projectId, { limit: 12 })
      .then(items => { if (current) setHistory(items); })
      .catch(() => { if (current) setHistoryError("Command history could not load."); });
    return () => { current = false; };
  }, [historyOpen, projectId]);
  const [prompt, setPrompt] = useState("");
  const [activeRequest, setActiveRequest] = useState<AgentRequest | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isApproving, setIsApproving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [uncertainState, setUncertainState] = useState<boolean>(false);

  const pollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollAttemptsRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);

  const MAX_POLL_ATTEMPTS = 30; // 30 attempts * 1s = 30s bounded polling
  const POLL_INTERVAL_MS = 1000;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      onExecutionStateChange?.(false);
      if (pollTimeoutRef.current) {
        clearTimeout(pollTimeoutRef.current);
      }
    };
  }, [onExecutionStateChange]);

  const clearPolling = useCallback(() => {
    if (pollTimeoutRef.current) {
      clearTimeout(pollTimeoutRef.current);
      pollTimeoutRef.current = null;
    }
    pollAttemptsRef.current = 0;
  }, []);

  const pollRef = useRef<(requestId: string) => Promise<void>>(async () => {});
  const activeRequestIdRef = useRef<string | null>(null);
  activeRequestIdRef.current = activeRequest?.id ?? null;

  const { connected: wsConnected } = useProjectEvents(projectId, (event) => {
    if (event.type === "agent:update" && activeRequestIdRef.current === event.requestId) {
      clearPolling();
      void pollRef.current(event.requestId);
    }
  });

  const pollRequestStatus = useCallback(
    async (requestId: string) => {
      if (!isMountedRef.current) return;

      pollAttemptsRef.current += 1;
      try {
        const updated = await getAgentRequestApi(projectId, requestId);
        if (!isMountedRef.current) return;

        setActiveRequest(updated);

        // Terminal or stable interactive states stop polling
        if (updated.status === "executing") {
          onExecutionStateChange?.(true);
        } else if (
          updated.status === "awaiting_approval" ||
          updated.status === "completed" ||
          updated.status === "failed" ||
          updated.status === "canceled"
        ) {
          onExecutionStateChange?.(false);
          clearPolling();
          setUncertainState(false);
          return;
        }

        // Check bounded polling deadline
        if (pollAttemptsRef.current >= MAX_POLL_ATTEMPTS) {
          onExecutionStateChange?.(false);
          clearPolling();
          setUncertainState(true);
          return;
        }

        // Schedule next fallback poll (slow when WS push is connected, 1s fallback otherwise)
        pollTimeoutRef.current = setTimeout(() => {
          void pollRequestStatus(requestId);
        }, wsConnected ? 10000 : POLL_INTERVAL_MS);
      } catch (err) {
        if (!isMountedRef.current) return;
        // Network or server error during poll
        if (pollAttemptsRef.current >= MAX_POLL_ATTEMPTS) {
          onExecutionStateChange?.(false);
          clearPolling();
          setUncertainState(true);
        } else {
          pollTimeoutRef.current = setTimeout(() => {
            void pollRequestStatus(requestId);
          }, wsConnected ? 10000 : POLL_INTERVAL_MS);
        }
      }
    },
    [projectId, clearPolling, onExecutionStateChange, wsConnected]
  );

  pollRef.current = pollRequestStatus;

  const pending = !!activeRequest && ["queued", "processing", "executing", "awaiting_approval"].includes(activeRequest.status);
  const busy = pending || isSubmitting || isApproving || !!shortsSource;

  const dispatchPrompt = useCallback(async (cleanPrompt: string) => {
    if (!cleanPrompt || !timeline) return;
    if (/^(?:please\s+)?(?:make|create|generate|export)\s+(?:me\s+)?(?:3|three)\s+(?:youtube\s+)?shorts(?:\s+from\s+(?:this|the selected)\s+(?:clip|video|source|recording))?[.!]?$/i.test(cleanPrompt)) {
      const videos=mediaAssets.filter(a=>a.width>0 && a.role !== "reference" && !a.excludeFromExport);
      const source=videos.find(a=>a.id===selection.sourceId) ?? videos[0];
      setActiveRequest(null);setErrorMessage(null);setShortsSource(source ?? null as unknown as MediaAsset);setPrompt("");return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    setUncertainState(false);
    clearPolling();

    try {
      const created = await createAgentRequestApi(projectId, {
        prompt: cleanPrompt,
        selection,
        replyTo: activeRequest?.status === "completed" && !activeRequest.executionReceipt && activeRequest.result?.summary?.includes("?")
          ? activeRequest.id : undefined
      });
      if (!isMountedRef.current) return;
      automaticRequest.current = autoApply ? created.id : null;
      setActiveRequest(created);
      setPrompt("");

      if (created.status === "queued" || created.status === "processing") {
        pollTimeoutRef.current = setTimeout(() => {
          void pollRequestStatus(created.id);
        }, POLL_INTERVAL_MS);
      }
    } catch (err: unknown) {
      const apiErr = err as AgentApiError;
      setErrorMessage(apiErr.message || "Failed to create agent request.");
    } finally {
      setIsSubmitting(false);
    }
  }, [activeRequest, autoApply, clearPolling, mediaAssets, pollRequestStatus, projectId, selection, timeline]);

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt || busy || !timeline) return;
    await dispatchPrompt(cleanPrompt);
  };

  useEffect(() => {
    if (!initialPrompt || !timeline || busy) return;
    const text = initialPrompt.trim();
    onInitialPromptConsumed?.();
    if (text) void dispatchPrompt(text);
  }, [initialPrompt, timeline, busy, dispatchPrompt, onInitialPromptConsumed]);

  const handleApprove = useCallback(async (isAutoApproved = false) => {
    if (!activeRequest || applying.current) return;
    const plan = activeRequest.editingPlan ?? activeRequest.approvalPlan?.editingPlan;
    if (!plan || !plan.planHash) {
      setErrorMessage("Agent request does not contain a valid hashed editing plan.");
      return;
    }

    applying.current = true;
    setIsApproving(true);
    try {
      // 1. Drain any in-flight local saves and lock timeline before dispatching CAS approval
      if (onBeforeApprove) {
        await onBeforeApprove();
      }
      onExecutionStateChange?.(true);
      setErrorMessage(null);

      const payload = {
        planHash: plan.planHash,
        expectedTimelineRevision: plan.targetTimelineRevision ?? timeline?.revision ?? 1,
        ...(isAutoApproved === true ? { autoApproved: true } : {})
      };

      const res = await approveAgentRequestApi(projectId, activeRequest.id, payload);
      setActiveRequest(res.request);

      // Authoritatively apply synchronized timeline and history
      await onApplyExecution(res);
      if (res.request.status === "completed" && /\b(?:three|3)\s+(?:youtube\s+)?shorts\b/i.test(res.request.prompt)) {
        const videos = mediaAssets.filter((a) => a.width > 0);
        const src = videos.find((a) => a.id === selection.sourceId) ?? videos[0];
        if (src) setShortsSource(src);
      }
    } catch (err: unknown) {
      onExecutionStateChange?.(false);
      const apiErr = err as AgentApiError;
      if (apiErr.code === "STALE_TIMELINE_REVISION") {
        setErrorMessage(
          "Timeline revision conflict: The timeline was modified since this plan was proposed. The plan is now stale. Please refresh the timeline and generate a fresh plan."
        );
        void onRefreshTimeline();
      } else {
        setErrorMessage(apiErr.message || "Failed to approve editing plan.");
      }
    } finally {
      applying.current = false;
      setIsApproving(false);
    }
  }, [activeRequest, timeline?.revision, projectId, onApplyExecution, onBeforeApprove, onExecutionStateChange, onRefreshTimeline]);

  useEffect(() => {
    if (!activeRequest || activeRequest.id !== automaticRequest.current || activeRequest.status !== "awaiting_approval") return;
    automaticRequest.current = null;
    const plan = activeRequest.editingPlan ?? activeRequest.approvalPlan?.editingPlan;
    if (plan?.planHash && !plan.warnings?.length && timeline && plan.targetTimelineRevision === (timeline.revision ?? 1)) {
      const reviewCheck = planRequiresExplicitReview(plan.operations, timeline);
      if (reviewCheck.required) {
        setErrorMessage(`Explicit review required${reviewCheck.reason ? `: ${reviewCheck.reason}` : "."} Review the operations and click Approve to apply.`);
        return;
      }
      void handleApprove(true);
    }
  }, [activeRequest, timeline, handleApprove]);

  const handleReject = async () => {
    if (!activeRequest || isApproving) return;

    try {
      const updated = await rejectAgentRequestApi(projectId, activeRequest.id, "Rejected by user.");
      setActiveRequest(updated);
    } catch (err: unknown) {
      const apiErr = err as AgentApiError;
      setErrorMessage(apiErr.message || "Failed to reject editing plan.");
    }
  };

  const handleCancelRequest = async () => {
    if (!activeRequest) return;
    automaticRequest.current = null;
    try {
      const updated = await cancelAgentRequestApi(projectId, activeRequest.id);
      setActiveRequest(updated);
      clearPolling();
    } catch (err: unknown) {
      const apiErr = err as AgentApiError;
      setErrorMessage(apiErr.message || "Failed to cancel request.");
    }
  };

  const handleManualCheckStatus = async () => {
    if (!activeRequest) return;
    setUncertainState(false);
    pollAttemptsRef.current = 0;
    await pollRequestStatus(activeRequest.id);
  };

  const currentPlan = activeRequest?.editingPlan ?? activeRequest?.approvalPlan?.editingPlan;

  return (
    <div className="agent-assistant-panel" data-testid="agent-assistant-panel">
      <div className="agent-panel-header">
        <div className="agent-title-group">
          <span className="agent-title"><i className="agent-sigil" aria-hidden="true">✦</i> Edit agent</span>
          {activeRequest && (
            <span className={`agent-badge agent-badge-${activeRequest.status}`}>
              {activeRequest.status.replace("_", " ")}
            </span>
          )}
        </div>
        {onClose && (
          <button
            onClick={onClose}
            className="btn btn-secondary"
            style={{ padding: "0.25rem 0.5rem", fontSize: "0.75rem" }}
            title="Close Assistant Panel"
          >
            ✕
          </button>
        )}
      </div>

      <div className="agent-thread" aria-live="polite">
      {historyOpen && <div className="command-history"><h3>Recent commands</h3>
        {historyError || (!history.length && "No recorded commands.")}
        {history.map(request => <details key={request.id}><summary>{request.prompt}</summary>
          <p>{request.status.replaceAll("_", " ")} · {new Date(request.createdAt).toLocaleString()}</p>
          {request.result?.summary || request.error || request.editingPlan?.summary}
        </details>)}</div>}
      {shortsSource !== undefined && (
        <ShortsReview
          key={shortsSource?.id || "master"}
          projectId={projectId}
          source={shortsSource || undefined}
          onSelectShort={(short) => {
            onSelectShort?.(short);
            setShortsSource(undefined);
          }}
          onShortsChanged={onShortsChanged}
          onClose={() => setShortsSource(undefined)}
        />
      )}
      {!activeRequest && shortsSource === undefined && <div className="agent-welcome"><div className="agent-emblem" aria-hidden="true">✦</div>
        <h3>Direct the edit.</h3>
        <p>{timeline ? "Give the agent a change to make on this timeline." : "Import footage to start giving editing commands."}</p>
        {timeline && <div className="prompt-options">{["Trim the first two seconds", "Split the first clip at five seconds", "Create three Shorts"].map(example =>
          <button type="button" key={example} onClick={() => setPrompt(example)}>{example}</button>)}</div>}
      </div>}
      {activeRequest && <p className="agent-command">{activeRequest.prompt}</p>}
      {!!activeRequest?.events?.length && <details className="agent-activity"><summary>Agent activity</summary>
        <ol>{activeRequest.events.map(event => <li key={event.id}>{event.message}</li>)}</ol></details>}
      {/* Error Callout */}
      {errorMessage && (
        <div className="agent-status-banner agent-status-failed" data-testid="agent-error-banner">
          <div>⚠️ {errorMessage}</div>
          <button
            className="btn btn-secondary"
            style={{ fontSize: "0.75rem", padding: "0.2rem 0.5rem" }}
            onClick={() => setErrorMessage(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Uncertain / Reconciliation State */}
      {uncertainState && (
        <div className="agent-status-banner agent-status-uncertain" data-testid="agent-uncertain-banner">
          <div>
            ⚠️ <strong>Execution outcome unconfirmed:</strong> The server may still be processing or reconciling this execution. Status could not be confirmed within deadline.
          </div>
          <button
            className="btn btn-secondary"
            style={{ fontSize: "0.75rem", padding: "0.25rem 0.6rem" }}
            onClick={handleManualCheckStatus}
          >
            Check Status
          </button>
        </div>
      )}

      {/* Status: Queued or Processing */}
      {activeRequest && (activeRequest.status === "queued" || activeRequest.status === "processing") && (
        <div className="agent-status-banner agent-status-executing">
          <div style={{ display: "flex", alignItems: "center", gap: "0.6rem" }}>
            <span className="spinner" style={{ width: "14px", height: "14px", borderWidth: "2px", display: "inline-block" }}></span>
            <span>
              {activeRequest.status === "queued" ? "Request queued for agent..." : "Agent inspecting media context and building editing plan..."}
            </span>
          </div>
          <button
            className="btn btn-secondary"
            style={{ fontSize: "0.75rem", padding: "0.25rem 0.5rem" }}
            onClick={handleCancelRequest}
          >
            Cancel
          </button>
        </div>
      )}

      {/* Status: Executing */}
      {activeRequest && activeRequest.status === "executing" && (
        <div className="agent-status-banner agent-status-executing" data-testid="agent-executing-banner">
          <div style={{ display: "flex", alignItems: "center", gap: "0.6rem" }}>
            <span className="spinner" style={{ width: "14px", height: "14px", borderWidth: "2px", display: "inline-block" }}></span>
            <span>
              Applying edits to the timeline…
            </span>
          </div>
        </div>
      )}

      {/* Status: Awaiting Approval (Plan Review Card) */}
      {activeRequest && activeRequest.status === "awaiting_approval" && currentPlan && (
        <PlanReviewCard
          plan={currentPlan}
          timeline={timeline}
          mediaAssets={mediaAssets}
          isApproving={isApproving}
          onApprove={() => { void handleApprove(false); }}
          onReject={handleReject}
          onRefreshTimeline={onRefreshTimeline}
        />
      )}

      {/* Status: Completed Confirmation */}
      {activeRequest?.status === "awaiting_approval" && !currentPlan && (
        <div className="agent-status-banner">The agent needs a more specific edit.
          <button className="btn btn-secondary" onClick={handleReject}>Discard request</button>
        </div>
      )}
      {activeRequest && activeRequest.status === "completed" && (
        <div className="agent-status-banner agent-status-completed" data-testid="agent-completed-banner">
          <div>
            <strong>{activeRequest.executionReceipt ? "Edits applied. " : "Agent finished. "}</strong>{activeRequest.result?.summary}
            {activeRequest.executionReceipt && (
              <span style={{ display: "block", fontSize: "0.75rem", color: "#226651", marginTop: "0.25rem" }}>
                Committed Revision: {activeRequest.executionReceipt.committedTimelineRevision} • Execution ID: {activeRequest.executionReceipt.executionId.slice(0, 8)}
              </span>
            )}
            {/\b(?:three|3)\s+(?:youtube\s+)?shorts\b/i.test(activeRequest.prompt) && shortsSource === undefined && (
              <button
                type="button"
                className="btn btn-secondary"
                style={{ fontSize: "0.75rem", padding: "0.25rem 0.5rem", marginTop: "0.4rem" }}
                onClick={() => {
                  const videos = mediaAssets.filter((a) => a.width > 0);
                  const src = videos.find((a) => a.id === selection.sourceId) ?? videos[0];
                  setShortsSource((src ?? null) as unknown as MediaAsset);
                }}
              >
                Review / generate 3 Shorts from edited master
              </button>
            )}
          </div>
          <button
            className="btn btn-secondary"
            style={{ fontSize: "0.75rem", padding: "0.25rem 0.5rem" }}
            onClick={() => setActiveRequest(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Status: Canceled / Rejected */}
      {activeRequest && activeRequest.status === "canceled" && (
        <div className="agent-status-banner" style={{ backgroundColor: "#eef3f6", color: "#435767" }}>
          <div>
            🚫 Plan was rejected or request was canceled. No timeline changes were made.
          </div>
          <button
            className="btn btn-secondary"
            style={{ fontSize: "0.75rem", padding: "0.25rem 0.5rem" }}
            onClick={() => setActiveRequest(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Status: Failed */}
      {activeRequest && activeRequest.status === "failed" && (
        <div className="agent-status-banner agent-status-failed">
          <div>
            <strong>Plan execution failed:</strong> {activeRequest.error || "An error occurred during execution."}
          </div>
          <button
            className="btn btn-secondary"
            style={{ fontSize: "0.75rem", padding: "0.25rem 0.5rem" }}
            onClick={() => setActiveRequest(null)}
          >
            Dismiss
          </button>
        </div>
      )}
      </div>
      <form onSubmit={handleCreateRequest} className="agent-composer">
        <div className="composer-title"><label htmlFor="agent-command">Command</label>
          <button type="button" aria-expanded={historyOpen} onClick={() => setHistoryOpen(value => !value)}>History</button></div>
        <textarea id="agent-command" rows={3} className="agent-prompt-input" placeholder="Describe your edit…"
          value={prompt} onChange={event => setPrompt(event.target.value)} disabled={!timeline || busy}
          onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter") event.currentTarget.form?.requestSubmit(); }} data-testid="agent-prompt-input" />
        <div className="composer-actions"><select aria-label="Command execution mode" value={autoApply ? "auto" : "review"}
          onChange={event => setAutoApply(event.target.value === "auto")} disabled={busy || !timeline}>
          <option value="review">Review first</option><option value="auto">Auto-apply</option></select>
          <button type="submit" className="btn-generate" disabled={!timeline || !prompt.trim() || busy} data-testid="agent-generate-btn">{isSubmitting ? "Sending…" : "Send"}</button></div>
        {autoApply && <small>The next command can apply edits automatically. Undo restores the previous cut.</small>}
      </form>
    </div>
  );
};
