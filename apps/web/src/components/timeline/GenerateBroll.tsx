import { StockShots } from "./StockShots";
import { useEffect, useRef, useState } from "react";
import type { MediaAsset, Timeline } from "@agentcut/shared";
import { getMediaStreamUrl } from "../../api/media";
import { formatTimeCode } from "../../utils/timelineCalculations";
import { FlowCutaway } from "./FlowCutaway";

interface Take {
  state: "submitting" | "queued" | "generating" | "ready" | "failed";
  mediaType?: "video" | "image";
  estimatedCostUsd?: number;
  start: number;
  duration: number;
  revision: number;
  prompt: string;
  message?: string;
  asset?: MediaAsset;
}

export interface CutawayProps {
  projectId: string;
  start: number;
  revision: number;
  available: number;
  aspect: string;
  locked: boolean;
  onAsset: (asset: MediaAsset) => void;
  onPlace: (asset: MediaAsset, start: number, duration: number, preview: boolean, replace?:string) => string;
}

export function GenerateBroll(props: CutawayProps & { assets: MediaAsset[]; timeline:Timeline }) {
  const [mode,setMode]=useState("local");
  return (
    <>
      <div className="cutaway-modes" role="group" aria-label="B-roll source">
        <button aria-pressed={mode==="local"} onClick={() => setMode("local")}>
          Import
        </button>
        <button aria-pressed={mode==="stock"} onClick={()=>setMode("stock")}>Stock</button>
        <button aria-pressed={mode==="hosted"} onClick={() => setMode("hosted")}>
          Hosted · paid
        </button>
      </div>
      {mode==="stock" ? <StockShots {...props}/> : mode==="hosted" ? <HostedCutaway {...props} /> : <FlowCutaway {...props} />}
    </>
  );
}

function HostedCutaway({
  projectId,
  start,
  revision,
  available,
  aspect,
  locked,
  onAsset,
  onPlace
}: CutawayProps) {
  const [mediaType, setMediaType] = useState<"video" | "image">("video");
  const [prompt, setPrompt] = useState("");
  const [duration, setDuration] = useState(5);
  const [approvedPaid, setApprovedPaid] = useState(false);
  const [job, setJob] = useState<Take | null>(null);
  const [enabled, setEnabled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [reload, setReload] = useState(0);
  const request = useRef<string>();
  const endpoint = "/api/projects/" + projectId + "/generate-broll";

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const response = await fetch(endpoint, { signal: controller.signal });
        if (!response.ok) throw new Error();
        const status = await response.json();
        if (controller.signal.aborted) return;
        setEnabled(status.enabled);
        setJob(status.job);
        if (status.job?.asset) onAsset(status.job.asset);
        if (status.job && !["ready", "failed"].includes(status.job.state)) {
          timer = setTimeout(load, 4000);
        }
      } catch {
        if (!controller.signal.aborted) {
          setMessage("Could not refresh the generation status. Reconnecting…");
          timer = setTimeout(load, 5000);
        }
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [endpoint, reload, onAsset]);

  async function generate(isRetry = false) {
    if (busy || !enabled || !approvedPaid) return;
    setBusy(true);
    setMessage("");
    if (isRetry || !request.current) {
      request.current = crypto.randomUUID();
    }
    const usePrompt = isRetry && job?.prompt ? job.prompt : prompt;
    const useDur = mediaType === "image" ? 8 : duration;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: request.current,
          prompt: usePrompt,
          mediaType,
          approved: approvedPaid,
          start,
          duration: mediaType === "image" ? 8 : duration,
          revision,
          aspect
        })
      });
      if (!response.ok) {
        throw new Error((await response.json()).error || "Could not start this generation.");
      }
      request.current = undefined;
      setJob({
        state: "submitting",
        mediaType,
        estimatedCostUsd: estCost,
        prompt: usePrompt,
        duration: useDur,
        start,
        revision
      });
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not submit the request.");
    } finally {
      setBusy(false);
      setReload((n) => n + 1);
    }
  }

  const active = job && !["ready", "failed"].includes(job.state);
  const moved = !!job && job.revision !== revision;
  const target = job && !moved ? job.start : start;
  const estCost = mediaType === "image" ? 0.03 : Number((duration * 0.08).toFixed(2));

  return (
    <section className="broll-generator">
      <h3>Generate original cutaway</h3>
      <label>
        Asset type
        <select
          value={mediaType}
          onChange={(e) => setMediaType(e.target.value === "image" ? "image" : "video")}
        >
          <option value="video">Original video shot</option>
          <option value="image">Original still image (imported as 8s clip)</option>
        </select>
      </label>
      <label>
        Description
        <textarea
          rows={3}
          maxLength={2000}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Close-up of coffee pouring into a ceramic cup"
        />
      </label>
      {mediaType === "video" && (
        <label>
          Take length
          <select value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
            {[3, 5, 8].map((n) => (
              <option key={n} value={n}>
                {n} seconds
              </option>
            ))}
          </select>
        </label>
      )}
      <p>
        At {formatTimeCode(start)} · {aspect} · est. ${estCost.toFixed(2)} USD
      </p>
      {enabled === false && (
        <p role="status">
          Hosted generation is disabled (FAL_KEY not configured on server). Switch to Import to use existing project media.
        </p>
      )}
      {available <= 0 && <p>Place the playhead on a video shot to target an insertion point.</p>}
      <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <input
          style={{ width: "auto" }}
          type="checkbox"
          checked={approvedPaid}
          disabled={enabled === false || !!active}
          onChange={(e) => setApprovedPaid(e.target.checked)}
        />
        Approve paid generation (${estCost.toFixed(2)} est.)
      </label>
      <button
        disabled={!enabled || !approvedPaid || busy || !!active || locked || !prompt.trim() || available <= 0}
        onClick={() => void generate(false)}
      >
        Generate {mediaType} · ${estCost.toFixed(2)}
      </button>
      {job?.state === "failed" && enabled && approvedPaid && (
        <button disabled={busy || locked} onClick={() => void generate(true)}>
          Retry failed generation
        </button>
      )}
      <small>Paid generation through fal. The original dialogue stays on the timeline.</small>
      {active && (
        <p role="status">
          {job.state === "generating" ? "Generating asset…" : `Status: ${job.state}…`} You can keep editing.
        </p>
      )}
      {job?.message && <p role="status">{job.message}</p>}
      {job?.state === "ready" && job?.asset && (
        <div className="generated-take">
          <video
            key={job.asset.id}
            controls
            muted
            playsInline
            preload="metadata"
            src={getMediaStreamUrl(projectId, job.asset.id)}
          />
          <p>{job.prompt}</p>
          {moved && <small>The timeline changed. Placement now follows the playhead.</small>}
          <button
            disabled={locked}
            onClick={() => setMessage(onPlace(job.asset!, target, Math.min(job.asset!.duration, job.duration), true))}
          >
            Preview in sequence
          </button>
          <button
            disabled={locked}
            onClick={() => setMessage(onPlace(job.asset!, target, Math.min(job.asset!.duration, job.duration), false))}
          >
            Insert at {formatTimeCode(target)}
          </button>
        </div>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
