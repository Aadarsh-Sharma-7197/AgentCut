import {useEffect,useState} from "react";
import type {Timeline} from "@agentcut/shared";

interface SavedVersion {_id:string;revision:number;createdAt:string}
export function TimelineVersions({timeline,disabled,onRestore,onBusy}: {
  timeline:Timeline; disabled:boolean; onRestore:(timeline:Timeline)=>void; onBusy:(value:boolean)=>void;
}) {
  const [items,setItems]=useState<SavedVersion[]>([]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [refresh,setRefresh]=useState(0);
  const url="/api/projects/"+timeline.projectId+"/timeline/versions";
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      try{
        const r=await fetch(url,{signal:controller.signal});if(!r.ok)throw Error("Could not load saved versions.");
        const body=await r.json();if(!controller.signal.aborted)setItems(body.data);
      }catch(err){if(!controller.signal.aborted)setError(err instanceof Error?err.message:"Could not load versions.");}
    }
    void load();return ()=>controller.abort();
  },[url,refresh]);
  async function change(id?:string){
    if(disabled||busy)return;
    setBusy(true);onBusy(true);setError("");
    try{
      const r=await fetch(url+(id?"/"+id+"/restore":""),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({revision:timeline.revision??1})});
      if(!r.ok)throw Error((await r.json()).error || "Version action failed.");
      if(id)onRestore((await r.json()).data);
      setRefresh(n=>n+1);
    }catch(err){setError(err instanceof Error?err.message:"Version action failed.");}
    finally{setBusy(false);onBusy(false);}
  }
  return <section className="timeline-versions"><h3>Saved versions</h3>
    <button className="agent-toggle" disabled={disabled||busy||items.some(x=>x.revision===timeline.revision)} onClick={()=>change()}>Save current version</button>
    {items.map(v=><div key={v._id}><span>Revision {v.revision}<small>{new Date(v.createdAt).toLocaleString()}</small></span>
      <button className="agent-toggle" disabled={disabled||busy||v.revision===timeline.revision} onClick={()=>change(v._id)}>Restore</button></div>)}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
