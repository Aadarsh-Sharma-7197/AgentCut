import { useEffect, useMemo, useState } from "react";
import { captionEntrance, captionStyleAt, resolveCaption, segmentCaptionPhrases, type Timeline, type TranscriptData, type Clip } from "@agentcut/shared";

export function FloatingCaptionPreview({projectId,timeline,time,video}: {
  projectId:string; timeline:Timeline; time:number; video?:Clip;
}) {
  const audio = useMemo(() => timeline.tracks.filter(t=>t.enabled && t.type==="audio" && t.role!=="music").flatMap(t=>t.clips),[timeline.tracks]);
  const clip = audio.length ? audio.find(c=>time>=c.timelineStart && time<c.timelineStart+c.sourceEnd-c.sourceStart) : video;
  const assetId = clip?.assetId;
  const [loaded,setLoaded] = useState<{asset:string; transcript:TranscriptData}>();
  useEffect(()=>{
    if (!assetId) return;
    const controller = new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const res = await fetch(`/api/projects/${projectId}/media/${assetId}/transcription`,{signal:controller.signal});
        const data = res.ok ? (await res.json()).data : null;
        if (controller.signal.aborted) return;
        if (data?.transcript) setLoaded({asset:assetId!,transcript:data.transcript});
        else timer = setTimeout(refresh,5000);
      } catch { if (!controller.signal.aborted) timer=setTimeout(refresh,5000); }
    }
    void refresh();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[assetId,projectId]);
  const cues = useMemo(() => {
    if (!clip || loaded?.asset !== assetId) return [];
    const edits = new Map(timeline.settings.captionEdits?.filter(e => e.assetId === assetId).map(e => [e.segmentId,e]));
    return loaded?.transcript.segments.flatMap(s => {
      const edit = edits.get(s.id);
      const cue = resolveCaption(s,edit,clip.sourceStart,clip.sourceEnd);
      if (!cue) return [];
      return segmentCaptionPhrases(cue).map(p => ({ ...p, style: edit?.style }));
    }) ?? [];
  }, [assetId, loaded, clip, timeline.settings.captionEdits]);
  if (!clip || !loaded || loaded.asset!==assetId) return null;
  const sourceTime = time-clip.timelineStart+clip.sourceStart;
  const cue = cues.find(s => s.start <= sourceTime && sourceTime < s.end);
  if (!cue) return null;
  const ranges=timeline.settings.captionStyleRanges;
  const style = captionStyleAt(timeline.settings.captionStyle,cue.style,ranges,time);
  const width = timeline.settings.width ?? 1920, height = timeline.settings.height ?? 1080;
  const size = Math.min(height*style.size/100,width*.075);
  const offset=clip.timelineStart-clip.sourceStart;
  const boundaries=(ranges ?? []).flatMap(r=>[r.start,r.end]).filter(t=>t>offset+cue.start && t<offset+cue.end);
  const start=Math.max(offset+cue.start,...boundaries.filter(t=>t<=time));
  const end=Math.min(offset+cue.end,...boundaries.filter(t=>t>time));
  const duration = Math.min(style.duration/1000,end-start);
  const progress = duration ? Math.min(1,(time-start)/duration) : 1;
  const rise = captionEntrance(style) === "rise" ? size*.55*(1-progress) : 0;
  const scale = captionEntrance(style) === "pop" ? .85+.15*progress : 1;
  const stroke = size*style.outline/100;
  return <svg aria-label={cue.text} viewBox={`0 0 ${width} ${height}`} style={{position:"absolute",inset:0,width:"100%",height:"100%",pointerEvents:"none",zIndex:2}}>
    <foreignObject x={width*.05} y={0} width={width*.9} height={height}>
      <div style={{position:"absolute",bottom:(100-style.position)+"%",width:"100%",textAlign:"center",
        transform:`translateY(${rise}px) scale(${scale})`,transformOrigin:"bottom center",
        font:`bold ${size}px/1.15 ${style.font}`,color:style.color}}>
        <span style={{background:style.background?"#101010":undefined,WebkitTextStroke:`${stroke*2}px #101010`,paintOrder:"stroke fill",whiteSpace:"pre-line"}}>
          {style.look === "highlight" && cue.words ? (() => {
            const firstLineWords = cue.text.includes("\n") ? cue.text.split("\n")[0].trim().split(/\s+/).length : Infinity;
            return cue.words.map((w,i)=><span key={i} style={{color:sourceTime>=w.start && sourceTime<w.end?style.accent:undefined}}>{i===0?"":i===firstLineWords?<br/>:" "}{w.word.trim()}</span>);
          })() : cue.text}
        </span>
      </div>
    </foreignObject>
  </svg>;
}
