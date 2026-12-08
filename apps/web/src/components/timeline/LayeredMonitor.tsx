import { useEffect, useMemo, useRef } from "react";
import { findActiveVideoClipAtTime, getClipTimelineEnd, type Clip, type Timeline } from "@agentcut/shared";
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

function MediaLayer({src, time, playing, audio}: {src: string; time: number; playing: boolean; audio?: boolean}) {
  const ref = useRef<HTMLVideoElement>(null);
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
    audio: timeline.tracks.filter(t => t.type === "audio" && t.enabled).flatMap(t => t.clips)
  }), [timeline]);
  const base = findActiveVideoClipAtTime(layers.base, time)?.clip;
  const picture = findActiveVideoClipAtTime(layers.overlay, time)?.clip ?? base;
  const audio = layers.audio.length ? layers.audio.find(c => c.timelineStart <= time && time < getClipTimelineEnd(c)) : base;
  const media = (clip: Clip, audioOnly: boolean) => <MediaLayer key={clip.id} src={getMediaStreamUrl(projectId, clip.assetId)}
    time={clip.sourceStart + time - clip.timelineStart} playing={playing} audio={audioOnly}/>;
  return <div style={{position:"absolute", inset:0, background:"black", filter:timeline.settings.monochrome ? "grayscale(1)" : undefined}}>
    {picture && media(picture, false)}
    {audio && <span>{media(audio, true)}</span>}
  </div>;
}
