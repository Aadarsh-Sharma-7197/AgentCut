import { useEffect, useMemo, useState } from "react";
import { resolveCaption, type Timeline, type TranscriptData, type Clip } from "@agentcut/shared";

export function FloatingCaptionPreview({projectId,timeline,time,video}: {
  projectId:string; timeline:Timeline; time:number; video?:Clip;
}) {
  const audio = useMemo(() => timeline.tracks.filter(t=>t.enabled && t.type==="audio").flatMap(t=>t.clips),[timeline.tracks]);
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
    return loaded?.transcript.segments.flatMap(s => resolveCaption(s, edits.get(s.id), clip.sourceStart, clip.sourceEnd) ?? []) ?? [];
  }, [assetId, loaded, clip, timeline.settings.captionEdits]);
  if (!clip || !loaded || loaded.asset!==assetId) return null;
  const sourceTime = time-clip.timelineStart+clip.sourceStart;
  const cue = cues.find(s => s.start <= sourceTime && sourceTime < s.end);
  if (!cue) return null;
  const {start,end} = cue;
  const progress = Math.min(1,(sourceTime-start)/Math.min(.32,end-start));
  return <span className="floating-caption-preview" style={{transform:`translate(-50%,${(1-progress)*55}%)`}}>{cue.text}</span>;
}
