import { useEffect, useRef, useState } from "react";
import type { SceneSearchMatch, SpeechSearchMatch, SceneDetectionArtifact } from "@agentcut/shared";
import { formatTimeCode } from "../utils/timelineCalculations";
import { createRenderJobApi } from "../api/render";

type Moment = SceneSearchMatch | SpeechSearchMatch | {type:"highlight"|"chapter";id:string;start:number;end:number;matchedText:string};
export type SourceRange = { start: number; end: number; name: string };

interface Props {
  projectId: string;
  assetId: string;
  base: string;
  speechReady: boolean;
  scenesReady: boolean;
  canAppend: boolean;
  onAppend: (range: SourceRange) => boolean;
}

function title(moment: Moment) {
  return moment.type === "scene" ? `Scene ${moment.sceneIndex + 1}` : moment.matchedText;
}

export function SourceMoments({ base, projectId, assetId, speechReady, scenesReady, canAppend, onAppend }: Props) {
  const [exporting,setExporting] = useState("");
  const [exportNotice,setExportNotice] = useState("");
  async function exportShort(moment:Moment) {
    setExporting(moment.id);setExportNotice("");
    try {
      const job = await createRenderJobApi(projectId,{sourceExcerpt:{assetId,start:moment.start,end:moment.end}});
      setExportNotice("Short "+job.id.slice(-8)+" queued. Open Export MP4 → Recent exports to download it.");
    } catch(err) {setExportNotice(err instanceof Error ? err.message : "Could not start export.");}
    finally {setExporting("");}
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
  const [pace,setPace]=useState("");
  const [readingPace,setReadingPace]=useState(false);
  async function readPacing() {
    setReadingPace(true);
    try {
      const res=await fetch(base+"/scenes");
      const body=await res.json();
      if(!res.ok)throw Error(body.error || "Could not read detected scenes.");
      const analysis:SceneDetectionArtifact=body.data;
      const shots=analysis.scenes.map(s=>s.duration).filter(d=>d>0).sort((a,b)=>a-b);
      if(!shots.length || !analysis.videoDuration)throw Error("No measured shots in this source.");
      const mid=Math.floor(shots.length/2);
      const median=shots.length%2?shots[mid]:(shots[mid-1]+shots[mid])/2;
      setPace(`Typical shot: ${median.toFixed(1)}s. Opening shot: ${analysis.scenes[0].duration.toFixed(1)}s. ${((shots.length-1)*60/analysis.videoDuration).toFixed(1)} detected cuts per minute.`);
    } catch(err){setPace(err instanceof Error?err.message:"Could not measure pacing.");}
    finally{setReadingPace(false);}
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
      const url = kind === "highlights" || kind==="chapters" ? `${base}/${kind}?${params}` : `${base}/intelligence/search/${kind}?${params}`;
      const res = await fetch(url, { signal: controller.signal });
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
    {scenesReady && <button disabled={readingPace} onClick={readPacing}>Measure reference pacing</button>}
    {pace && <p role="status">{pace}</p>}
    {speechReady && <button onClick={() => setQuery({kind:"highlights",phrase:"",offset:0})}>Find highlights for Shorts</button>}
    {speechReady && <button onClick={() => setQuery({kind:"chapters",phrase:"",offset:0})}>Discover chapters</button>}
    {query && <p role="status">{loading ? "Finding moments…" : error || (total ? `${query.offset + 1}–${query.offset + results.length} of ${total}` : "No matching moments.")}</p>}
    {results.map(moment => <article key={moment.id}>
      {moment.type === "scene" && moment.frameUrl && <img loading="lazy" alt="" src={moment.frameUrl} />}
      <strong>{title(moment)}</strong><small>{formatTimeCode(moment.start)} – {formatTimeCode(moment.end)}</small>
      <div><button onClick={() => { setPreview(moment); if (player.current) player.current.currentTime = moment.start; }}>Preview</button>
        <button disabled={!canAppend} onClick={() => {
          if (onAppend({ start: moment.start, end: moment.end, name: title(moment) })) setAdded(moment.id);
        }}>Append</button>
        {moment.type==="highlight" && <button disabled={!canAppend || !!exporting} onClick={()=>exportShort(moment)}>
          {exporting===moment.id?"Queuing…":"Export 9:16 Short"}</button>}</div>
      {added === moment.id && <small role="status">Sent to timeline</small>}
    </article>)}
    {exportNotice && <p role="status">{exportNotice}</p>}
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
