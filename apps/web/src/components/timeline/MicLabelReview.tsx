import { useEffect, useRef, useState } from "react";
import type { CaptionEdit } from "@agentcut/shared";

interface Suggestion {segmentId:number;speaker:string}
interface Props {
  projectId:string;assetId:string;edits:CaptionEdit[];locked:boolean;onSave:(edits:CaptionEdit[])=>void;
}
export function MicLabelReview({projectId,assetId,edits,locked,onSave}:Props) {
  const pending=useRef<AbortController>();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [labels,setLabels]=useState<Suggestion[]>([]);
  useEffect(()=>()=>pending.current?.abort(),[]);
  const named=new Set(edits.filter(e=>e.assetId===assetId && e.speaker).map(e=>e.segmentId));
  const available=labels.filter(l=>!named.has(l.segmentId));
  async function analyze(){
    setMessage("");setLabels([]);setBusy(true);
    const controller=new AbortController();pending.current=controller;
    try{
      const response=await fetch(`/api/projects/${projectId}/media/${assetId}/mic-labels`,{method:"POST",signal:controller.signal});
      const body=await response.json();
      if(!response.ok)throw Error(body.error || "Could not analyze audio.");
      setLabels(body.data.labels);
      setMessage(!body.data.stereo?"This tool needs a stereo source with separate microphones.":
        !body.data.labels.length?"No dialogue cues had a clearly dominant microphone.":"");
    }catch(e){if(!controller.signal.aborted)setMessage(e instanceof Error?e.message:"Microphone analysis failed.");}
    finally{if(!controller.signal.aborted)setBusy(false);}
  }
  function apply(){
    const additions=new Map(available.map(l=>[l.segmentId,l.speaker]));
    const next=edits.map(edit=>{
      const speaker=edit.assetId===assetId && additions.get(edit.segmentId);
      if(!speaker)return edit;
      additions.delete(edit.segmentId);
      return {...edit,speaker};
    });
    for(const [segmentId,speaker] of additions)next.push({assetId,segmentId,speaker});
    onSave(next);setLabels([]);setMessage("Microphone labels applied. You can rename a speaker in Transcript and timing.");
  }
  return <details className="cue-correction"><summary>Identify speakers by microphone</summary>
    <p>For interviews recorded with one microphone on the left and one on the right.</p>
    <button disabled={busy || locked} onClick={analyze}>{busy?"Analyzing audio…":"Analyze stereo channels"}</button>
    {!!labels.length && <p>{available.filter(l=>l.speaker==="Left mic").length} left-mic cues · {available.filter(l=>l.speaker==="Right mic").length} right-mic cues available to label</p>}
    {!!available.length && <button disabled={locked} onClick={apply}>Apply {available.length} {available.length === 1 ? "label" : "labels"}</button>}
    {message && <p role="status">{message}</p>}
  </details>;
}
