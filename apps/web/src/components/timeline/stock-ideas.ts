import type {Timeline, TranscriptSegment} from "@agentcut/shared";

const themes:[RegExp,string][]=[
 [/\b(pest|crop|caterpillar|crops|pests)\b/i,"farmer inspecting damaged leaves"],
 [/\b(robot|engineering|prototype|electronics)\b/i,"hands assembling circuit board"],
 [/\b(funding|investment|investors|finance)\b/i,"team reviewing project budget"],
 [/\b(campus|campuses|universities|college)\b/i,"university students walking on campus"],
 [/\b(farmers?|agriculture)\b/i,"farmer walking through field"],
 [/\b(software|coding|programming)\b/i,"developer typing code"],
 [/\b(recipe|cooking|kitchen)\b/i,"chef preparing ingredients"],
 [/\b(workout|gym|training)\b/i,"athlete strength training"]
];
export function shotIdeas(timeline:Timeline,transcripts:Record<string,TranscriptSegment[]>){
 const ideas:{start:number;duration:number;query:string;text:string}[]=[];
 for(const track of timeline.tracks){
  if(track.type!=="video"||track.role||track.enabled===false)continue;
  for(const clip of track.clips)for(const cue of transcripts[clip.assetId]??[]){
   const from=Math.max(cue.start,clip.sourceStart),to=Math.min(cue.end,clip.sourceEnd);
   if(to-from<1)continue;
   const query=themes.find(([re])=>re.test(cue.text))?.[1];
   const duration=Math.min(3,to-from),start=clip.timelineStart+from-clip.sourceStart+(to-from-duration)/2;
   ideas.push({start,duration,query:query??"",text:cue.text});
  }
 }
 return ideas.sort((a,b)=>a.start-b.start);
}

export function openShotSlots(timeline:Timeline, ideas:ReturnType<typeof shotIdeas>) {
 const used=new Set<string>();
 const occupied=timeline.tracks.filter(t=>t.role==="broll").flatMap(t=>t.clips);
 let next=0;
 return ideas.flatMap((idea,index)=>{
  const {start,duration,query}=idea;
  const end=start+duration;
  if(!query||used.size>=3||used.has(query)||start<next||
    occupied.some(c=>start<c.timelineStart+c.sourceEnd-c.sourceStart&&end>c.timelineStart)||
    timeline.settings.protectedRanges?.some(r=>start<r.timelineEnd&&end>r.timelineStart))return [];
  used.add(query);
  next=end+2;
  return [{...idea,index}];
 });
}
