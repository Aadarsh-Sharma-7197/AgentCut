import {useEffect, useRef, useState} from "react";
import {defaultAudioMix, type AudioMix, type MediaAsset, type Timeline, type TranscriptData} from "@agentcut/shared";

const controls = [
  {key:"dialogue",label:"Dialogue level",gain:true},
  {key:"music",label:"Music level",gain:true},
  {key:"fadeIn",label:"Music fade in",gain:false},
  {key:"fadeOut",label:"Music fade out",gain:false}
] as const;

export function AudioMixer({projectId,timeline,assets,locked,onSave}:{
  projectId:string;timeline:Timeline;assets:MediaAsset[];locked:boolean;onSave:(mix:AudioMix)=>void;
}) {
  const [draft,setDraft]=useState(timeline.settings.audioMix ?? defaultAudioMix);
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(false);
  const active=useRef<AbortController>();
  useEffect(()=>()=>active.current?.abort(),[projectId,timeline]);
  async function apply() {
    const controller=new AbortController();
    active.current=controller;
    setError("");setLoading(true);
    try {
      const tracks=timeline.tracks.filter(t=>t.enabled && !t.role && t.clips.length);
      const dialogue=tracks.filter(t=>t.type==="audio");
      const clips=(dialogue.length ? dialogue : tracks.filter(t=>t.type==="video")).flatMap(t=>t.clips);
      const ids=[...new Set(clips.map(c=>c.assetId))].filter(id=>assets.some(a=>a.id===id && a.audioCodec));
      if (draft.duck && !ids.length) throw new Error("Add a dialogue clip to duck the music.");
      const speech:AudioMix["speech"]=[];
      if (draft.duck) for (const assetId of ids) {
        const r=await fetch(`/api/projects/${projectId}/media/${assetId}/transcription`,{signal:controller.signal});
        const data=r.ok ? (await r.json()).data : null;
        const transcript:TranscriptData | undefined=data?.transcript;
        if (!transcript) throw new Error(`Transcribe ${assets.find(a=>a.id===assetId)?.originalName} in Source analysis to enable ducking.`);
        speech.push({assetId,ranges:transcript.segments.map(({start,end})=>({start,end})).filter(r=>r.end>r.start)});
      }
      if (!controller.signal.aborted) onSave({...draft,speech});
    } catch(err) {if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not save the mix.");}
    finally {setLoading(false);}
  }
  return <section className="clip-effects" aria-label="Audio mixer">
    <h3>Audio mixer</h3>
    {!timeline.tracks.some(t=>t.role==="music" && t.clips.length) && <p>Select an audio source and choose Add music bed.</p>}
    {controls.map(({key,label,gain})=><label key={key}><span>{label}</span><output>{gain ? Math.round(draft[key]*100)+"%" : draft[key].toFixed(1)+" s"}</output>
      <input type="range" aria-label={label} min="0" max={gain ? 1 : 10} step={gain ? .01 : .1} disabled={locked||loading}
        value={draft[key]} onChange={e=>setDraft({...draft,[key]:Number(e.target.value)})}/></label>)}
    <label style={{display:"flex",alignItems:"center",gap:8}}><input style={{width:"auto"}} type="checkbox" checked={draft.duck}
      disabled={locked||loading} onChange={e=>setDraft({...draft,duck:e.target.checked})}/>Duck music under transcribed speech</label>
    <label style={{display:"flex",alignItems:"center",gap:8}}><input style={{width:"auto"}} type="checkbox" checked={Boolean(draft.noiseReduction)}
      disabled={locked||loading} onChange={e=>setDraft({...draft,noiseReduction:e.target.checked})}/>Clean dialogue noise (high-pass &amp; denoise)</label>
    <label style={{display:"flex",alignItems:"center",gap:8}}><input style={{width:"auto"}} type="checkbox" checked={Boolean(draft.normalizeLoudness)}
      disabled={locked||loading} onChange={e=>setDraft({...draft,normalizeLoudness:e.target.checked})}/>Normalize loudness (-16 LUFS, anti-clipping)</label>
    {error && <p role="alert">{error}</p>}
    <button disabled={locked||loading} onClick={apply}>{loading ? "Preparing mix…" : "Apply mix"}</button>
  </section>;
}
