import {fitClipEffects, type Clip} from "@agentcut/shared";

export function clipPictureFilter(clip: Clip | undefined, time: number, monochrome = false) {
  if (!clip?.effects) return monochrome ? "grayscale(1)" : undefined;
  const duration = clip.sourceEnd - clip.sourceStart;
  const effects = fitClipEffects(clip.effects,duration);
  const elapsed = time - clip.timelineStart;
  const brightness = Math.max(0,Math.min(1, effects.fadeIn ? elapsed/effects.fadeIn : 1,
    effects.fadeOut ? (duration-elapsed)/effects.fadeOut : 1));
  return `sepia(${(effects.warmth ?? 0)*.6}) contrast(${1+(effects.contrast ?? 0)*.5}) grayscale(${monochrome ? 1 : effects.monochrome}) brightness(${brightness})`;
}

export function shotZoom(clip:Clip,time:number,fps:number){
  const zoom=clip.effects?.zoom ?? 0;
  const frames=Math.max(1,Math.round((clip.sourceEnd-clip.sourceStart)*fps)-1);
  const progress=Math.min(1,Math.max(0,(time-clip.timelineStart)*fps/frames));
  return 1+.2*Math.abs(zoom)*(zoom>=0?progress:1-progress);
}
