import { useEffect, useRef, useState } from "react";
import type {
  CaptionStyle,
  ReferenceStyleAnalysis,
  SceneDetectionArtifact,
  SceneSearchMatch,
  SpeechSearchMatch
} from "@agentcut/shared";
import { formatTimeCode } from "../utils/timelineCalculations";
import { createRenderJobApi } from "../api/render";

type Moment =
  | SceneSearchMatch
  | SpeechSearchMatch
  | {
      type: "highlight" | "hook" | "chapter";
      id: string;
      start: number;
      end: number;
      matchedText: string;
      reason?: string;
    };

export type SourceRange = { start: number; end: number; name: string };

interface Props {
  projectId: string;
  assetId: string;
  base: string;
  speechReady: boolean;
  scenesReady: boolean;
  canAppend: boolean;
  onAppend: (range: SourceRange) => boolean;
  onJump?: (sourceTime: number) => void;
  onApplyStyle?: (captionStyle: Partial<CaptionStyle>) => void;
}

function title(moment: Moment) {
  return moment.type === "scene" ? `Scene ${moment.sceneIndex + 1}` : moment.matchedText;
}

export function SourceMoments({
  base,
  projectId,
  assetId,
  speechReady,
  scenesReady,
  canAppend,
  onAppend,
  onJump,
  onApplyStyle
}: Props) {
  const [exporting, setExporting] = useState("");
  const [exportNotice, setExportNotice] = useState("");
  const [editedRanges, setEditedRanges] = useState<Record<string, { start: number; end: number }>>({});

  function currentBounds(moment: Moment): { start: number; end: number } {
    return editedRanges[moment.id] ?? { start: moment.start, end: moment.end };
  }

  async function exportShort(moment: Moment) {
    const bounds = currentBounds(moment);
    setExporting(moment.id);
    setExportNotice("");
    try {
      const job = await createRenderJobApi(projectId, {
        sourceExcerpt: { assetId, start: bounds.start, end: bounds.end }
      });
      setExportNotice("Short " + job.id.slice(-8) + " queued. Open Export MP4 → Recent exports to download it.");
    } catch (err) {
      setExportNotice(err instanceof Error ? err.message : "Could not start export.");
    } finally {
      setExporting("");
    }
  }

  const [phrase, setPhrase] = useState("");
  const [query, setQuery] = useState<{ kind: "speech" | "scenes" | "highlights" | "chapters"; phrase: string; offset: number }>();
  const [results, setResults] = useState<Moment[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Moment>();
  const [added, setAdded] = useState("");
  const player = useRef<HTMLVideoElement>(null);
  const pageSize = 6;

  const [styleReport, setStyleReport] = useState<ReferenceStyleAnalysis | null>(null);
  const [styleError, setStyleError] = useState("");
  const [readingStyle, setReadingStyle] = useState(false);
  const [styleAppliedNotice, setStyleAppliedNotice] = useState("");

  async function readReferenceStyle() {
    setReadingStyle(true);
    setStyleError("");
    setStyleAppliedNotice("");
    try {
      const res = await fetch(base + "/reference-style");
      const body = await res.json();
      if (!res.ok || !body.data) {
        // Fallback summary from raw scenes endpoint if legacy backend hasn't indexed style
        const sRes = await fetch(base + "/scenes");
        const sBody = await sRes.json();
        if (!sRes.ok) throw new Error(body.error || sBody.error || "Could not analyze reference style.");
        const analysis: SceneDetectionArtifact = sBody.data;
        const shots = analysis.scenes.map((s) => s.duration).filter((d) => d > 0).sort((a, b) => a - b);
        if (!shots.length || !analysis.videoDuration) throw new Error("No measured shots found.");
        const mid = Math.floor(shots.length / 2);
        const median = shots.length % 2 ? shots[mid] : (shots[mid - 1] + shots[mid]) / 2;
        setStyleError(`Typical shot: ${median.toFixed(1)}s. ${((shots.length - 1) * 60 / analysis.videoDuration).toFixed(1)} cuts/min.`);
        return;
      }
      setStyleReport(body.data);
    } catch (err) {
      setStyleError(err instanceof Error ? err.message : "Could not measure pacing & style.");
    } finally {
      setReadingStyle(false);
    }
  }

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const kind = query.kind;
    const params = new URLSearchParams({ limit: String(pageSize), offset: String(query.offset) });
    if (query.kind === "speech") params.set("q", query.phrase);
    setLoading(true);
    setError("");
    setResults([]);
    setTotal(0);
    setPreview(undefined);
    setAdded("");
    async function load() {
      const url =
        kind === "highlights" || kind === "chapters"
          ? `${base}/${kind}?${params}`
          : `${base}/intelligence/search/${kind}?${params}`;
      const res = await fetch(url, { signal: controller.signal });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Could not load source moments.");
      if (!controller.signal.aborted) {
        setResults(body.data.matches);
        setTotal(body.data.totalMatches);
      }
    }
    load()
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [base, query]);

  if (!speechReady && !scenesReady) return null;
  return (
    <section className="source-moments" aria-label="Indexed moments">
      {speechReady && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (phrase.trim()) setQuery({ kind: "speech", phrase: phrase.trim(), offset: 0 });
          }}
        >
          <label htmlFor="source-phrase">Find dialogue</label>
          <input
            id="source-phrase"
            placeholder="Word or phrase"
            value={phrase}
            onChange={(event) => setPhrase(event.target.value)}
          />
          <button disabled={!phrase.trim()}>Search transcript</button>
        </form>
      )}
      {scenesReady && (
        <button onClick={() => setQuery({ kind: "scenes", phrase: "", offset: 0 })}>
          Browse scenes
        </button>
      )}
      {scenesReady && (
        <button disabled={readingStyle} onClick={() => void readReferenceStyle()}>
          {readingStyle ? "Analyzing style…" : "Analyze reference style"}
        </button>
      )}
      {styleError && <p role="status">{styleError}</p>}
      {styleReport && (
        <div className="reference-style-card" role="region" aria-label="Reference style analysis">
          <strong>Style analysis · {styleReport.pacing} pacing</strong>
          <small>
            {styleReport.shotCount} shots · median {styleReport.medianShotDuration}s · {styleReport.cutDensityPerMinute} cuts/min
            {styleReport.speechWordsPerSecond !== undefined ? ` · ${styleReport.speechWordsPerSecond} words/s` : ""}
          </small>
          <small>
            Suggested captions: {styleReport.suggestedCaptionStyle.look} ({styleReport.suggestedCaptionStyle.font}, {styleReport.suggestedCaptionStyle.entrance}) · cutaways ~{styleReport.suggestedCutawayCadenceSeconds}s · {styleReport.suggestedTransition} transition
          </small>
          <small>{styleReport.provenance.mode}: style recommendations apply using your own project assets.</small>
          {onApplyStyle && (
            <button
              type="button"
              disabled={!canAppend}
              onClick={() => {
                onApplyStyle(styleReport.suggestedCaptionStyle);
                setStyleAppliedNotice("Suggested caption treatment applied to sequence.");
              }}
            >
              Apply suggested caption style
            </button>
          )}
          {styleAppliedNotice && <small role="status">{styleAppliedNotice}</small>}
        </div>
      )}
      {speechReady && (
        <button onClick={() => setQuery({ kind: "highlights", phrase: "", offset: 0 })}>
          Find hooks &amp; highlights
        </button>
      )}
      {speechReady && (
        <button onClick={() => setQuery({ kind: "chapters", phrase: "", offset: 0 })}>
          Discover chapters
        </button>
      )}
      {query && (
        <p role="status">
          {loading
            ? "Finding moments…"
            : error ||
              (total
                ? `${query.offset + 1}–${query.offset + results.length} of ${total}`
                : "No matching moments.")}
        </p>
      )}
      {results.map((moment) => {
        const bounds = currentBounds(moment);
        const reason = "reason" in moment ? moment.reason : undefined;
        return (
          <article key={moment.id}>
            {moment.type === "scene" && moment.frameUrl && (
              <img loading="lazy" alt="" src={moment.frameUrl} />
            )}
            <strong>{title(moment)}</strong>
            <small>
              {formatTimeCode(bounds.start)} – {formatTimeCode(bounds.end)}
            </small>
            {reason && <small className="moment-reason">{reason}</small>}
            {(moment.type === "highlight" || moment.type === "hook" || moment.type === "chapter") && (
              <div className="moment-adjust">
                <label>
                  In (s)
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={Math.max(0, bounds.end - 0.5)}
                    value={bounds.start}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val >= 0 && val < bounds.end) {
                        setEditedRanges((prev) => ({
                          ...prev,
                          [moment.id]: { start: val, end: bounds.end }
                        }));
                      }
                    }}
                  />
                </label>
                <label>
                  Out (s)
                  <input
                    type="number"
                    step="0.1"
                    min={bounds.start + 0.5}
                    value={bounds.end}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val > bounds.start) {
                        setEditedRanges((prev) => ({
                          ...prev,
                          [moment.id]: { start: bounds.start, end: val }
                        }));
                      }
                    }}
                  />
                </label>
              </div>
            )}
            <div>
              {onJump && (
                <button type="button" onClick={() => onJump(bounds.start)}>
                  Jump
                </button>
              )}
              <button
                onClick={() => {
                  setPreview({ ...moment, start: bounds.start, end: bounds.end });
                  if (player.current) player.current.currentTime = bounds.start;
                }}
              >
                Preview
              </button>
              <button
                disabled={!canAppend}
                onClick={() => {
                  if (onAppend({ start: bounds.start, end: bounds.end, name: title(moment) })) {
                    setAdded(moment.id);
                  }
                }}
              >
                Append
              </button>
              {(moment.type === "highlight" || moment.type === "hook") && (
                <button
                  disabled={!canAppend || !!exporting}
                  onClick={() => exportShort(moment)}
                >
                  {exporting === moment.id ? "Queuing…" : "Export 9:16 Short"}
                </button>
              )}
            </div>
            {added === moment.id && <small role="status">Sent to timeline</small>}
          </article>
        );
      })}
      {exportNotice && <p role="status">{exportNotice}</p>}
      {query && total > pageSize && (
        <nav aria-label="Source result pages">
          <button
            disabled={query.offset === 0}
            onClick={() => setQuery({ ...query, offset: query.offset - pageSize })}
          >
            Previous
          </button>
          <button
            disabled={query.offset + pageSize >= total}
            onClick={() => setQuery({ ...query, offset: query.offset + pageSize })}
          >
            Next
          </button>
        </nav>
      )}
      {preview && (
        <div className="moment-preview">
          <p>Source preview</p>
          <video
            key={preview.id + ":" + preview.start}
            ref={player}
            controls
            playsInline
            preload="metadata"
            src={base + "/stream"}
            onLoadedMetadata={(e) => {
              e.currentTarget.currentTime = preview.start;
            }}
            onPlay={(e) => {
              const v = e.currentTarget;
              if (v.currentTime < preview.start || v.currentTime >= preview.end) {
                v.currentTime = preview.start;
              }
            }}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              if (v.currentTime >= preview.end && !v.paused) {
                v.pause();
                v.currentTime = preview.end;
              }
            }}
          />
          <button onClick={() => setPreview(undefined)}>Close preview</button>
        </div>
      )}
    </section>
  );
}
