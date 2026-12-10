import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import type { TranscriptSegment } from "@agentcut/shared";
import { getFFprobePath } from "../utils/ffprobe.js";
import { getFFmpegPath } from "../utils/ffmpeg.js";

/** Count dominant 20 ms speech frames per cue. Mixed or quiet cues remain unlabeled. */
export async function suggestMicLabels(file:string, cues:TranscriptSegment[], signal:AbortSignal) {
  const {stdout}=await promisify(execFile)(getFFprobePath(),["-v","error","-select_streams","a:0",
    "-show_entries","stream=channels","-of","csv=p=0",file],{signal,timeout:20000,windowsHide:true});
  if(Number(stdout.trim())!==2)return {stereo:false,labels:[]};
  const labels:{segmentId:number;speaker:string}[]=[];
  if(!cues.length)return {stereo:true,labels};
  const proc=spawn(getFFmpegPath(),["-nostdin","-v","error","-i",file,"-map","0:a:0","-vn",
    "-ar","8000","-ac","2","-f","s16le","pipe:1"],{signal,stdio:["ignore","pipe","ignore"],windowsHide:true});
  const closed=once(proc,"close");
  void closed.catch(()=>{});
  let carry=Buffer.alloc(0),frame=0,index=0,left=0,right=0,active=0;
  function finish() {
    if(active>=5 && Math.max(left,right)>=active*.85)labels.push({segmentId:cues[index].id,speaker:left>right?"Left mic":"Right mic"});
    index++;left=0;right=0;active=0;
  }
  try {
    for await(const chunk of proc.stdout) {
      const buffer=carry.length?Buffer.concat([carry,chunk]):chunk as Buffer;
      let pos=0;
      for(;pos+640<=buffer.length;pos+=640,frame++){
        const time=(frame+.5)/50;
        while(index<cues.length && time>=cues[index].end)finish();
        if(index===cues.length || time<cues[index].start)continue;
        let l=0,r=0;
        for(let i=pos;i<pos+640;i+=4){l+=buffer.readInt16LE(i)**2;r+=buffer.readInt16LE(i+2)**2;}
        if(Math.max(l,r)<160*100**2)continue;
        active++;
        if(l>r*6.3)left++;
        if(r>l*6.3)right++;
      }
      carry=Buffer.from(buffer.subarray(pos));
    }
    const [code]=await closed;
    if(code!==0)throw Error("Could not decode microphone channels.");
    if(index<cues.length)finish();
    return {stereo:true,labels};
  } finally {if(proc.exitCode===null && !proc.killed)proc.kill();}
}
