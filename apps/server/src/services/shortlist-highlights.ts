import type { TranscriptSegment } from "@agentcut/shared";

/** Use spoken topic cues and longer pauses to propose navigable source ranges. */
export function discoverChapters(segments:TranscriptSegment[]) {
  const chapters:{id:string;type:"chapter";start:number;end:number;matchedText:string}[]=[];
  for(const cue of segments) {
    const text=cue.text.trim();
    if(!text || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end<=cue.start)continue;
    const prior=chapters.at(-1);
    const age=prior ? cue.start-prior.start : 0;
    const topic=/^(?:next\b|finally\b|first\b|now let['’]?s\b|moving on\b|the next\b|step \w+)/i.test(text);
    if(!prior || (age>=20 && (topic || cue.start-prior.end>=2.5)) || age>=120) {
      chapters.push({id:"chapter-"+cue.id,type:"chapter",start:cue.start,end:cue.end,matchedText:text.split(/\s+/).slice(0,12).join(" ")});
    }else prior.end=Math.max(prior.end,cue.end);
  }
  return chapters;
}

export function findRepeatedTakes(segments:TranscriptSegment[]) {
  const recent: {cue:TranscriptSegment; phrases:Set<string>}[]=[];
  const matches=[];
  for (const cue of segments) {
    const words=cue.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if(words.length<5 || cue.end<=cue.start) continue;
    const phrases=new Set(words.slice(1).map((w,i)=>words[i]+" "+w));
    const prior=recent.slice().reverse().find(other=>{
      if(other.cue.end>cue.start || cue.start-other.cue.end>90) return false;
      const shared=[...phrases].filter(p=>other.phrases.has(p)).length;
      return 2*shared/(other.phrases.size+phrases.size)>=0.72;
    });
    if(prior) matches.push({first:prior.cue,second:cue});
    recent.push({cue,phrases});
    if(recent.length>8) recent.shift();
  }
  return matches;
}

/** Group consecutive speech cues into candidate excerpts, then rank their openings. */
export function shortlistHighlights(segments: TranscriptSegment[]) {
  const candidates: {id:string; type:"highlight"; start:number; end:number; matchedText:string; score:number}[] = [];
  let group: TranscriptSegment[] = [];
  function finish() {
    if (!group.length) return;
    const first = group[0], last = group[group.length-1];
    const duration = last.end-first.start;
    const words = group.map(c=>c.text.trim()).join(" ").split(/\s+/u);
    if (words.length >= 4 && duration >= 2) {
      const hook = /[?？]|\b(why|how|secret|mistake|instead|learned|surprising)\b/i.test(first.text);
      const score = (hook ? 2 : 0) + (/[.!?。！？]$/.test(last.text.trim()) ? 1 : 0) + Math.min(1,words.length/duration/3);
      candidates.push({id:"highlight-"+first.id,type:"highlight",start:first.start,end:last.end,matchedText:first.text.trim(),score});
    }
    group = [];
  }
  for (const cue of segments) {
    if (!cue.text.trim() || !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start<0 || cue.end<=cue.start) continue;
    if (group.length && (cue.start-group[group.length-1].end>2 || cue.end-group[0].start>45)) finish();
    if (cue.end-cue.start>45 || (group.length && cue.start<group[group.length-1].end)) continue;
    group.push(cue);
    if (cue.end-group[0].start>=20 && /[.!?。！？]$/.test(cue.text.trim())) finish();
  }
  finish();
  const selected: typeof candidates = [];
  for (const item of candidates.sort((a,b)=>b.score-a.score || a.start-b.start)) {
    if (selected.every(s=>item.end<=s.start || item.start>=s.end)) selected.push(item);
    if (selected.length===3) break;
  }
  return selected.map(({score,...moment})=>moment);
}
