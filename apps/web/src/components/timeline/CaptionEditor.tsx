import { useEffect, useMemo, useState } from "react";
import { MicLabelReview } from "./MicLabelReview";
import { CAPTION_PRESETS, captionEntrance, captionLooks, defaultCaptionStyle, resolveCaption, type CaptionStyle, checkCaptionTiming, withCaptionEdit, type CaptionEdit, type TimelineSettings, type TranscriptData, type TranscriptSegment } from "@agentcut/shared";

interface Props {
  projectId: string;
  assetId: string;
  selectedCue?:number;
  onCueSelect:(segmentId:number)=>void;
  duration: number;
  settings: TimelineSettings;
  locked: boolean;
  onSave: (settings: Partial<TimelineSettings>) => void;
  sequenceDuration:number;
  playhead:number;
  onPreview:(settings:Partial<TimelineSettings>,start:number,end:number)=>boolean;
  onEndPreview:()=>void;
}

function CueForm({segment, edit, duration, locked, onSave}: {
  segment: TranscriptSegment; edit?: CaptionEdit; duration: number; locked: boolean;
  onSave: (text: string, start: number, end: number, speaker:string) => void;
}) {
  const [text, setText] = useState(edit?.text ?? segment.text.trim());
  const [speaker,setSpeaker]=useState(edit?.speaker ?? "");
  const [start, setStart] = useState(String(edit?.start ?? segment.start));
  const [end, setEnd] = useState(String(edit?.end ?? segment.end));
  const [error, setError] = useState("");
  return <form onSubmit={event => {
    event.preventDefault();
    const from = Number(start), to = Number(end);
    if (!text.trim() || !start || !end || !Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from || to > duration) {
      setError("Enter caption text and an end time after the start, within the source duration.");
      return;
    }
    onSave(text.trim(), from, to,speaker.trim());
    setError("");
  }}>
    <label>Caption text<textarea required maxLength={2000} value={text} onChange={e => setText(e.target.value)}/></label>
    <label>Speaker<input maxLength={80} value={speaker} onChange={e=>setSpeaker(e.target.value)} placeholder="Name or speaker label"/></label>
    <div className="caption-times">
      <label>Source in (s)<input required type="number" step="any" min={0} max={duration} value={start} onChange={e => setStart(e.target.value)}/></label>
      <label>Source out (s)<input required type="number" step="any" min={0} max={duration} value={end} onChange={e => setEnd(e.target.value)}/></label>
    </div>
    {error && <p role="alert">{error}</p>}
    <button type="submit" disabled={locked}>Apply caption</button>
  </form>;
}

function CaptionAppearance({initial,locked,aligned,onApply,onPreview}: {
  initial:CaptionStyle; locked:boolean; aligned:boolean; onApply:(style:CaptionStyle)=>void; onPreview:(style:CaptionStyle)=>void;
}) {
  const [style,setStyle]=useState(initial);
  function change<K extends keyof CaptionStyle>(key:K,value:CaptionStyle[K]) {
    setStyle(previous=>({...previous,[key]:value}));
  }
  const labels={clean:"Clean subtitles",rise:"Soft rise",pop:"Subtle pop",highlight:"Word highlight"};
  return <fieldset disabled={locked} className="caption-appearance">
    <legend>Appearance</legend>
    <div className="look-grid" role="group" aria-label="Caption presets">
      {captionLooks.map(look=><button key={look} type="button" className="look-tile" data-look={look} aria-pressed={style.look===look}
        onClick={()=>{const next:CaptionStyle={...style,look,entrance:look==="rise" || look==="pop" ? look : "none"};setStyle(next);onApply(next);onPreview(next);}}>
        <span className="look-sample" aria-hidden="true"><b>Aa</b></span><span>{labels[look]}</span>
      </button>)}
    </div>
    <div style={{ display: "flex", flexWrap: "wrap", gap: "4px", marginTop: "6px" }} role="group" aria-label="Editorial caption presets">
      {CAPTION_PRESETS.map((preset) => (
        <button
          key={preset.id}
          type="button"
          className="btn btn-secondary btn-sm"
          style={{ fontSize: "0.72rem", padding: "3px 7px" }}
          title={preset.description}
          onClick={() => {
            setStyle(preset.style);
            onApply(preset.style);
            onPreview(preset.style);
          }}
        >
          {preset.label}
        </button>
      ))}
    </div>
    {style.look==="highlight" && !aligned && <p>This cue has line timing only. It will display as a static line.</p>}
    <details className="caption-tuning"><summary>Fine-tune appearance</summary>
    <label>Font<select value={style.font} onChange={e=>change("font",e.target.value as CaptionStyle["font"])}>
      {["Arial","Georgia","Verdana"].map(f=><option key={f}>{f}</option>)}</select></label>
    <div className="caption-times">
      <label>Text color<input type="color" value={style.color} onChange={e=>change("color",e.target.value)}/></label>
      {style.look==="highlight" && <label>Highlight color<input type="color" value={style.accent} onChange={e=>change("accent",e.target.value)}/></label>}
    </div>
    <label>Entrance motion<select value={captionEntrance(style)} onChange={e=>change("entrance",e.target.value as CaptionStyle["entrance"])}>
      <option value="none">None</option><option value="rise">Soft rise</option><option value="pop">Subtle pop</option></select></label>
    {([["size","Size",2,10,.1,"%"],["position","Vertical position",15,95,1,"%"],["outline","Outline",0,10,1,"%"],["duration","Entrance",0,1000,10," ms"]] as const)
      .filter(([key])=>key!=="duration" || captionEntrance(style)!=="none").map(([key,title,min,max,step,unit])=>
      <label key={key}>{title} · {style[key]}{unit}<input type="range" min={min} max={max} step={step} value={style[key]} onChange={e=>change(key,Number(e.target.value))}/></label>)}
    <label><input type="checkbox" checked={style.background} onChange={e=>change("background",e.target.checked)}/> Background box</label>
    </details>
    <div className="style-actions"><button type="button" onClick={()=>onPreview(style)}>Preview on timeline</button>
    <button type="button" onClick={()=>onApply(style)}>Apply style</button></div>
  </fieldset>;
}

export function CaptionEditor({projectId,assetId,duration,settings,locked,onSave,onPreview,onEndPreview,sequenceDuration,playhead,selectedCue,onCueSelect}: Props) {
  const [segments,setSegments] = useState<TranscriptSegment[]>([]);
  const [message,setMessage] = useState("");
  const [retry,setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setMessage("Loading captions…");
    async function load() {
      try {
        const response = await fetch(`/api/projects/${projectId}/media/${assetId}/transcription`, {signal:controller.signal});
        if (!response.ok && response.status !== 404) throw new Error();
        const data = response.ok ? (await response.json()).data : null;
        const transcript: TranscriptData | undefined = data?.transcript;
        if (controller.signal.aborted) return;
        setSegments(transcript?.segments ?? []);
        setMessage(transcript?.segments.length ? "" : "Transcribe this clip in Source analysis, then refresh its captions.");
      } catch {
        if (!controller.signal.aborted) setMessage("Could not load captions. Try again.");
      }
    }
    void load();
    return () => controller.abort();
  },[retry,assetId,projectId]);
  const edits = useMemo(() => new Map(settings.captionEdits?.filter(e => e.assetId === assetId)
    .map(e => [e.segmentId,e])), [settings.captionEdits,assetId]);
  const [speakerFilter,setSpeakerFilter]=useState("");
  const speakers=useMemo(()=>[...new Set([...edits.values()].map(e=>e.speaker).filter((s):s is string=>!!s))].sort(),[edits]);
  const filter=speakers.includes(speakerFilter)?speakerFilter:"";
  const visible=useMemo(()=>filter?segments.filter(s=>edits.get(s.id)?.speaker===filter):segments,[filter,segments,edits]);
  const index=Math.max(0,visible.findIndex(s=>s.id===selectedCue));
  const segment=visible[index];
  const edit = segment && edits.get(segment.id);
  useEffect(()=>{
    if(segment && selectedCue!==segment.id) onCueSelect(segment.id);
  },[segment,selectedCue,onCueSelect]);
  const [openingRange]=useState(()=>settings.captionStyleRanges?.slice().reverse().find(r=>playhead>=r.start && playhead<r.end));
  const [scope,setScope]=useState<"cue"|"sequence"|"range">(openingRange?"range":"cue");
  const [from,setFrom]=useState(String(openingRange?.start ?? 0)),[to,setTo]=useState(String(openingRange?.end ?? Math.min(15,sequenceDuration)));
  const boundsValid=!!from && !!to && Number(from)>=0 && Number(to)>Number(from) && Number(to)<=sequenceDuration;
  const existing=settings.captionStyleRanges?.slice().reverse().find(r=>r.start===Number(from) && r.end===Number(to));
  const appearance={...defaultCaptionStyle,...settings.captionStyle,...(scope==="cue" && edit?.style),...(scope==="range" && existing?.style)};
  function styleChange(style:CaptionStyle):Partial<TimelineSettings>{
    if(scope==="range") return {floatingCaptions:true,captionStyleRanges:[...(settings.captionStyleRanges ?? []).filter(r=>r!==existing),{start:Number(from),end:Number(to),style}]};
    return scope==="cue" && segment ? {floatingCaptions:true,captionEdits:withCaptionEdit(settings.captionEdits,{assetId,segmentId:segment.id,style})} : {floatingCaptions:true,captionStyle:style};
  }
  return <section className="caption-editor" aria-label="Caption studio">
    {message && <p role="status">{message} {!segment && message !== "Loading captions…" && <button onClick={() => setRetry(n=>n+1)}>Refresh</button>}</p>}
    {segment && <>
      <MicLabelReview key={assetId} projectId={projectId} assetId={assetId} edits={settings.captionEdits ?? []} locked={locked}
        onSave={captionEdits=>{onEndPreview();onSave({captionEdits});}}/>
      {speakers.length>0 && <label>Filter by speaker<select value={filter} onChange={e=>{onEndPreview();setSpeakerFilter(e.target.value);}}>
        <option value="">All speakers</option>{speakers.map(s=><option key={s}>{s}</option>)}</select></label>}
      <label>Dialogue cue<select value={index} onChange={e => {onEndPreview();onCueSelect(visible[Number(e.target.value)].id); setMessage("");}}>
        {visible.map((s,i) => <option key={s.id} value={i}>{edits.get(s.id)?.speaker || i+1} · {(edits.get(s.id)?.text ?? s.text).trim().slice(0,60)}</option>)}
      </select></label>
      <details className="cue-correction"><summary>Transcript and timing</summary><CueForm key={JSON.stringify([segment.id,edit])} segment={segment} edit={edit} duration={duration} locked={locked}
        onSave={(text,start,end,speaker) => {
          const change = {assetId,segmentId:segment.id,text,start,end,speaker};
          const error = checkCaptionTiming(segment, segments, settings.captionEdits ?? [], change, duration);
          if (error) { setMessage(error); return; }
          const updated = withCaptionEdit(settings.captionEdits, change);
          onSave({captionEdits:updated, floatingCaptions:true});
          setMessage("Caption applied.");
        }}/></details>
      <label>Style applies to<select value={scope} onChange={e=>{onEndPreview();setScope(e.target.value==="cue"?"cue":e.target.value==="range"?"range":"sequence");}}>
        <option value="cue">This source cue</option><option value="sequence">Sequence default</option><option value="range">Timeline range</option></select></label>
      {scope==="range" && <>
        <div className="caption-times">
          <label>Timeline in (s)<input type="number" min="0" max={sequenceDuration} step="any" value={from} onChange={e=>setFrom(e.target.value)}/></label>
          <label>Timeline out (s)<input type="number" min="0" max={sequenceDuration} step="any" value={to} onChange={e=>setTo(e.target.value)}/></label>
        </div>
        {(settings.captionStyleRanges?.length ?? 0)>0 && <label>Saved ranges<select value={existing ? settings.captionStyleRanges!.indexOf(existing) : ""} onChange={e=>{
          const range=settings.captionStyleRanges?.[Number(e.target.value)];if(range){setFrom(String(range.start));setTo(String(range.end));}
        }}><option value="" disabled>Choose a range</option>{settings.captionStyleRanges?.map((r,i)=><option key={i} value={i}>{r.start}s - {r.end}s</option>)}</select></label>}
        {existing && <button disabled={locked} onClick={()=>{onEndPreview();onSave({captionStyleRanges:settings.captionStyleRanges?.filter(r=>r!==existing)});}}>Remove range style</button>}
        {!boundsValid && <p role="status">Enter an interval inside the {sequenceDuration.toFixed(2)} s timeline.</p>}
      </>}
      <CaptionAppearance key={JSON.stringify([scope,segment.id,appearance])} initial={appearance} locked={locked || (scope==="range" && !boundsValid)} aligned={!!resolveCaption(segment,edit)?.words}
        onPreview={style=>{
          const visible=onPreview(styleChange(style),edit?.start ?? segment.start,edit?.end ?? segment.end);
          setMessage(visible?"Previewing on timeline.":"This cue does not occur in the current dialogue track.");
        }}
        onApply={style=>{
          onEndPreview();
          onSave(styleChange(style));
          setMessage(scope==="range"?"Timeline range style applied.":scope==="cue"?"Cue style applied.":"Sequence style applied. Individually styled cues keep their overrides.");
        }}/>
      {scope==="cue" && <p>This style follows the cue wherever its source is used.</p>}
    </>}
  </section>;
}
