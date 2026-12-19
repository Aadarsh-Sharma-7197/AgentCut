import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import type { MediaAsset, TranscriptData } from "@agentcut/shared";
import { searchCommons } from "../commons.js";
import { importGeneratedMedia } from "../import-media.js";
import { getMediaAssetById } from "../media.service.js";
import { inspectStock, reviewStock, preserveSource } from "./visual-direction.js";
import { resolveStoredFilePath } from "../../config/storage.js";

const topics: [RegExp,string[]][] = [
  [/\b(pests?|caterpillars?|infestation)\b/i, ["caterpillar","aphids"]],
  [/\bengineering students?\b/i, ["engineering students","student robotics","electronics lab"]],
  [/\b(robotics?|engineering|prototype|electronics)\b/i, ["robotics","circuit board"]],
  [/\b(farmers?|agriculture|crop[s]?)\b/i, ["agriculture","harvesting"]],
  [/\b(universit(?:y|ies)|campus(?:es)?|college)\b/i, ["university campus"]],
  [/\b(programming|coding|software)\b/i, ["programming"]],
  [/\b(solar|renewable)\b/i, ["solar panels"]],
  [/\b(cooking|recipe|chef)\b/i, ["cooking"]],
  [/\b(workout|running|training)\b/i, ["athletics"]]
];

export interface DirectedShot {
  asset: MediaAsset;
  sourceId: string;
  cueStart: number;
  cueEnd: number;
  inPoint: number;
  topic: string;
  usableSeconds?: number;
  pacing?: "quick"|"steady";
  evidence?: string;
  score?: number;
  verified?: boolean;
  alternatives?: DirectedShot[];
}

export function stockTargets(sourceId:string, tx:TranscriptData) {
  const used = new Set<string>();
  let next = 0;
  return tx.segments.flatMap(cue=>{
    // Keep the presenter visible when introducing a product or team.
    if (/\b(?:introducing|we (?:have )?(?:built|created|launched)|we are team|meet our|our product)\b/i.test(cue.text))return [];
    const terms=topics.find(([pattern])=>pattern.test(cue.text))?.[1];
    if(!terms || used.has(terms[0]) || used.size>=3 || cue.start<next || cue.end-cue.start<1.6) return [];
    used.add(terms[0]);
    next=cue.end+3;
    const anchor=cue.words?.find(w=>topics.some(([pattern,list])=>list===terms && pattern.test(w.word)) ||
      (terms[0]==="engineering students" && /\bengineering\b/i.test(w.word)));
    const cueStart=anchor && anchor.start>=cue.start && anchor.start<=cue.end-1.6
      ? Math.max(cue.start,anchor.start-0.35) : cue.start;
    return [{sourceId,cueStart,cueEnd:cue.end,terms}];
  });
}

export function candidateScore(priority:number, quality:number, title:string, verified:boolean){
  const distraction=/\b(?:interview|speech|lecture|logo|presentation|animation)\b/i.test(title)?0.25:0;
  return Math.max(0,Math.min(1,0.42-priority*0.11+0.48*quality+(verified?0.10:0)-distraction));
}

// Terms are curated queries. Never send raw dialogue to the stock provider.
export function topicFit(topic:string,title:string) {
  const words=new Set(title.toLowerCase().match(/[a-z0-9]+/g)?.map(w=>w.replace(/s$/,"")));
  if (/\b(?:interview|speech|lecture|logo|presentation|compilation|animation|timelapse)\b/i.test(title))return 0;
  if(topic==="engineering students"){
    const people=words.has("student") || words.has("pupil");
    const work=["engineering","electronic","robotic","robot","soldering","prototype"].some(w=>words.has(w));
    return people && work ? 1 : 0;
  }
  if(topic==="caterpillar"){
    if(!words.has("caterpillar") && !words.has("aphid"))return 0;
    if(/\b(?:excavator|tractor|loader|bulldozer|diesel|machinery|construction|truck)\b/i.test(title))return 0;
    return /\b(?:leaf|leaves|crop|feeding|eating|ingesting|plant)\b/i.test(title)?1:0.65;
  }
  return topic.split(" ").every(t=>words.has(t.replace(/s$/,"")))?1:0.6;
}

export async function directStock(projectId:string, sourceId:string, tx:TranscriptData, aspect:string, signal?:AbortSignal, semanticReview=false) {
  const shots:DirectedShot[]=[];
  const seen=new Set<string>();
  let imports=0;
  const source=await getMediaAssetById(projectId,sourceId);
  if(!source || source.asset.excludeFromExport || source.asset.role==="reference")return shots;
  const sourcePath=resolveStoredFilePath(projectId,source.storedFileName);
  for(const cue of stockTargets(sourceId,tx)){
    if(signal?.aborted || imports>=6) break;
    const keep=await preserveSource(sourcePath,cue.cueStart,cue.cueEnd-cue.cueStart,signal).catch(()=>true);
    if(keep)continue;
    const matches: DirectedShot[]=[];
    let attempts=0;
    const intent=cue.terms[0];
    const pool=new Map<string,{shot:Awaited<ReturnType<typeof searchCommons>>[number];term:string;fit:number}>();
    for(const term of cue.terms){
      if(signal?.aborted || imports>=6) break;
      const options=await searchCommons(projectId,term,aspect,signal).catch(()=>[]);
      for(const shot of options){
        if(seen.has(shot.page)||pool.has(shot.page)||Math.min(shot.width,shot.height)<480)continue;
        const fit=topicFit(intent,shot.author);
        if(!fit && (!semanticReview || term!=="electronics lab"))continue;
        pool.set(shot.page,{shot,term,fit});
      }
      if([...pool.values()].filter(s=>s.fit===1).length>=2)break;
    }
    const candidates=[...pool.values()].sort((a,b)=>b.fit-a.fit || b.shot.score-a.shot.score);
    for(const {shot:best,term,fit} of candidates){
      if(imports>=6 || attempts>=3 || signal?.aborted)break;
      seen.add(best.page);
      const id=new ObjectId(createHash("sha256").update(JSON.stringify([projectId,best.page,aspect])).digest("hex").slice(0,24));
      try {
        attempts++; imports++;
        await importGeneratedMedia({projectId,assetId:id,prompt:term},best.preview,false,best);
        const rec=await getMediaAssetById(projectId,id.toHexString());
        if(!rec || rec.asset.excludeFromExport || rec.asset.role!=="cutaway") continue;
        const file=resolveStoredFilePath(projectId,rec.storedFileName);
        const window=await inspectStock(file,rec.asset.duration,signal);
        if(!window || window.score<0.48 || signal?.aborted)continue;
        const review=semanticReview ? await reviewStock(file,window,intent,signal) : "local";
        if(review==="skip" || (!fit && review!=="use") || signal?.aborted)continue;
        const pacing=window.motion>22 ? "quick" : "steady";
        const evidence=review==="use" ? "Gemini visual match" :
          review==="unavailable" ? "Gemini unavailable, local frame check only" : "Local frame check";
        const verified=review==="use";
        const score=candidateScore(verified?0:cue.terms.indexOf(term),window.score,best.author,verified)*(verified?1:fit);
        if(score<0.54)continue;
        matches.push({score,verified,...cue,asset:rec.asset,inPoint:window.start,topic:intent,
          usableSeconds:window.duration,pacing,evidence:evidence+" · "+pacing+" motion"});
      } catch { /* Leave the speaker visible if a candidate cannot be decoded. */ }
    }
    matches.sort((a,b)=>b.score!-a.score!);
    if(matches.length) shots.push({...matches[0],alternatives:matches.slice(1)});
  }
  return shots;
}
