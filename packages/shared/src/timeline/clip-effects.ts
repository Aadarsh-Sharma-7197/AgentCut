import type { CutTransition, ClipEffects, Timeline } from "./types.js";

export const neutralClipEffects: ClipEffects = {monochrome:0, fadeIn:0, fadeOut:0};

export const transitions: Record<CutTransition,string> = {
  cut:"Hard cut", dissolve:"Cross dissolve", wipe:"Wipe left", slide:"Slide left", dipBlack:"Dip to black", dipWhite:"Dip to white"
};

type Shot = {sourceStart:number;sourceEnd:number;timelineStart:number;effects?:ClipEffects};
export function cutDuration(previous:Shot | undefined, incoming:Shot, kind=incoming.effects?.transition ?? "cut") {
  if (!previous || kind==="cut") return 0;
  const length=previous.sourceEnd-previous.sourceStart;
  if (Math.abs(previous.timelineStart+length-incoming.timelineStart)>.001) return 0;
  const dip=kind==="dipBlack" || kind==="dipWhite";
  return Math.min(2,dip ? Math.min(length,incoming.sourceEnd-incoming.sourceStart) : Math.min(length,incoming.sourceStart));
}

export function validClipEffects(value: ClipEffects): boolean {
  return !!value && (value.zoom===undefined || (Number.isFinite(value.zoom) && Math.abs(value.zoom)<=1)) && [value.warmth,value.contrast,value.vignette].every(n=>n===undefined || (Number.isFinite(n) && n>=0 && n<=1)) &&
    (value.transition===undefined || Object.hasOwn(transitions,value.transition)) &&
    (value.transitionSeconds===undefined || (Number.isFinite(value.transitionSeconds) && value.transitionSeconds>=0 && value.transitionSeconds<=2)) && Number.isFinite(value.monochrome) && value.monochrome >= 0 && value.monochrome <= 1 &&
    [value.fadeIn,value.fadeOut].every(n => Number.isFinite(n) && n >= 0 && n <= 10);
}

// Trims shorten the fades proportionally if they no longer fit the shot.
export function fitClipEffects(value: ClipEffects, duration: number): ClipEffects {
  const scale = Math.min(1, duration / (value.fadeIn + value.fadeOut || 1));
  return {...value, fadeIn:value.fadeIn * scale, fadeOut:value.fadeOut * scale};
}

export function setClipEffects(timeline: Timeline, clipId: string, change: Partial<ClipEffects>): Timeline {
  const target = timeline.tracks.find(t => t.type === "video" && t.clips.some(c => c.id === clipId));
  if (!target) throw new Error("Select a video clip to apply effects.");
  const tracks = timeline.tracks.map(t => t !== target ? t : {...t, clips:t.clips.map(c => {
    if (c.id !== clipId) return c;
    const effects = {...neutralClipEffects,...c.effects,...change};
    if (!validClipEffects(effects)) throw new Error("Use a monochrome strength from 0 to 1 and fades from 0 to 10 seconds.");
    return {...c,effects};
  })});
  return {...timeline,tracks};
}
