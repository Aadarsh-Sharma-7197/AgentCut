import { useEffect, useRef, useState } from "react";
import type { MediaAsset } from "@agentcut/shared";
import { createRenderJobApi } from "../../api/render";
import { formatTimeCode } from "../../utils/timelineCalculations";

interface Candidate {id:string;start:number;end:number;matchedText:string}
export function ShortsReview({projectId,source,onClose}:{projectId:string;source:MediaAsset;onClose:()=>void}) {
  const [items,setItems]=useState<Candidate[]>([]);
  const [chosen,setChosen]=useState<string[]>([]);
  const [jobs,setJobs]=useState<Record<string,string>>({});
  const [message,setMessage]=useState("Finding highlights…");
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();
    async function load() {
      const res=await fetch(`/api/projects/${projectId}/media/${source.id}/highlights`,{signal:controller.signal});
      const body=await res.json();
      if(!res.ok)throw Error(body.error || "Could not read highlights.");
      if(controller.signal.aborted)return;
      const candidates:Candidate[]=body.data.matches;
      setItems(candidates);setChosen(candidates.map(c=>c.id));
      setMessage(candidates.length?"Review the source ranges for portrait export.":"No suitable spoken excerpts found.");
    }
    void load().catch(e=>{if(!controller.signal.aborted)setMessage(e.message);});
    return ()=>controller.abort();
  },[projectId,source.id]);
  const selected=items.filter(c=>chosen.includes(c.id) && !jobs[c.id]);
  async function queue() {
    if(running.current || !selected.length)return;
    running.current=true;setBusy(true);
    let submitted=0;
    try {
      for(const c of selected){
        const job=await createRenderJobApi(projectId,{sourceExcerpt:{assetId:source.id,start:c.start,end:c.end}});
        setJobs(previous=>({...previous,[c.id]:job.id}));submitted++;
      }
      setMessage("Open Export MP4 → Recent exports for progress and downloads.");
    }catch(e){setMessage(`${submitted} queued this time. ${e instanceof Error?e.message:"Export failed."} Check Recent exports before retrying.`);}
    finally{running.current=false;setBusy(false);}
  }
  return <section className="shorts-review"><h3>Shorts from {source.originalName}</h3>
    {items.map(c=><label key={c.id}><input type="checkbox" checked={chosen.includes(c.id)} disabled={busy || !!jobs[c.id]}
      onChange={e=>setChosen(previous=>e.target.checked?[...previous,c.id]:previous.filter(id=>id!==c.id))}/>
      <span>{c.matchedText}<small>{formatTimeCode(c.start)} – {formatTimeCode(c.end)}{jobs[c.id]?" · Queued":""}</small></span></label>)}
    <p role="status">{message}</p>
    {!!selected.length && <button disabled={busy} onClick={queue}>{busy?"Queuing…":`Export ${selected.length} selected`}</button>}
    <button disabled={busy} onClick={onClose}>Close review</button>
  </section>;
}
