import { useEffect, useRef, useState } from "react";
import type { MediaAsset } from "@agentcut/shared";
import { getMediaStreamUrl } from "../../api/media";

interface Props {
  projectId:string;
  assets:MediaAsset[];
  disabled:boolean;
  onPrepare:()=>void;
  onUse:(file:File)=>Promise<void>;
}

export function CreateVisual({projectId, assets, disabled, onPrepare, onUse}:Props) {
  const sources=assets.filter(a=>a.width>0 && a.duration>0);
  const [id,setId]=useState("");
  const source=sources.find(a=>a.id===id) ?? sources[0];
  const [format,setFormat]=useState<"png"|"gif">("png");
  const [start,setStart]=useState("0");
  const [end,setEnd]=useState("1");
  const [result,setResult]=useState<{file:File;url:string}>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const player=useRef<HTMLVideoElement>(null);
  const pending=useRef<AbortController>();
  useEffect(()=>()=>pending.current?.abort(),[]);
  useEffect(()=>()=>{if(result)URL.revokeObjectURL(result.url);},[result]);
  const from=Number(start),to=Number(end);
  const valid=!!source && start!=="" && Number.isFinite(from) && from>=0 && from<source.duration &&
    (format==="png" || (end!=="" && Number.isFinite(to) && to<=source.duration && to-from>=0.1 && to-from<=8.001));
  function reset(){setResult(undefined);setError("");}
  async function create() {
    if (!source || !valid || busy) return;
    reset();onPrepare();setBusy(true);
    const controller=new AbortController();pending.current=controller;
    try {
      const res=await fetch(getMediaStreamUrl(projectId,source.id).replace(/\/stream$/,"/visual"),{
        method:"POST",headers:{"Content-Type":"application/json"},signal:controller.signal,body:JSON.stringify({format,start:from,end:to})});
      if (!res.ok) throw Error((await res.json()).error || "Could not create visual.");
      const blob=await res.blob();
      if(controller.signal.aborted)return;
      const file=new File([blob],source.originalName.replace(/\.[^.]+$/,"")+"-"+start+"s."+format,{type:blob.type});
      setResult({file,url:URL.createObjectURL(file)});
    } catch(err){if(!controller.signal.aborted)setError(err instanceof Error?err.message:"Could not create visual.");}
    finally {if(!controller.signal.aborted)setBusy(false);}
  }
  return <details><summary>Create from footage</summary>
    <fieldset disabled={busy || disabled}>
      <label>Source<select value={source?.id ?? ""} onChange={e=>{reset();setId(e.target.value);setStart("0");setEnd(String(Math.min(1,sources.find(a=>a.id===e.target.value)!.duration)));}}>
        {!source && <option value="">Import a video first</option>}
        {sources.map(a=><option key={a.id} value={a.id}>{a.originalName}</option>)}</select></label>
      {source && <video ref={player} controls playsInline preload="metadata" src={getMediaStreamUrl(projectId,source.id)} style={{width:"100%"}}/>}
      <label>Output<select value={format} onChange={e=>{reset();setFormat(e.target.value==="gif"?"gif":"png");}}>
        <option value="png">Still frame · PNG</option><option value="gif">Loop · GIF</option></select></label>
      <label>Source start (s)<input type="number" step="any" min="0" value={start} onChange={e=>{reset();setStart(e.target.value);}}/></label>
      <button disabled={!source} onClick={()=>{reset();setStart(String(player.current?.currentTime ?? 0));}}>Mark current frame</button>
      {format==="gif" && <><label>Source end (s)<input type="number" step="any" min="0" value={end} onChange={e=>{reset();setEnd(e.target.value);}}/></label>
        <button onClick={()=>{reset();setEnd(String(player.current?.currentTime ?? 0));}}>Mark end</button><small>Choose 0.1–8 seconds.</small></>}
      <button disabled={!valid} onClick={create}>{busy?"Creating…":"Create preview"}</button>
    </fieldset>
    {error && <p role="alert">{error}</p>}
    {result && <><img src={result.url} alt="Extracted visual preview" style={{width:"100%"}}/>
      <a href={result.url} download={result.file.name}>Download {format.toUpperCase()}</a>
      <button disabled={disabled || busy} onClick={()=>void onUse(result.file)}>Use as cutaway</button></>}
  </details>;
}
