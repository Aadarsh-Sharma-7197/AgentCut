import { useEffect, useState } from "react";
import type {
  CaptionStyle,
  SpeakerDiarizationArtifact,
  UnifiedMediaIntelligenceManifest
} from "@agentcut/shared";
import { SourceMoments, type SourceRange } from "./SourceMoments";
import { RepeatedTakes } from "./RepeatedTakes";
import { useProjectEvents } from "../hooks/useProjectEvents";

const jobs = [
  { key: "audio", name: "Extract audio", path: "audio/extract" },
  { key: "transcription", name: "Transcribe", path: "transcription" },
  { key: "silence", name: "Find pauses", path: "silence" },
  { key: "scenes", name: "Detect scenes", path: "scenes" }
] as const;

export function SourceAnalysis({
  projectId,
  assetId,
  canAppend,
  onAppend,
  onRemoveTake,
  onJump,
  onApplyStyle
}: {
  onRemoveTake: (start: number, end: number) => void;
  onJump?: (sourceTime: number) => void;
  onApplyStyle?: (captionStyle: Partial<CaptionStyle>) => void;
  projectId: string;
  assetId: string;
  canAppend: boolean;
  onAppend: (range: SourceRange) => boolean;
}) {
  const base = `/api/projects/${projectId}/media/${assetId}`;
  const [manifest, setManifest] = useState<UnifiedMediaIntelligenceManifest | null>(null);
  const [speakerDoc, setSpeakerDoc] = useState<SpeakerDiarizationArtifact | null>(null);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");

  const { connected: wsConnected } = useProjectEvents(projectId, (event) => {
    if (event.type === "analysis:update" && event.assetId === assetId) {
      setRevision((value) => value + 1);
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const [res, spRes] = await Promise.all([
          fetch(base + "/intelligence", { signal: controller.signal }),
          fetch(base + "/speakers", { signal: controller.signal }).catch(() => null)
        ]);
        const body = await res.json();
        if (!res.ok || !body.data) throw new Error(body.error || "Could not read source analysis.");
        const result: UnifiedMediaIntelligenceManifest = body.data;
        setManifest(result);

        let spStatus = "";
        if (spRes && spRes.ok) {
          const spBody = await spRes.json();
          if (spBody.data) {
            setSpeakerDoc(spBody.data);
            spStatus = spBody.data.status;
          }
        }

        const anyActive =
          Object.values(result.modalities).some((item) =>
            ["queued", "processing"].includes(item.status)
          ) || ["queued", "processing"].includes(spStatus);
        if (!wsConnected && anyActive) {
          timer = setTimeout(refresh, 3000);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "Analysis unavailable.");
        }
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [base, revision, wsConnected]);

  async function start(path: string) {
    setPending(path);
    setError("");
    try {
      const res = await fetch(base + "/" + path + "?background=1", { method: "POST" });
      if (!res.ok) throw new Error((await res.json()).error || "Could not start analysis.");
      setRevision((value) => value + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start analysis.");
    } finally {
      setPending("");
    }
  }

  const audioDone = manifest?.modalities.audio.status === "completed";
  const txDone = manifest?.modalities.transcription.status === "completed";
  const complete =
    jobs.filter((job) => manifest?.modalities[job.key].status === "completed").length +
    (speakerDoc?.status === "completed" ? 1 : 0);

  const speakerStatus = speakerDoc?.status ?? "not_started";
  const speakerNeedsPrereqs = !audioDone || !txDone;

  return (
    <details className="source-analysis">
      <summary>
        Source analysis{" "}
        <small>{manifest ? `${complete}/${jobs.length + 1}` : "Loading…"}</small>
      </summary>
      {jobs.map((job) => {
        const result = manifest?.modalities[job.key];
        const needsAudio = ["transcription", "silence"].includes(job.key) && !audioDone;
        const status = result?.status;
        const retryable = status === "failed" || status === "canceled";
        const label =
          pending === job.path
            ? "Starting…"
            : status === "completed"
              ? "Ready"
              : status === "no_stream" || status === "not_applicable"
                ? "No audio"
                : needsAudio
                  ? "Needs audio"
                  : status === "not_started"
                    ? "Available"
                    : status?.replaceAll("_", " ");
        return (
          <div className="analysis-job" data-status={status} key={job.key}>
            <button
              disabled={
                !manifest ||
                !!pending ||
                needsAudio ||
                ["completed", "processing", "queued", "no_stream", "not_applicable"].includes(
                  result?.status ?? ""
                )
              }
              onClick={() => start(job.path)}
            >
              {retryable ? `Retry ${job.name.toLowerCase()}` : job.name}
            </button>
            <small title={result?.error}>{label}</small>
          </div>
        );
      })}
      <div className="analysis-job" data-status={speakerStatus}>
        <button
          disabled={
            !manifest ||
            !!pending ||
            speakerNeedsPrereqs ||
            ["processing", "queued"].includes(speakerStatus)
          }
          onClick={() => start("speakers")}
        >
          {speakerStatus === "failed"
            ? "Retry speaker diarization"
            : speakerStatus === "completed"
              ? "Re-run speakers"
              : "Diarize speakers"}
        </button>
        <small title={speakerDoc?.error}>
          {pending === "speakers"
            ? "Starting…"
            : speakerStatus === "completed"
              ? `${speakerDoc?.speakerCount ?? 0} speaker(s) · ${speakerDoc?.mode === "stereo_channels" ? "stereo" : "acoustic"}`
              : speakerNeedsPrereqs
                ? "Needs transcript"
                : speakerStatus === "not_started"
                  ? "Available"
                  : speakerStatus}
        </small>
      </div>
      {error && (
        <p role="status">
          {error}{" "}
          <button
            onClick={() => {
              setError("");
              setRevision((value) => value + 1);
            }}
          >
            Refresh
          </button>
        </p>
      )}
      {txDone && (
        <RepeatedTakes base={base} locked={!canAppend} onRemove={onRemoveTake} />
      )}
      <SourceMoments
        base={base}
        projectId={projectId}
        assetId={assetId}
        canAppend={canAppend}
        onAppend={onAppend}
        onJump={onJump}
        onApplyStyle={onApplyStyle}
        speechReady={txDone}
        scenesReady={manifest?.modalities.scenes.status === "completed"}
      />
    </details>
  );
}
