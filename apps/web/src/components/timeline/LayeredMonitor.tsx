import { shotZoom, clipPictureFilter } from "./clipPictureFilter";
import { useEffect, useMemo, useRef } from "react";
import {cutDuration, defaultAudioMix, duckGain, speechOnTimeline, musicFades, findActiveVideoClipAtTime, getClipTimelineEnd, type Clip, type Timeline } from "@agentcut/shared";
import { getMediaStreamUrl } from "../../api/media";

interface Props {
  projectId: string;
  timeline: Timeline;
  time: number;
  playing: boolean;
  duration: number;
  onSeek: (time: number) => void;
  onEnd: () => void;
}

function MediaLayer({src, time, playing, audio, volume=1}: {volume?:number; src: string; time: number; playing: boolean; audio?: boolean}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (ref.current) ref.current.volume=volume; },[volume]);
  const position = useRef(time);
  position.current = time;
  useEffect(() => {
    const media = ref.current!;
    const synchronize = () => {
      media.currentTime = position.current;
      if (playing) void media.play().catch(() => {});
    };
    if (media.readyState >= 1) synchronize();
    else media.addEventListener("loadedmetadata", synchronize);
    if (!playing) media.pause();
    return () => media.removeEventListener("loadedmetadata", synchronize);
  }, [src, playing]);
  useEffect(() => {
    const media = ref.current!;
    if (media.readyState >= 1 && Math.abs(time - media.currentTime) > (playing ? 0.12 : 0.001)) media.currentTime = time;
  }, [time, playing]);
  return <video ref={ref} src={src} playsInline preload="auto" muted={!audio}
    style={audio ? {display:"none"} : {position:"absolute", inset:0, width:"100%", height:"100%", objectFit:"contain", background:"black"}}/>;
}

export function LayeredMonitor({projectId, timeline, time, playing, duration, onSeek, onEnd}: Props) {
  const position = useRef(time);
  position.current = time;
  useEffect(() => {
    if (!playing) return;
    let previous = performance.now();
    let frame: number;
    const advance = (now: number) => {
      position.current = Math.min(duration, position.current + (now - previous) / 1000);
      previous = now;
      onSeek(position.current);
      if (position.current >= duration) onEnd();
      else frame = requestAnimationFrame(advance);
    };
    frame = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(frame);
  }, [playing, duration, onSeek, onEnd]);
  const layers = useMemo(() => ({
    base: {...timeline, tracks:timeline.tracks.filter(t => t.role !== "broll")},
    overlay: {...timeline, tracks:timeline.tracks.filter(t => t.role === "broll")},
    audio: timeline.tracks.filter(t => t.type === "audio" && t.role !== "music" && t.enabled).flatMap(t => t.clips)
  }), [timeline]);
  const mix=timeline.settings.audioMix ?? defaultAudioMix;
  const beds=useMemo(()=>timeline.tracks.filter(t=>t.role==="music" && t.enabled).flatMap(t=>t.clips),[timeline]);
  const speech=useMemo(()=>speechOnTimeline(mix,layers.audio.length ? layers.audio : layers.base.tracks.filter(t=>t.type==="video" && t.enabled).flatMap(t=>t.clips)),[layers,mix]);
  const bed=beds.find(c=>c.timelineStart <= time && time < getClipTimelineEnd(c));
  const {fadeIn,fadeOut}=musicFades(mix,bed ? bed.sourceEnd-bed.sourceStart : 0);
  const bedGain=bed ? mix.music*duckGain(speech,time)*Math.min(1,fadeIn ? (time-bed.timelineStart)/fadeIn : 1,fadeOut ? (getClipTimelineEnd(bed)-time)/fadeOut : 1) : 0;
  const base = findActiveVideoClipAtTime(layers.base, time)?.clip;
  const overlay=findActiveVideoClipAtTime(layers.overlay,time)?.clip;
  const picture=overlay ?? base;
  const blend=overlay?.effects?.transition==="dissolve" ? Math.min((overlay.sourceEnd-overlay.sourceStart)/2,overlay.effects.transitionSeconds??0.18) : 0;
  const opacity=overlay && blend ? Math.max(0,Math.min(1,(time-overlay.timelineStart)/blend,(getClipTimelineEnd(overlay)-time)/blend)) : 1;
  const shots=useMemo(()=>layers.base.tracks.filter(t=>t.enabled && t.type==="video").flatMap(t=>t.clips).sort((a,b)=>a.timelineStart-b.timelineStart),[layers]);
  const index=base ? shots.indexOf(base) : -1;
  const next=index>=0 ? shots[index+1] : undefined;
  const previous=shots[index-1];
  const durationIn=base && previous?.trackId===base.trackId ? Math.min(base.effects?.transitionSeconds ?? .4,cutDuration(previous,base)) : 0;
  const durationOut=next && base?.trackId===next.trackId ? Math.min(next.effects?.transitionSeconds ?? .4,cutDuration(base,next)) : 0;
  const kind=next?.effects?.transition;
  const isDip=(value:unknown)=>value==="dipBlack" || value==="dipWhite";
  const until=next ? next.timelineStart-time : Infinity;
  const progress=durationOut ? Math.max(0,Math.min(1,1-until/durationOut)) : 0;
  const incomingDip=base && isDip(base.effects?.transition) && durationIn ? Math.max(0,1-2*(time-base.timelineStart)/durationIn) : 0;
  const dipOpacity=incomingDip || (isDip(kind) ? Math.max(0,2*progress-1) : 0);
  const dipColor=(incomingDip ? base?.effects?.transition : kind)==="dipWhite" ? "white":"black";
  const audio = layers.audio.length ? layers.audio.find(c => c.timelineStart <= time && time < getClipTimelineEnd(c)) : base;
  const media = (clip: Clip, audioOnly: boolean, volume=1) => <MediaLayer volume={volume} key={clip.id} src={getMediaStreamUrl(projectId, clip.assetId)}
    time={clip.sourceStart + time - clip.timelineStart} playing={playing} audio={audioOnly}/>;
  return <div style={{position:"absolute", inset:0, background:"black",overflow:"hidden"}}>
    {overlay && blend>0 && base && <div style={{position:"absolute",inset:0,filter:clipPictureFilter(base,time,timeline.settings.monochrome),transform:`scale(${shotZoom(base,time,timeline.settings.frameRate)})`}}>{media(base,false)}</div>}
    {picture && <div style={{position:"absolute",inset:0,opacity,transform:!overlay && kind==="slide" && progress ? `translateX(-${100*progress}%)` : undefined,filter:clipPictureFilter(picture,time,timeline.settings.monochrome)}}><div style={{position:"absolute",inset:0,transform:`scale(${shotZoom(picture,time,timeline.settings.frameRate)})`}}>{media(picture, false)}</div>
      {!!picture.effects?.vignette && <div style={{position:"absolute",inset:0,background:`radial-gradient(ellipse, transparent 18%, rgba(0,0,0,${picture.effects.vignette*.8}))`}}/>}</div>}
    {!overlay && progress>0 && next && !isDip(kind) && <div style={{position:"absolute",inset:0,
      filter:clipPictureFilter({...next,effects:next.effects && {...next.effects,fadeIn:0,fadeOut:0}},next.timelineStart,timeline.settings.monochrome),
      opacity:kind==="dissolve"?progress:1,clipPath:kind==="wipe"?`inset(0 0 0 ${100*(1-progress)}%)`:undefined,
      transform:kind==="slide"?`translateX(${100*(1-progress)}%)`:undefined}}>{media(next,false)}</div>}
    {!overlay && dipOpacity>0 && <div style={{position:"absolute",inset:0,background:dipColor,opacity:dipOpacity}}/>}
    {audio && <span>{media(audio, true,mix.dialogue)}</span>}
    {bed && <span>{media(bed,true,bedGain)}</span>}
  </div>;
}
