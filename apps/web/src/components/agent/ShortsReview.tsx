import { useEffect, useRef, useState } from "react";
import type { MediaAsset } from "@agentcut/shared";
import {
  exportProjectShortApi,
  fetchProjectShortsApi,
  generateShortsFromMasterApi,
  saveProjectShortApi,
  type ProjectShort
} from "../../api/shorts";
import { formatTimeCode } from "../../utils/timelineCalculations";

interface ShortsReviewProps {
  projectId: string;
  source?: MediaAsset;
  onClose: () => void;
  onSelectShort?: (short: ProjectShort) => void;
  onShortsChanged?: (shorts: ProjectShort[]) => void;
  autoGenerate?: boolean;
}

export function ShortsReview({
  projectId,
  source,
  onClose,
  onSelectShort,
  onShortsChanged,
  autoGenerate = true
}: ShortsReviewProps) {
  const [shorts, setShorts] = useState<ProjectShort[]>([]);
  const [jobs, setJobs] = useState<Record<string, string>>({});
  const [limitationReason, setLimitationReason] = useState<string | undefined>();
  const [message, setMessage] = useState("Preparing editable Shorts from edited master…");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const loadOrGenerate = async (forceGenerate: boolean) => {
    setBusy(true);
    setMessage(forceGenerate ? "Deriving portrait Shorts from edited master…" : "Loading saved Shorts…");
    try {
      const existing = forceGenerate ? null : await fetchProjectShortsApi(projectId);
      const result =
        existing && existing.shorts.length > 0
          ? existing
          : autoGenerate || forceGenerate
            ? await generateShortsFromMasterApi(projectId, 3)
            : { shorts: [], requested: 3, limitationReason: existing?.limitationReason };

      setShorts(result.shorts);
      setLimitationReason(result.limitationReason);
      onShortsChanged?.(result.shorts);

      const mappedJobs: Record<string, string> = {};
      for (const s of result.shorts) {
        if (s.lastRenderJobId) mappedJobs[s.id] = s.lastRenderJobId;
      }
      setJobs(mappedJobs);

      setMessage(
        result.shorts.length > 0
          ? `Derived ${result.shorts.length} editable 9:16 portrait Short(s) from the edited master.`
          : result.limitationReason || "No usable Shorts could be derived from the master timeline."
      );
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not derive Shorts from master.");
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void loadOrGenerate(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  async function updateCrop(shortItem: ProjectShort, cropXOffset: number) {
    const updatedTimeline = {
      ...shortItem.timeline,
      settings: {
        ...shortItem.timeline.settings,
        cropXOffset
      }
    };
    setShorts((prev) =>
      prev.map((s) => (s.id === shortItem.id ? { ...s, timeline: updatedTimeline } : s))
    );
    try {
      const saved = await saveProjectShortApi(projectId, shortItem.id, updatedTimeline);
      setShorts((prev) => prev.map((s) => (s.id === saved.id ? saved : s)));
      onShortsChanged?.(shorts.map((s) => (s.id === saved.id ? saved : s)));
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not save framing adjustment.");
    }
  }

  async function exportSingle(shortItem: ProjectShort) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const { short, job } = await exportProjectShortApi(projectId, shortItem.id);
      setJobs((prev) => ({ ...prev, [short.id]: job.id }));
      setShorts((prev) => prev.map((s) => (s.id === short.id ? short : s)));
      setMessage(`Export queued for Short ${shortItem.index} (${job.id.slice(-8)}). Open Export MP4 → Recent exports.`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Export failed.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function exportAll() {
    if (running.current || !shorts.length) return;
    running.current = true;
    setBusy(true);
    let submitted = 0;
    try {
      for (const s of shorts) {
        const { short, job } = await exportProjectShortApi(projectId, s.id);
        setJobs((prev) => ({ ...prev, [short.id]: job.id }));
        submitted++;
      }
      setMessage(`Queued ${submitted} Short export(s). Open Export MP4 → Recent exports for live progress & downloads.`);
    } catch (e) {
      setMessage(`${submitted} queued. ${e instanceof Error ? e.message : "Export failed."}`);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="shorts-review" aria-label="Master-derived YouTube Shorts">
      <h3>
        Editable 9:16 Shorts from edited master{source ? ` (${source.originalName})` : ""}
      </h3>
      {limitationReason && (
        <p role="note" className="shorts-limitation">
          {limitationReason}
        </p>
      )}
      {shorts.map((s) => {
        const crop = s.timeline.settings.cropXOffset ?? 0;
        const jobId = jobs[s.id];
        return (
          <div key={s.id} className="short-card" style={{ border: "1px solid rgba(255,255,255,0.12)", borderRadius: 6, padding: 8, marginBottom: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <strong>Short #{s.index}: {s.title}</strong>
              <small>
                Master {formatTimeCode(s.masterStart)} – {formatTimeCode(s.masterEnd)}
              </small>
            </div>
            <p style={{ fontSize: 12, opacity: 0.85, margin: "4px 0" }}>Why selected: {s.reason}</p>
            <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
              Reframe pan ({crop.toFixed(1)})
              <input
                type="range"
                min={-1}
                max={1}
                step={0.1}
                disabled={busy}
                value={crop}
                onChange={(e) => void updateCrop(s, Number(e.target.value))}
              />
            </label>
            <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
              {onSelectShort && (
                <button type="button" disabled={busy} onClick={() => onSelectShort(s)}>
                  Open &amp; edit Short #{s.index}
                </button>
              )}
              <button type="button" disabled={busy} onClick={() => void exportSingle(s)}>
                {jobId ? `Re-export #${s.index}` : `Export Short #${s.index}`}
              </button>
              {jobId && <small>Export ID: {jobId.slice(-8)}</small>}
            </div>
          </div>
        );
      })}
      <p role="status">{message}</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button type="button" disabled={busy} onClick={() => void loadOrGenerate(true)}>
          {busy ? "Working…" : "Regenerate from master"}
        </button>
        {shorts.length > 0 && (
          <button type="button" disabled={busy} onClick={() => void exportAll()}>
            Export all {shorts.length} Shorts
          </button>
        )}
        <button type="button" disabled={busy} onClick={onClose}>
          Close
        </button>
      </div>
    </section>
  );
}
