import { useEffect, useRef, useState } from "react";
import type { MediaAsset } from "@agentcut/shared";
import { getMediaStreamUrl } from "../../api/media";
import { formatTimeCode } from "../../utils/timelineCalculations";
import { FlowCutaway } from "./FlowCutaway";

interface Take {
  state:"submitting"|"queued"|"generating"|"ready"|"failed";
  start:number; duration:number; revision:number; prompt:string; message?:string; asset?:MediaAsset;
}
export interface CutawayProps {
  projectId:string; start:number; revision:number; available:number; aspect:string; locked:boolean;
  onAsset:(asset:MediaAsset)=>void;
  onPlace:(asset:MediaAsset,start:number,duration:number,preview:boolean)=>string;
}

export function GenerateBroll(props:CutawayProps & {assets:MediaAsset[]}){
  const [hosted,setHosted]=useState(false);
  return <>
    <div className="cutaway-modes" role="group" aria-label="B-roll source">
      <button aria-pressed={!hosted} onClick={()=>setHosted(false)}>Flow &amp; import</button>
      <button aria-pressed={hosted} onClick={()=>setHosted(true)}>Hosted · paid</button>
    </div>
    {hosted ? <HostedCutaway {...props}/> : <FlowCutaway {...props}/>}
  </>;
}

function HostedCutaway({projectId,start,revision,available,aspect,locked,onAsset,onPlace}:CutawayProps){
  const [prompt,setPrompt]=useState("");
  const [duration,setDuration]=useState(5);
  const [job,setJob]=useState<Take|null>(null);
  const [enabled,setEnabled]=useState<boolean>();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [reload,setReload]=useState(0);
  const request=useRef<string>();
  const endpoint="/api/projects/"+projectId+"/generate-broll";
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function load(){
      try{
        const response=await fetch(endpoint,{signal:controller.signal});
        if(!response.ok)throw new Error();
        const status=await response.json();
        if(controller.signal.aborted)return;
        setEnabled(status.enabled);setJob(status.job);
        if(status.job?.asset)onAsset(status.job.asset);
        if(status.job && !["ready","failed"].includes(status.job.state))timer=setTimeout(load,4000);
      }catch{
        if(!controller.signal.aborted){setMessage("Could not refresh the take. Reconnecting…");timer=setTimeout(load,5000);}
      }
    }
    void load();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[endpoint,reload,onAsset]);
  async function generate(){
    if(busy || !enabled)return;
    setBusy(true);setMessage("");
    request.current ??= crypto.randomUUID();
    try{
      const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({requestId:request.current,prompt,start,duration,revision,aspect})});
      if(!response.ok)throw new Error((await response.json()).error || "Could not start this take.");
      request.current=undefined;
      setJob({state:"submitting",prompt,duration,start,revision});
    }catch(e){setMessage(e instanceof Error?e.message:"Could not submit the request.");}
    finally{setBusy(false);setReload(n=>n+1);}
  }
  const active=job && !["ready","failed"].includes(job.state);
  const moved=!!job && job.revision!==revision;
  const target=job && !moved ? job.start : start;
  return <section className="broll-generator">
    <h3>Generate a cutaway</h3>
    <label>Shot description<textarea rows={3} maxLength={2000} value={prompt} onChange={e=>setPrompt(e.target.value)} placeholder="Close-up of coffee pouring into a ceramic cup"/></label>
    <label>Take length<select value={duration} onChange={e=>setDuration(Number(e.target.value))}>
      {[3,5,8].map(n=><option key={n} value={n}>{n} seconds</option>)}
    </select></label>
    <p>At {formatTimeCode(start)} · {aspect} · 768p</p>
    {enabled===false && <p role="status">Set FAL_KEY on the server to enable generation.</p>}
    {available<=0 && <p>Place the playhead on a video shot.</p>}
    <button disabled={!enabled || busy || !!active || locked || !prompt.trim() || available<=0} onClick={generate}>
      Generate take · est. ${(duration*.08).toFixed(2)}</button>
    <small>Paid generation through fal. The original audio stays on the timeline.</small>
    {active && <p role="status">{job.state==="generating"?"Generating footage…":"Waiting for generation…"} You can keep editing.</p>}
    {job?.message && <p role="status">{job.message}</p>}
    {job?.asset && <div className="generated-take">
      <video key={job.asset.id} controls muted playsInline preload="metadata" src={getMediaStreamUrl(projectId,job.asset.id)}/>
      <p>{job.prompt}</p>
      {moved && <small>The timeline changed. Placement now follows the playhead.</small>}
      <button disabled={locked} onClick={()=>setMessage(onPlace(job.asset!,target,job.duration,true))}>Preview in sequence</button>
      <button disabled={locked} onClick={()=>setMessage(onPlace(job.asset!,target,job.duration,false))}>Insert at {formatTimeCode(target)}</button>
    </div>}
    {message && <p role="status">{message}</p>}
  </section>;
}
