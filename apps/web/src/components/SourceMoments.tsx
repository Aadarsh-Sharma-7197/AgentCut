import { useEffect, useRef, useState } from "react";
import type { SceneSearchMatch, SpeechSearchMatch } from "@agentcut/shared";
import { formatTimeCode } from "../utils/timelineCalculations";

type Moment = SceneSearchMatch | SpeechSearchMatch;
export type SourceRange = { start: number; end: number; name: string };

interface Props {
  base: string;
  speechReady: boolean;
  scenesReady: boolean;
  canAppend: boolean;
  onAppend: (range: SourceRange) => boolean;
}

function title(moment: Moment) {
  return moment.type === "speech" ? moment.matchedText : `Scene ${moment.sceneIndex + 1}`;
}

export function SourceMoments({ base, speechReady, scenesReady, canAppend, onAppend }: Props) {
  const [phrase, setPhrase] = useState("");
  const [query, setQuery] = useState<{ kind: "speech" | "scenes"; phrase: string; offset: number }>();
  const [results, setResults] = useState<Moment[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<Moment>();
  const [added, setAdded] = useState("");
  const player = useRef<HTMLVideoElement>(null);
  const pageSize = 6;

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
      const res = await fetch(`${base}/intelligence/search/${kind}?${params}`, { signal: controller.signal });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Could not load source moments.");
      if (!controller.signal.aborted) {
        setResults(body.data.matches);
        setTotal(body.data.totalMatches);
      }
    }
    load().catch(err => { if (!controller.signal.aborted) setError(err.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [base, query]);

  if (!speechReady && !scenesReady) return null;
  return <section className="source-moments" aria-label="Indexed moments">
    {speechReady && <form onSubmit={event => { event.preventDefault(); if (phrase.trim()) setQuery({ kind: "speech", phrase: phrase.trim(), offset: 0 }); }}>
      <label htmlFor="source-phrase">Find dialogue</label>
      <input id="source-phrase" placeholder="Word or phrase" value={phrase} onChange={event => setPhrase(event.target.value)} />
      <button disabled={!phrase.trim()}>Search transcript</button>
    </form>}
    {scenesReady && <button onClick={() => setQuery({ kind: "scenes", phrase: "", offset: 0 })}>Browse scenes</button>}
    {query && <p role="status">{loading ? "Finding moments…" : error || (total ? `${query.offset + 1}–${query.offset + results.length} of ${total}` : "No matching moments.")}</p>}
    {results.map(moment => <article key={moment.id}>
      {moment.type === "scene" && moment.frameUrl && <img loading="lazy" alt="" src={moment.frameUrl} />}
      <strong>{title(moment)}</strong><small>{formatTimeCode(moment.start)} – {formatTimeCode(moment.end)}</small>
      <div><button onClick={() => { setPreview(moment); if (player.current) player.current.currentTime = moment.start; }}>Preview</button>
        <button disabled={!canAppend} onClick={() => {
          if (onAppend({ start: moment.start, end: moment.end, name: title(moment) })) setAdded(moment.id);
        }}>Append</button></div>
      {added === moment.id && <small role="status">Sent to timeline</small>}
    </article>)}
    {query && total > pageSize && <nav aria-label="Source result pages">
      <button disabled={query.offset === 0} onClick={() => setQuery({ ...query, offset: query.offset - pageSize })}>Previous</button>
      <button disabled={query.offset + pageSize >= total} onClick={() => setQuery({ ...query, offset: query.offset + pageSize })}>Next</button>
    </nav>}
    {preview && <div className="moment-preview"><p>Source preview</p>
      <video key={preview.id} ref={player} controls playsInline preload="metadata" src={base + "/stream"}
        onLoadedMetadata={e => { e.currentTarget.currentTime = preview.start; }}
        onPlay={e => { const v = e.currentTarget; if (v.currentTime < preview.start || v.currentTime >= preview.end) v.currentTime = preview.start; }}
        onTimeUpdate={e => { const v = e.currentTarget; if (v.currentTime >= preview.end && !v.paused) { v.pause(); v.currentTime = preview.end; } }} />
      <button onClick={() => setPreview(undefined)}>Close preview</button>
    </div>}
  </section>;
}
