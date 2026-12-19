import React, { useState, useEffect } from "react";
import type { Timeline, RenderJob, RenderPlan } from "@agentcut/shared";
import {
  validateRenderPlanApi,
  createRenderJobApi,
  getRenderJobApi,
  listRenderJobsApi,
  cancelRenderJobApi,
  getRenderJobDownloadUrl
} from "../../api/render";
import { formatTimeCode } from "../../utils/timelineCalculations";
import { useProjectEvents } from "../../hooks/useProjectEvents";

import { exportProjectShortApi } from "../../api/shorts";

interface TimelineExportModalProps {
  projectId: string;
  isOpen: boolean;
  onClose: () => void;
  timeline: Timeline | null;
  shortId?: string;
  shortTitle?: string;
}

function isActive(job: RenderJob | null) {
  return !!job && ["queued", "validating", "rendering"].includes(job.status);
}

export const TimelineExportModal: React.FC<TimelineExportModalProps> = ({
  projectId,
  isOpen,
  onClose,
  timeline,
  shortId,
  shortTitle
}) => {
  const [isValidating, setIsValidating] = useState<boolean>(true);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [plan, setPlan] = useState<RenderPlan | null>(null);
  const [currentJob, setCurrentJob] = useState<RenderJob | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [captionFormat, setCaptionFormat] = useState<"srt" | "vtt">("srt");
  const [downloadingCaptions, setDownloadingCaptions] = useState(false);
  const [includeCaptions, setIncludeCaptions] = useState(false);
  const [dipToBlack, setDipToBlack] = useState(false);
  const [slowPushIn, setSlowPushIn] = useState(false);
  useEffect(() => {
    if (isOpen) {
      setDipToBlack(!!timeline?.settings.dipToBlack);
      setSlowPushIn(!!timeline?.settings.slowPushIn);
    }
  }, [isOpen,timeline?.settings.dipToBlack,timeline?.settings.slowPushIn]);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [recent, setRecent] = useState<RenderJob[]>([]);
  const [historyError, setHistoryError] = useState(false);
  const [historyAttempt, setHistoryAttempt] = useState(0);
  const [pollError, setPollError] = useState(false);
  const jobId = currentJob?.id;
  const rendering = isActive(currentJob);

  const { connected: wsConnected } = useProjectEvents(
    projectId,
    (event) => {
      if (event.type !== "render:update") return;
      if (jobId && event.jobId === jobId) {
        setCurrentJob((prev) =>
          prev && prev.id === jobId
            ? {
                ...prev,
                status: event.status,
                progress: event.progress,
                error: event.error ?? prev.error
              }
            : prev
        );
        if (!["queued", "validating", "rendering"].includes(event.status)) {
          void getRenderJobApi(projectId, jobId)
            .then((updated) => setCurrentJob(updated))
            .catch(() => {});
        }
      } else if (!jobId) {
        setHistoryAttempt((v) => v + 1);
      }
    },
    isOpen
  );

  useEffect(() => {
    if (!isOpen || jobId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const jobs = await listRenderJobsApi(projectId, 8);
        if (disposed) return;
        setRecent(jobs);
        setHistoryError(false);
        if (!wsConnected && jobs.some(isActive)) timer = setTimeout(refresh, 5000);
      } catch {
        if (!disposed) setHistoryError(true);
      }
    }
    void refresh();
    return () => { disposed = true; clearTimeout(timer); };
  }, [isOpen, projectId, jobId, historyAttempt, wsConnected]);

  useEffect(() => {
    if (!isOpen || !jobId || !wsConnected || !rendering) return;
    void getRenderJobApi(projectId, jobId)
      .then((updated) => setCurrentJob(updated))
      .catch(() => {});
  }, [isOpen, projectId, jobId, wsConnected, rendering]);

  useEffect(() => {
    if (!isOpen || jobId) return;
    let disposed = false;
    setIsValidating(true);
    setPlan(null);
    setValidationErrors([]);
    setErrorMessage(null);
    validateRenderPlanApi(projectId, timeline || undefined)
      .then(result => {
        if (disposed) return;
        setPlan(result.plan);
        setValidationErrors(result.validation.errors || []);
      })
      .catch(error => { if (!disposed) setErrorMessage(error.message || "Failed to validate render plan."); })
      .finally(() => { if (!disposed) setIsValidating(false); });
    return () => { disposed = true; };
  }, [isOpen, projectId, timeline, jobId]);

  useEffect(() => {
    setPollError(false);
    if (!isOpen || !jobId || !rendering) return;
    const id = jobId;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const updated = await getRenderJobApi(projectId, id);
        if (disposed) return;
        setCurrentJob(previous => previous?.id === id && isActive(previous) ? updated : previous);
        setPollError(false);
        if (!isActive(updated)) return;
      } catch {
        if (disposed) return;
        setPollError(true);
      }
      if (!wsConnected) {
        timer = setTimeout(refresh, 2500);
      }
    }
    void refresh();
    return () => { disposed = true; clearTimeout(timer); };
  }, [isOpen, projectId, jobId, rendering, wsConnected]);

  const downloadCaptions = async () => {
    if (!timeline || downloadingCaptions) return;
    setDownloadingCaptions(true);
    setErrorMessage(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/render/captions.${captionFormat}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timeline })
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not download captions.");
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `agentcut-${projectId}-captions.${captionFormat}`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setErrorMessage((err as Error).message);
    } finally {
      setDownloadingCaptions(false);
    }
  };
  const handleStartRender = async () => {
    if (isSubmitting || (!shortId && (isValidating || validationErrors.length > 0))) return;
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      if (shortId) {
        const { job } = await exportProjectShortApi(projectId, shortId);
        setCurrentJob(job);
      } else {
        const job = await createRenderJobApi(projectId, { outputConfig: { includeCaptions, dipToBlack, slowPushIn } });
        setCurrentJob(job);
      }
    } catch (err) {
      setErrorMessage((err as Error).message || "Failed to enqueue render job.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancelRender = async () => {
    if (!currentJob) return;

    try {
      const canceledJob = await cancelRenderJobApi(projectId, currentJob.id);
      setCurrentJob(canceledJob);
    } catch (err) {
      setErrorMessage((err as Error).message || "Failed to cancel render job.");
    }
  };

  const handleReset = () => {
    setCurrentJob(null);
    setErrorMessage(null);
  };

  if (!isOpen) {
    return null;
  }

  const isRendering =
    currentJob?.status === "queued" ||
    currentJob?.status === "validating" ||
    currentJob?.status === "rendering";

  return (
    <div className="export-modal-backdrop" onClick={isSubmitting ? undefined : onClose}>
      <div
        className="export-modal-dialog"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
      >
        <div className="export-modal-header">
          <div className="export-modal-title-group">
            <span className="export-modal-icon">🎬</span>
            <h3 id="export-modal-title" className="export-modal-title">
              {shortId ? `Export ${shortTitle || "Short"} (9:16 MP4)` : "Export Timeline to MP4"}
            </h3>
          </div>
          <button
            type="button"
            className="export-modal-close-btn"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="export-modal-body">
          {/* Global Error Banner */}
          {errorMessage && (
            <div className="export-alert export-alert-danger">
              <span className="alert-icon">⚠️</span>
              <div className="alert-content">
                <strong>Error:</strong> {errorMessage}
              </div>
            </div>
          )}

          {/* Validation Errors Banner */}
          {validationErrors.length > 0 && !currentJob && (
            <div className="export-alert export-alert-danger">
              <span className="alert-icon">🚫</span>
              <div className="alert-content">
                <strong>Cannot export timeline:</strong>
                <ul className="export-error-list">
                  {validationErrors.map((err, idx) => (
                    <li key={idx}>{err}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {/* Active Rendering Progress Section */}
          {currentJob && (
            <div className="export-job-card">
              <div className="export-job-header">
                <span className={`job-status-badge job-status-${currentJob.status}`}>
                  {currentJob.status === "queued" && "⏳ Queued in Render Engine"}
                  {currentJob.status === "validating" && "🔍 Validating Media Streams"}
                  {currentJob.status === "rendering" && "⚡ Rendering Video (FFmpeg)"}
                  {currentJob.status === "completed" && "✓ Render Complete"}
                  {currentJob.status === "failed" && "✗ Render Failed"}
                  {currentJob.status === "canceled" && "🚫 Render Canceled"}
                </span>
                <span className="job-id-label">Job: {currentJob.id.slice(-8)}</span>
              </div>

              {/* Progress Bar for In-flight Renders */}
              {isRendering && (
                <div className="export-progress-container">
                  <div className="export-progress-info">
                    <span>
                      {currentJob.status === "queued" && "Waiting in job queue..."}
                      {currentJob.status === "validating" && "Checking media assets and codecs..."}
                      {currentJob.status === "rendering" && `Encoding H.264 video: ${currentJob.progress}%`}
                    </span>
                    <span className="progress-percentage">{currentJob.progress}%</span>
                  </div>
                  <div className="progress-bar-track">
                    <div
                      className="progress-bar-fill"
                      style={{ width: `${Math.max(currentJob.progress, 3)}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Success Result & Download Link */}
              {currentJob.status === "completed" && (
                <div className="export-success-container">
                  <div className="export-success-message">
                    <span>🎉</span>
                    <div>
                      <strong>MP4 file rendered successfully!</strong>
                      <div className="export-meta-text">
                        Duration: {currentJob.outputMetadata?.duration?.toFixed(2) || plan?.duration.toFixed(2)}s
                        {currentJob.outputMetadata?.fileSizeBytes && (
                          <> • Size: {(currentJob.outputMetadata.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB</>
                        )}
                      </div>
                    </div>
                  </div>

                  <a
                    href={getRenderJobDownloadUrl(projectId, currentJob.id)}
                    download={currentJob.outputMetadata?.outputFileName || `render_${currentJob.id}.mp4`}
                    className="export-download-btn"
                  >
                    ⬇ Download MP4 Video
                  </a>
                </div>
              )}

              {/* Failure Error Display */}
              {currentJob.status === "failed" && (
                <div className="export-failure-container">
                  <div className="export-failure-msg">
                    <strong>Rendering Error:</strong> {currentJob.error || "Unknown rendering failure."}
                  </div>
                  <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={isSubmitting}
                      onClick={() => {
                        setCurrentJob(null);
                        void handleStartRender();
                      }}
                    >
                      ⚡ Retry Export
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={handleReset}>
                      🔄 Export Settings
                    </button>
                  </div>
                </div>
              )}

              {/* Canceled Display */}
              {currentJob.status === "canceled" && (
                <div className="export-canceled-container">
                  <span>Render job was canceled by user.</span>
                  <button type="button" className="btn btn-secondary btn-sm" onClick={handleReset}>
                    🔄 Start New Render
                  </button>
                </div>
              )}
            </div>
          )}

          {pollError && <p role="status">Reconnecting to export progress…</p>}
          {!currentJob && (recent.length > 0 || historyError) && (
            <section className="recent-exports" aria-label="Recent exports">
              <h4>Recent exports</h4>
              {historyError && <p role="status">Couldn’t refresh export history. <button onClick={() => setHistoryAttempt(n => n + 1)}>Retry</button></p>}
              {recent.map(job => (
                <button type="button" key={job.id} disabled={isSubmitting} onClick={() => { setCurrentJob(job); setErrorMessage(null); }}>
                  <span>{new Date(job.createdAt).toLocaleString()}</span>
                  <span>{job.status}{isActive(job) ? ` · ${job.progress}%` : ""}</span>
                </button>
              ))}
            </section>
          )}

          {/* Settings & Specifications Summary */}
          {!currentJob && plan && (
            <div className="export-specs-grid">
              <div className="spec-item">
                <span className="spec-label">Output Format</span>
                <span className="spec-val">MP4 (H.264 / AAC)</span>
              </div>
              <div className="spec-item">
                <span className="spec-label">Resolution</span>
                <span className="spec-val">
                  {plan.settings.width} × {plan.settings.height}
                </span>
              </div>
              <div className="spec-item">
                <span className="spec-label">Frame Rate</span>
                <span className="spec-val">{plan.settings.frameRate} fps</span>
              </div>
              <div className="spec-item">
                <span className="spec-label">Total Duration</span>
                <span className="spec-val">
                  {formatTimeCode(plan.duration)} ({plan.duration.toFixed(2)}s)
                </span>
              </div>
              <div className="spec-item">
                <span className="spec-label">Color Format</span>
                <span className="spec-val">{plan.output.pixelFormat}</span>
              </div>
              <div className="spec-item">
                <span className="spec-label">Video Clips</span>
                <span className="spec-val">{plan.videoClips.length} clip(s)</span>
              </div>
            </div>
          )}

          {/* Validating Spinner */}
          {!currentJob && <fieldset className="export-finishing"><legend>Finishing</legend>
            {timeline?.settings.floatingCaptions && <p>Floating captions will be burned into the picture from transcribed dialogue.</p>}
            <label><input type="checkbox" checked={includeCaptions} onChange={e => setIncludeCaptions(e.target.checked)} /> Include selectable captions from transcribed dialogue</label>
            <label>Subtitle file format
              <select value={captionFormat} disabled={downloadingCaptions} onChange={e => setCaptionFormat(e.target.value === "vtt" ? "vtt" : "srt")}>
                <option value="srt">SubRip (.srt)</option>
                <option value="vtt">WebVTT (.vtt)</option>
              </select>
            </label>
            <button type="button" className="btn btn-secondary btn-sm" disabled={!timeline || downloadingCaptions || isValidating || validationErrors.length > 0} onClick={downloadCaptions}>
              {downloadingCaptions ? "Preparing captions…" : `Download captions (.${captionFormat})`}
            </button>
            <label><input type="checkbox" checked={dipToBlack} onChange={e => setDipToBlack(e.target.checked)} /> Dip to black between video clips</label>
            <label><input type="checkbox" checked={slowPushIn} onChange={e => setSlowPushIn(e.target.checked)} /> Slow push-in on each shot</label>
          </fieldset>}
          {!currentJob && isValidating && (
            <div className="export-loading-state">
              <span className="spinner" style={{ width: "24px", height: "24px", borderWidth: "3px" }} />
              <span>Validating timeline and media streams...</span>
            </div>
          )}
        </div>

        <div className="export-modal-footer">
          {isRendering ? (
            <>
            <button type="button" className="btn btn-secondary" onClick={onClose}>Keep editing</button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={handleCancelRender}
            >
              ✕ Cancel Render
            </button>
            </>
          ) : currentJob ? (
            <>
            <button type="button" className="btn btn-secondary" onClick={handleReset}>Export settings</button>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Done
            </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={onClose}
                disabled={isSubmitting}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary export-submit-btn"
                onClick={handleStartRender}
                disabled={
                  isSubmitting ||
                  isValidating ||
                  validationErrors.length > 0 ||
                  !plan ||
                  plan.duration <= 0
                }
              >
                {isSubmitting ? "Starting Render..." : "🚀 Render MP4"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

