import { useEffect, useState } from "react";
import type { UnifiedMediaIntelligenceManifest } from "@agentcut/shared";
import { SourceMoments, type SourceRange } from "./SourceMoments";
import { RepeatedTakes } from "./RepeatedTakes";

const jobs = [
  { key: "audio", name: "Extract audio", path: "audio/extract" },
  { key: "transcription", name: "Transcribe", path: "transcription" },
  { key: "silence", name: "Find pauses", path: "silence" },
  { key: "scenes", name: "Detect scenes", path: "scenes" }
] as const;

export function SourceAnalysis({ projectId, assetId, canAppend, onAppend, onRemoveTake }: {
  onRemoveTake:(start:number,end:number)=>void;
  projectId: string; assetId: string; canAppend: boolean; onAppend: (range: SourceRange) => boolean;
}) {
  const base = `/api/projects/${projectId}/media/${assetId}`;
  const [manifest, setManifest] = useState<UnifiedMediaIntelligenceManifest | null>(null);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const res = await fetch(base + "/intelligence", { signal: controller.signal });
        const body = await res.json();
        if (!res.ok || !body.data) throw new Error(body.error || "Could not read source analysis.");
        const result: UnifiedMediaIntelligenceManifest = body.data;
        setManifest(result);
        if (Object.values(result.modalities).some(item => ["queued", "processing"].includes(item.status))) {
          timer = setTimeout(refresh, 2000);
        }
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Analysis unavailable.");
      }
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [base, revision]);

  async function start(path: string) {
    setPending(path);
    setError("");
    try {
      const res = await fetch(base + "/" + path+"?background=1", { method: "POST" });
      if (!res.ok) throw new Error((await res.json()).error || "Could not start analysis.");
      setRevision(value => value + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start analysis.");
    } finally { setPending(""); }
  }

  const complete = jobs.filter(job=>manifest?.modalities[job.key].status === "completed").length;
  return <details className="source-analysis"><summary>Source analysis <small>{manifest ? complete + "/" + jobs.length : "Loading…"}</small></summary>
    {jobs.map(job => {
      const result = manifest?.modalities[job.key];
      const needsAudio = ["transcription", "silence"].includes(job.key) && manifest?.modalities.audio.status !== "completed";
      const status = result?.status;
      const label = pending === job.path ? "Starting…" : status === "completed" ? "Ready"
        : status === "no_stream" || status === "not_applicable" ? "No audio"
        : needsAudio ? "Needs audio" : status === "not_started" ? "Available" : status?.replaceAll("_"," ");
      return <div className="analysis-job" data-status={status} key={job.key}><button disabled={!manifest || !!pending || needsAudio || ["completed","processing","queued","no_stream","not_applicable"].includes(result?.status ?? "")}
        onClick={() => start(job.path)}>{job.name}</button>
        <small title={result?.error}>{label}</small></div>;
    })}
    {error && <p role="status">{error} <button onClick={() => { setError(""); setRevision(value => value + 1); }}>Refresh</button></p>}
    {manifest?.modalities.transcription.status==="completed" && <RepeatedTakes base={base} locked={!canAppend} onRemove={onRemoveTake}/>}
    <SourceMoments base={base} projectId={projectId} assetId={assetId} canAppend={canAppend} onAppend={onAppend}
      speechReady={manifest?.modalities.transcription.status === "completed"} scenesReady={manifest?.modalities.scenes.status === "completed"} />
  </details>;
}
