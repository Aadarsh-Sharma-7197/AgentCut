import { randomUUID } from "node:crypto";
import { getDB } from "../config/db.js";
import type { RenderJobDocument } from "../models/render-job.model.js";
import { executeRenderJob, cancelActiveRender } from "./render-pipeline.service.js";

/** One slot per dispatcher. Workers share MongoDB and the project media volume. */
export function startRenderDispatcher() {
  const workerId=randomUUID();
  const jobs=getDB().collection<RenderJobDocument>("render_jobs");
  let stopped=false;
  let timer:ReturnType<typeof setTimeout>;
  async function tick() {
    let heartbeat:ReturnType<typeof setInterval> | undefined;
    let jobId:string|undefined;
    try {
      const now=new Date();
      await jobs.updateMany({status:{$in:["rendering","validating"]},$or:[
        {heartbeatAt:{$lt:new Date(Date.now()-120000)}},
        {heartbeatAt:{$exists:false},updatedAt:{$lt:new Date(Date.now()-120000)}}]},
        {$set:{status:"failed",updatedAt:now,error:"The render worker stopped responding. Start a new export."}});
      if(stopped)return;
      const claimed=await jobs.findOneAndUpdate({status:"queued"},{$set:{status:"validating",workerId,claimedAt:now,heartbeatAt:now,updatedAt:now}},
        {sort:{createdAt:1},projection:{jobId:1},returnDocument:"after"});
      if(!claimed)return;
      jobId=claimed.jobId;
      heartbeat=setInterval(()=>{
        void jobs.updateOne({jobId:claimed.jobId,workerId,status:{$in:["validating","rendering"]}},
          {$set:{heartbeatAt:new Date()}}).then(result=>{
          if(!result.matchedCount)void cancelActiveRender(claimed.jobId).catch(()=>{});
        }).catch(()=>{});
      },2000);
      await executeRenderJob(claimed.jobId,workerId);
    } catch(error){
      console.error("[Render dispatcher]",error instanceof Error?error.message:"Dispatch failed");
      if(jobId)await jobs.updateOne({jobId,workerId,status:{$in:["validating","rendering"]}},
        {$set:{status:"failed",updatedAt:new Date(),error:"Worker could not complete the export."}}).catch(()=>{});
    } finally {
      clearInterval(heartbeat);
      if(!stopped)timer=setTimeout(()=>void tick(),jobId?0:500);
    }
  }
  timer=setTimeout(()=>void tick(),0);
  return ()=>{stopped=true;clearTimeout(timer);};
}
