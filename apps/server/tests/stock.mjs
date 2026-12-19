import assert from "node:assert/strict";
import {searchStock,resolveStock,safeVideo} from "../src/services/pexels.ts";
import {shotIdeas,openShotSlots} from "../../web/src/components/timeline/stock-ideas.ts";
import {motionCountFrames,motionLabelAt} from "@agentcut/shared";
const clip={assetId:"a",sourceStart:3,sourceEnd:15,timelineStart:10};
const ideas=shotIdeas({tracks:[{type:"video",clips:[clip]},{type:"video",role:"broll",clips:[clip]}]},{a:[{start:0,end:2,text:"outside"},{start:3,end:6,text:"a farmer lost his crop"},{start:11,end:14,text:"engineering students"}]});
assert.deepEqual(ideas.map(i=>i.start),[10,18]);
assert.match(ideas[0].query,/leaves/);
assert.match(ideas[1].query,/circuit/);
assert.deepEqual(openShotSlots({tracks:[],settings:{protectedRanges:[{timelineStart:11,timelineEnd:12}]}},ideas).map(s=>s.start),[18]);
assert.equal(openShotSlots({tracks:[{role:"broll",clips:[clip]}],settings:{}},ideas).length,0);
const counter={preset:"number-reveal-v1",start:10,duration:2.6,text:"15 lakh+",animation:{enterMs:250}};
assert.equal(motionLabelAt(counter,10),"0 lakh+");
assert.equal(motionLabelAt(counter,10.6),"15 lakh+");
assert.equal(motionCountFrames({...counter,text:"2026"}).length,1);
assert.equal(motionCountFrames({...counter,text:"3.5%"}).length,1);
assert.equal(safeVideo("https://videos.pexels.com.example.org/a.mp4"),false);
const original=globalThis.fetch;
let calls=0;
try{
 globalThis.fetch=async url=>{
  calls++;
  assert.equal(url.searchParams.get("orientation"),"portrait");
  return Response.json({videos:[1,1,2,3,4,5].map(id=>({id,url:"https://www.pexels.com/video/"+id,user:{name:"creator"},duration:9,video_files:[{link:"https://videos.pexels.com/video.mp4",file_type:"video/mp4",width:id===2?1920:720,height:1280}]}))});
 };
 const result=await searchStock("one","leaves","9:16","test");
 assert.deepEqual(result.map(r=>r.id),[1,3,4]);
 assert.equal(resolveStock("two",result[0].token),undefined);
 assert.equal(resolveStock("one",result[0].token).id,1);
 await searchStock("one","leaves","9:16","test");
 assert.equal(calls,1);
 console.log("Stock suggestions, cue mapping, URL filtering, ranking, cache and isolation passed");
}finally{globalThis.fetch=original}
