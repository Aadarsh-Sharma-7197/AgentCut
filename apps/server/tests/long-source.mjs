import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {readFileSync,writeFileSync,appendFileSync} from "node:fs";
import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";

export async function checkLongSource({data,request,projectId,directory,ffmpeg}) {
  const name="three-hour-source.mp4";
  const filename=path.join(directory,name);
  for(const [part,seconds,speech] of [["intro",60,true],["quiet",60,false],["tail",54,false],["outro",6,true]]) {
    ffmpeg("-f","lavfi","-i","color=blue:s=96x64:r=1","-f","lavfi","-i",
      speech?"flite=text=The camera is rolling in the editing studio.:voice=slt":"anullsrc=r=16000:cl=mono",
      "-af","apad","-t",String(seconds),"-ar","16000","-ac","1","-c:a","aac","-c:v","libx264",path.join(directory,part+".mp4"));
  }
  const list=path.join(directory,"long-input.txt");
  writeFileSync(list,["intro",...Array(178).fill("quiet"),"tail","outro"].map(p=>"file '"+p+".mp4'").join("\n"));
  ffmpeg("-f","concat","-safe","1","-i",list,"-c","copy",filename);
  // A valid MP4 free-space atom makes the fixture exercise multiple upload chunks.
  const padding=Buffer.alloc(4*1024*1024);padding.writeUInt32BE(padding.length);padding.write("free",4);appendFileSync(filename,padding);
  const bytes=readFileSync(filename),chunk=4*1024*1024,parts=[];
  for(let i=0;i<bytes.length;i+=chunk)parts.push(bytes.subarray(i,i+chunk));
  const manifest={name,size:bytes.length,mime:"video/mp4",hashes:parts.map(p=>createHash("sha256").update(p).digest("hex"))};
  const root="/api/projects/"+projectId+"/media/uploads";
  const initial=await (await request(root,"POST",manifest)).json();
  async function put(i) {await request(root+"/"+initial.id+"/"+i,"PUT",parts[i]);}
  await put(0);
  const resumed=await (await request(root,"POST",manifest)).json();
  assert.equal(resumed.id,initial.id);assert.deepEqual(resumed.received,[0]);
  for(let i=1;i<parts.length;i++)await put(i);
  const asset=await data(root+"/"+initial.id+"/finish","POST",{});
  assert(Math.abs(asset.duration-10800)<1);
  const base="/api/projects/"+projectId+"/media/"+asset.id;
  async function wait(route) {
    for(let i=0;i<600;i++){
      const item=await data(base+route);
      if(item.status==="completed")return item;
      assert(!["failed","canceled"].includes(item.status),item.error);
      await delay(1000);
    }
    throw Error("Timed out waiting for "+route);
  }
  await data(base+"/audio/extract?background=1","POST",{});
  await wait("/audio");
  const started=await data(base+"/transcription?background=1","POST",{languageHint:"en",modelName:"small",device:"cpu"});
  assert(["queued","processing"].includes(started.status),"Transcription should return before it finishes: "+started.status);
  await data(base+"/scenes?background=1","POST",{});
  const [speech,scenes]=await Promise.all([wait("/transcription"),wait("/scenes")]);
  const cues=speech.transcript.segments;
  assert(cues.some(c=>c.start<10 && /studio/i.test(c.text)));
  assert(cues.some(c=>c.start>10790 && /studio/i.test(c.text)));
  assert(scenes.sceneCount>=1 && scenes.videoDuration>=10799);
  console.log("Passed resumed upload, background scene indexing and CPU transcription at both ends of a three-hour sparse source.");
}
