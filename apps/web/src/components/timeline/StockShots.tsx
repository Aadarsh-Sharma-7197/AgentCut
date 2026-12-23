import {useEffect,useState} from "react";
import type {MediaAsset,Timeline,TranscriptSegment} from "@agentcut/shared";
import type {CutawayProps} from "./GenerateBroll";
import {shotIdeas,openShotSlots} from "./stock-ideas";
import {formatTimeCode} from "../../utils/timelineCalculations";

type Result={license?:string;token:string;author:string;page:string;preview:string;width:number;height:number;duration:number};
export function StockShots({timeline,projectId,aspect,start,available,locked,onAsset,onPlace}:CutawayProps & {timeline:Timeline}){
 const root="/api/projects/"+projectId+"/generate-broll/stock";
 const [provider,setProvider]=useState("commons");
 const [enabled,enable]=useState<boolean>();
 const [speech,setSpeech]=useState<Record<string,TranscriptSegment[]>>({});
 const [index,pick]=useState(-1),[query,edit]=useState("");
 const [results,setResults]=useState<Result[]>([]);
 const [busy,working]=useState(false),[message,say]=useState("");
 const [chosen,choose]=useState<MediaAsset>();
 const [pin,setPin]=useState<{start:number;duration:number;revision:number;replace?:string}>();
 const ids=Array.from(new Set(timeline.tracks.filter(t=>t.type==="video"&&!t.role&&t.enabled!==false).flatMap(t=>t.clips.map(c=>c.assetId)))).join(",");
 useEffect(()=>{
  const ctrl=new AbortController();
  const get=async(url:string)=>{const r=await fetch(url,{signal:ctrl.signal});return r.ok?r.json():null};
  get(root).then(v=>{if(v)enable(v.enabled);else say("Cannot check Pexels connection.")}).catch(()=>{});
  Promise.all(ids.split(",").filter(Boolean).map(async id=>[id,(await get("/api/projects/"+projectId+"/media/"+id+"/transcription").catch(()=>null))?.data?.transcript?.segments??[]]))
   .then(entries=>{if(!ctrl.signal.aborted)setSpeech(Object.fromEntries(entries))});
  return ()=>ctrl.abort();
 },[ids,root,projectId]);
 const ideas=shotIdeas(timeline,speech);
 const slots=openShotSlots(timeline,ideas);
 const [matches,setMatches]=useState<{index:number;start:number;query:string;shots:Result[];failed:boolean}[]>([]);
 useEffect(()=>setMatches([]),[provider,projectId,timeline.revision,aspect]);
 const cue=ideas[index];
 const at=cue?.start??start, duration=cue?.duration??Math.min(3,available);
 const existing=timeline.tracks.find(t=>t.role==="broll")?.clips.find(c=>c.timelineStart<at+duration&&at<c.timelineStart+c.sourceEnd-c.sourceStart);
 const stale=pin&&pin.revision!==(timeline.revision??1);
 function suggest(i:number,source:string){const label=ideas[i]?.query??"";return source==="commons"?({"farmer inspecting damaged leaves":"caterpillar","hands assembling circuit board":"soldering"} as Record<string,string>)[label]??label:label}
 function reset(){setResults([]);choose(undefined);setPin(undefined);say("")}
 function searches(i:number){
  const first=suggest(i,provider);
  if(provider!=="commons")return [first];
  if(first==="soldering")return ["robotics",first];
  if(first==="university students walking on campus")return ["university campus","campus"];
  return [first];
 }
 async function request(path:string,body:object){
  const r=await fetch(root+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await r.json();
  if(!r.ok)throw Error(data.error||"Stock request failed.");
  return data;
 }
 async function run(fn:()=>Promise<void>){
  working(true);say("");
  try{await fn()}catch(e){say(e instanceof Error?e.message:"Retry search.")}finally{working(false)}
 }
 function findMatches(){
  reset();setMatches([]);
  void run(async()=>{
   const rows=[];
   for(const slot of slots){
    let row={index:slot.index,start:slot.start,query:"",shots:[] as Result[],failed:true};
    for(const phrase of searches(slot.index)){
     try{
      const {shots}=await request("/search",{query:phrase,aspect,provider});
      row={...row,query:phrase,shots:shots.filter((s:Result)=>s.duration==null||s.duration>=slot.duration),failed:false};
      if(row.shots.length)break;
     }catch{
      if(row.failed)row.query=phrase;
     }
    }
    rows.push(row);
    setMatches([...rows]);
   }
   setMatches(rows);
  });
 }
 function search(){
  reset();
  setPin({start:existing?.timelineStart??at,duration:existing?existing.sourceEnd-existing.sourceStart:duration,revision:timeline.revision??1,replace:existing?.id});
  void run(async()=>{
   const {shots}=await request("/search",{query,aspect,provider});
   setResults(shots);
   if(!shots.length)say("No suitable footage. Try one keyword or keep the speaker.");
  });
 }
 return <section className="broll-generator stock-shots">
  <h3>Find a cutaway</h3>
  <label>Library<select disabled={busy} value={provider} onChange={e=>{setProvider(e.target.value);edit(suggest(index,e.target.value));reset()}}><option value="commons">Wikimedia Commons · no key</option><option value="pexels">Pexels</option></select></label>
  {slots.length>0&&<div className="shot-match-list">
   <strong>From your transcript</strong>
   <small>Search for {slots.map(s=>searches(s.index).join(" or ")).join(" · ")}. Only these keywords and the format are shared.</small>
   <button disabled={busy||locked||(provider==="pexels"&&!enabled)} onClick={findMatches}>Find shots for {slots.length} moment{slots.length===1?"":"s"}</button>
   {matches.map(row=><button key={row.index} disabled={busy||locked} aria-pressed={index===row.index} onClick={()=>{
    const slot=slots.find(s=>s.index===row.index&&s.start===row.start);
    if(!slot){say("The timeline changed. Find shots again.");return;}
    reset();pick(row.index);edit(row.query);setResults(row.shots);
    setPin({start:slot.start,duration:slot.duration,revision:timeline.revision??1});
   }}><span>{formatTimeCode(row.start)} · {row.query}</span><small>{row.failed?"Retry search":row.shots.length?row.shots.length+" options":"No match"}</small></button>)}
  </div>}
  <label>Dialogue moment<select disabled={busy} value={index} onChange={e=>{const i=Number(e.target.value);pick(i);edit(suggest(i,provider));reset()}}>
   <option value={-1}>Playhead · {formatTimeCode(start)}</option>
   {ideas.map((s,i)=><option key={i} value={i}>{formatTimeCode(s.start)} · {s.query||s.text.slice(0,45)}</option>)}
  </select></label>
  <p>{cue?.text??(ideas.length?"Pick a line for a suggested shot, or search at the playhead.":"Transcribe the main footage for suggestions or enter a shot manually.")}</p>
  <label>Shot description<input maxLength={90} disabled={busy} value={query} placeholder="Hands assembling a prototype" onChange={e=>{edit(e.target.value);reset()}}/></label>
  <small>Only your search phrase and format go to the selected library. Review before searching.</small>
  {provider==="commons"?<small>CC0 or public domain labels only. Import crops the first 8s to fit. Check the source and preview before inserting.</small>:enabled===false?<p>Stock search needs a server key. <a href="https://www.pexels.com/api/" target="_blank" rel="noreferrer">Get a free Pexels key</a></p>:null}
  <button disabled={(provider==="pexels"&&!enabled)||busy||!query.trim()||duration<=0||locked} onClick={search}>Search {provider==="commons"?"Commons":"Pexels"} · {aspect}</button>
  {query.trim()&&<a href={"https://www.pexels.com/search/videos/"+encodeURIComponent(query.trim())+"/"} target="_blank" rel="noreferrer">Browse videos on Pexels ↗</a>}
  {pin&&<p>{pin.replace?"Replace existing B-roll":"Insert"} at {formatTimeCode(pin.start)} · {pin.duration.toFixed(1)}s</p>}
  {stale&&!message.startsWith("Added to")&&<p>Timeline changed. Search again before inserting.</p>}
  <div role="status">{busy?"Working…":message}</div>
  {chosen&&pin&&!stale&&<div className="stock-actions">
   <button disabled={busy||locked} onClick={()=>say(onPlace(chosen,pin.start,pin.duration,true,pin.replace))}>Preview in sequence</button>
   <button disabled={busy||locked} onClick={()=>say(onPlace(chosen,pin.start,pin.duration,false,pin.replace))}>{pin.replace?"Replace B-roll":"Insert B-roll"}</button>
  </div>}
  {results.map(s=><article key={s.token}>
    <video controls muted playsInline preload="metadata" src={s.preview}/>
    <a href={s.page} target="_blank" rel="noreferrer">{s.author} · {s.license??"Pexels"} ↗</a>
    <button disabled={busy||locked||!!stale||s.duration<(pin?.duration??0)} onClick={()=>void run(async()=>{
      choose(undefined);
      const {asset}=await request("/import",{token:s.token});
      onAsset(asset);choose(asset);say("Imported "+asset.originalName);
    })}>Import · {s.width} × {s.height}</button>
  </article>)}
 </section>
}
