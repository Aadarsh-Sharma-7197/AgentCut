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
  const bytes=readFileSync(filename);
  const root="/api/projects/"+projectId+"/media/uploads";
  const manifest={name,size:bytes.length,mimeType:"video/mp4",fingerprint:`long-${bytes.length}`};
  const initial=await data(root,"POST",manifest);
  const partBytes=initial.partBytes;
  async function putPart(pn){
    const presign=await data(`${root}/${initial.uploadId}/parts/${pn}/presign`,"POST",{});
    const slice=bytes.subarray((pn-1)*partBytes,Math.min(bytes.length,pn*partBytes));
    const putRes=await fetch(presign.presignedUrl,{method:"PUT",headers:presign.headers,body:slice});
    assert(putRes.ok,`Multipart PUT part ${pn} failed: ${putRes.status}`);
    await data(`${root}/${initial.uploadId}/parts/${pn}`,"POST",{size:slice.length});
  }
  await putPart(1);
  const resumed=await data(root,"POST",manifest);
  assert.equal(resumed.uploadId,initial.uploadId);
  assert.deepEqual(resumed.uploadedParts,[1]);
  for(let pn=2;pn<=initial.totalParts;pn++)await putPart(pn);
  const asset=await data(root+"/"+initial.uploadId+"/complete","POST",{});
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
