import type {Clip} from "./types.js";

export interface SpeechRange {start:number; end:number}
export interface AudioMix {
  dialogue: number;
  music: number;
  fadeIn: number;
  fadeOut: number;
  duck: boolean;
  noiseReduction?: boolean;
  normalizeLoudness?: boolean;
  speech: {assetId:string; ranges:SpeechRange[]}[];
}
export const defaultAudioMix: AudioMix = {
  dialogue: 1,
  music: 0.3,
  fadeIn: 0,
  fadeOut: 0,
  duck: false,
  noiseReduction: false,
  normalizeLoudness: false,
  speech: []
};

export function validAudioMix(m:AudioMix) {
  return !!m && [m.dialogue,m.music].every(n => Number.isFinite(n) && n >= 0 && n <= 1) &&
    [m.fadeIn,m.fadeOut].every(n => Number.isFinite(n) && n >= 0 && n <= 10) && typeof m.duck === "boolean" &&
    (m.noiseReduction === undefined || typeof m.noiseReduction === "boolean") &&
    (m.normalizeLoudness === undefined || typeof m.normalizeLoudness === "boolean") &&
    Array.isArray(m.speech) && m.speech.every(s => s && typeof s.assetId === "string" && Array.isArray(s.ranges) &&
      s.ranges.every(r => r && Number.isFinite(r.start) && Number.isFinite(r.end) && r.start >= 0 && r.end > r.start));
}

type TimedClip = Pick<Clip,"assetId"|"timelineStart"|"sourceStart"|"sourceEnd">;
export function speechOnTimeline(mix:AudioMix, clips:TimedClip[]):SpeechRange[] {
  if (!mix.duck || !mix.dialogue) return [];
  const byAsset = new Map(mix.speech.map(s => [s.assetId,s.ranges]));
  const ranges = clips.flatMap(c => (byAsset.get(c.assetId) ?? []).flatMap(r => {
    const start = Math.max(c.sourceStart,r.start), end = Math.min(c.sourceEnd,r.end);
    return start < end ? [{start:c.timelineStart+start-c.sourceStart,end:c.timelineStart+end-c.sourceStart}] : [];
  })).sort((a,b)=>a.start-b.start);
  const merged:SpeechRange[] = [];
  for (const r of ranges) {
    const last = merged[merged.length-1];
    if (last && r.start <= last.end + .24) last.end = Math.max(last.end,r.end);
    else merged.push(r);
  }
  return merged;
}

export function duckGain(ranges:SpeechRange[], time:number) {
  let low=0, high=ranges.length;
  while (low<high) {
    const mid=Math.floor((low+high)/2);
    if (ranges[mid].end+.12 < time) low=mid+1; else high=mid;
  }
  const r=ranges[low];
  return r ? .25+.75*Math.min(1,Math.max(r.start-time,time-r.end,0)/.12) : 1;
}

export function musicFades(mix:AudioMix, duration:number) {
  const scale=Math.min(1,duration/(mix.fadeIn+mix.fadeOut || 1));
  return {fadeIn:mix.fadeIn*scale, fadeOut:mix.fadeOut*scale};
}
