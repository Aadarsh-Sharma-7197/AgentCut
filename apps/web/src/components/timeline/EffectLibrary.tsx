import { useState } from "react";
import type { Timeline } from "@agentcut/shared";
import "./effect-library.css";

const effects = [
  {key:"monochrome", name:"Black & white", category:"Color", detail:"Removes color in the monitor and export."},
  {key:"slowPushIn", name:"Slow push-in", category:"Motion", detail:"Gradually moves closer to each shot during export."},
  {key:"dipToBlack", name:"Dip to black", category:"Transition", detail:"Fades through black at shot boundaries during export."},
  {key:"floatingCaptions", name:"Floating captions", category:"Captions", detail:"Raises each line of transcribed dialogue into view in the monitor and export."}
] as const;

export function EffectLibrary({settings,locked,onChange}:{
  settings?:Timeline["settings"]; locked:boolean; onChange:(change:Partial<Timeline["settings"]>)=>void;
}) {
  const [appliedOnly,setAppliedOnly]=useState(false);
  const count=effects.filter(effect=>settings?.[effect.key]).length;
  return <section className="effect-library" aria-label="Sequence effects">
    <header><h3>Sequence effects</h3><div role="group" aria-label="Filter effects">
      <button aria-pressed={!appliedOnly} onClick={()=>setAppliedOnly(false)}>All</button>
      <button aria-pressed={appliedOnly} onClick={()=>setAppliedOnly(true)}>Applied · {count}</button>
    </div></header>
    {!settings && <p>Import footage to apply an effect.</p>}
    {appliedOnly && count===0 && <p>No effects applied. Choose one from All.</p>}
    <div className="effect-grid">{effects.filter(effect=>!appliedOnly || settings?.[effect.key]).map(effect=>
      <label key={effect.key} className="effect-tile" data-effect={effect.key} data-applied={!!settings?.[effect.key]}>
        <input type="checkbox" aria-label={effect.name} aria-describedby={"hint-"+effect.key} disabled={!settings||locked}
          checked={!!settings?.[effect.key]} onChange={e=>onChange({[effect.key]:e.target.checked})}/>
        <span className="effect-shot" aria-hidden="true"><i/>{effect.key==="floatingCaptions" && <b>Earthrise</b>}</span>
        <span className="effect-label"><small>{effect.category}</small><strong>{effect.name}</strong></span>
        <span id={"hint-"+effect.key} className="effect-detail">{effect.detail}</span>
      </label>
    )}</div>
  </section>;
}
