import { useRef, useState } from "react";
import { formatTimeCode } from "../utils/timelineCalculations";

interface Take {start:number;end:number;text:string}
export function RepeatedTakes({base,onRemove,locked}:{base:string;onRemove:(start:number,end:number)=>void;locked:boolean}) {
  const [pairs,setPairs]=useState<Take[][]>([]);
  const [index,setIndex]=useState(0);
  const [preview,setPreview]=useState<Take>();
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  const player=useRef<HTMLVideoElement>(null);
  async function review() {
    setBusy(true);setMessage("");setPreview(undefined);setPairs([]);
    try {
      const response=await fetch(base+"/repeated-takes");
      const body=await response.json();
      if(!response.ok)throw Error(body.error);
      setPairs(body.data);setIndex(0);
      if(!body.data.length)setMessage("No similar spoken takes found.");
    }catch(err){setMessage(err instanceof Error?err.message:"Review unavailable.");}
    finally{setBusy(false);}
  }
  return <section className="source-moments"><button disabled={busy} onClick={review}>{busy?"Comparing dialogue…":"Review repeated takes"}</button>
    {pairs[index] && <><p>Similar takes · {index+1} of {pairs.length}</p>
      {pairs[index].map((take,i)=><article key={take.start}><strong>Take {i+1} · {formatTimeCode(take.start)}</strong><p>{take.text}</p>
        <button onClick={()=>{setPreview(take);if(player.current){player.current.currentTime=take.start;void player.current.play().catch(()=>{});}}}>Listen</button>
        <button disabled={locked} onClick={()=>{try{onRemove(take.start,take.end);setMessage("Take removed. Undo restores the edit.");}catch(e){setMessage((e as Error).message);}}}>Remove this take</button></article>)}
      <button disabled={!index} onClick={()=>{setIndex(index-1);setPreview(undefined);}}>Previous pair</button>
      <button disabled={index+1>=pairs.length} onClick={()=>{setIndex(index+1);setPreview(undefined);}}>Next pair</button></>}
    {preview && <audio ref={player} controls src={base+"/stream"} onLoadedMetadata={e=>{e.currentTarget.currentTime=preview.start;void e.currentTarget.play().catch(()=>{});}}
      onPlay={e=>{if(e.currentTarget.currentTime<preview.start || e.currentTarget.currentTime>=preview.end)e.currentTarget.currentTime=preview.start;}}
      onTimeUpdate={e=>{if(e.currentTarget.currentTime>=preview.end)e.currentTarget.pause();}}/>}
    {message && <p role="status">{message}</p>}
  </section>;
}
