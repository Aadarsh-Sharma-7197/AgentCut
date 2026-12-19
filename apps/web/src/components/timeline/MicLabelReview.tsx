import { useEffect, useRef, useState } from "react";
import type { CaptionEdit, SpeakerDiarizationArtifact, SpeakerDiarizationSegment } from "@agentcut/shared";

interface Suggestion {
  segmentId: number;
  speaker: string;
  confidence?: number;
  state?: SpeakerDiarizationSegment["state"];
}

interface Props {
  projectId: string;
  assetId: string;
  edits: CaptionEdit[];
  locked: boolean;
  onSave: (edits: CaptionEdit[]) => void;
}

export function MicLabelReview({ projectId, assetId, edits, locked, onSave }: Props) {
  const pending = useRef<AbortController>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [diarized, setDiarized] = useState<SpeakerDiarizationArtifact | null>(null);
  const [labels, setLabels] = useState<Suggestion[]>([]);

  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/projects/${projectId}/media/${assetId}/speakers`, { signal: controller.signal })
      .then(async (r) => (r.ok ? ((await r.json()).data as SpeakerDiarizationArtifact) : null))
      .then((doc) => {
        if (doc && doc.status === "completed") {
          setDiarized(doc);
          setLabels(
            doc.segments.map((s) => ({
              segmentId: s.segmentId,
              speaker: s.speaker,
              confidence: s.confidence,
              state: s.state
            }))
          );
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [projectId, assetId]);

  const named = new Set(edits.filter((e) => e.assetId === assetId && e.speaker).map((e) => e.segmentId));
  const available = labels.filter((l) => l.speaker !== "Unknown" && !named.has(l.segmentId));

  async function analyzeStereo() {
    setMessage("");
    setLabels([]);
    setBusy(true);
    const controller = new AbortController();
    pending.current = controller;
    try {
      const response = await fetch(`/api/projects/${projectId}/media/${assetId}/mic-labels`, {
        method: "POST",
        signal: controller.signal
      });
      const body = await response.json();
      if (!response.ok) throw Error(body.error || "Could not analyze audio.");
      setLabels(body.data.labels);
      setMessage(
        !body.data.stereo
          ? "Stereo left/right analysis requires two separate mic channels. Try Diarize speakers for mono/mixed audio."
          : !body.data.labels.length
            ? "No dialogue cues had a clearly dominant microphone."
            : ""
      );
    } catch (e) {
      if (!controller.signal.aborted) {
        setMessage(e instanceof Error ? e.message : "Microphone analysis failed.");
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function runDiarization() {
    setMessage("");
    setBusy(true);
    const controller = new AbortController();
    pending.current = controller;
    try {
      const response = await fetch(`/api/projects/${projectId}/media/${assetId}/speakers`, {
        method: "POST",
        signal: controller.signal
      });
      const body = await response.json();
      if (!response.ok || !body.data) throw Error(body.error || "Speaker diarization failed.");
      const artifact = body.data as SpeakerDiarizationArtifact;
      setDiarized(artifact);
      setLabels(
        artifact.segments.map((s) => ({
          segmentId: s.segmentId,
          speaker: s.speaker,
          confidence: s.confidence,
          state: s.state
        }))
      );
      setMessage(`Detected ${artifact.speakerCount} speaker(s) (${artifact.mode === "stereo_channels" ? "stereo channels" : "acoustic diarization"}).`);
    } catch (e) {
      if (!controller.signal.aborted) {
        setMessage(e instanceof Error ? e.message : "Speaker diarization failed.");
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function correctSegmentSpeaker(segmentId: number, speaker: string) {
    try {
      const res = await fetch(`/api/projects/${projectId}/media/${assetId}/speakers`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ overrides: [{ segmentId, speaker }] })
      });
      if (res.ok) {
        const body = await res.json();
        const updated = body.data as SpeakerDiarizationArtifact;
        setDiarized(updated);
        setLabels(
          updated.segments.map((s) => ({
            segmentId: s.segmentId,
            speaker: s.speaker,
            confidence: s.confidence,
            state: s.state
          }))
        );
      }
    } catch {}
  }

  function apply() {
    const sourceItems = labels.filter((l) => l.speaker && l.speaker !== "Unknown");
    const additions = new Map(sourceItems.map((l) => [l.segmentId, l.speaker]));
    const next = edits.map((edit) => {
      const speaker = edit.assetId === assetId && additions.get(edit.segmentId);
      if (!speaker) return edit;
      additions.delete(edit.segmentId);
      return { ...edit, speaker };
    });
    for (const [segmentId, speaker] of additions) next.push({ assetId, segmentId, speaker });
    onSave(next);
    setMessage("Speaker labels applied to timeline captions. Edit individual cues below if needed.");
  }

  return (
    <details className="cue-correction">
      <summary>Identify &amp; correct speakers</summary>
      <p>Analyze mono/mixed audio by voice profile or stereo tracks by left/right mic channel.</p>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <button disabled={busy || locked} onClick={() => void runDiarization()}>
          {busy ? "Analyzing…" : "Diarize speakers"}
        </button>
        <button disabled={busy || locked} onClick={() => void analyzeStereo()}>
          Stereo L/R mics
        </button>
      </div>
      {diarized && diarized.segments.length > 0 && (
        <div className="diarization-list" style={{ marginTop: 8, display: "grid", gap: 6 }}>
          {diarized.segments.slice(0, 12).map((seg) => (
            <div key={seg.segmentId} style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <span>Cue #{seg.segmentId + 1}</span>
              <input
                type="text"
                aria-label={`Speaker for cue ${seg.segmentId + 1}`}
                disabled={locked}
                defaultValue={seg.speaker}
                onBlur={(e) => {
                  const val = e.target.value.trim();
                  if (val && val !== seg.speaker) {
                    void correctSegmentSpeaker(seg.segmentId, val);
                  }
                }}
              />
              <small>
                {seg.state} · {Math.round(seg.confidence * 100)}%
              </small>
            </div>
          ))}
        </div>
      )}
      {!!available.length && (
        <button disabled={locked} onClick={apply}>
          Apply {available.length} speaker {available.length === 1 ? "label" : "labels"}
        </button>
      )}
      {message && <p role="status">{message}</p>}
    </details>
  );
}
