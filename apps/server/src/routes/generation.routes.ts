import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { ObjectId } from "mongodb";
import { Router, type Request } from "express";
import { getDB } from "../config/db.js";
import { resolveStoredFilePath } from "../config/storage.js";
import { inspectVideo } from "../utils/ffprobe.js";
import { toMediaAssetDTO, type MediaAssetDocument } from "../models/media.model.js";

interface Generation {
  _id:string;
  projectId:string;
  prompt:string;
  duration:number;
  start:number;
  revision:number;
  aspect:string;
  createdAt:Date;
  active:boolean;
  state:"submitting"|"queued"|"generating"|"ready"|"failed";
  statusUrl?:string;
  resultUrl?:string;
  assetId:ObjectId;
  message?:string;
}

const model="minimax/h3-max/text-to-video";
const jobs=()=>getDB().collection<Generation>("broll_generations");
const media=()=>getDB().collection<MediaAssetDocument>("media_assets");
const queueUrl=(raw:string)=>{
  const url=new URL(raw);
  if(url.origin!=="https://queue.fal.run") throw new Error("Invalid provider queue address.");
  return url;
};
function provider(url:URL,body?:object){
  return fetch(url,{method:body?"POST":"GET",headers:{Authorization:"Key "+process.env.FAL_KEY,"Content-Type":"application/json"},
    body:body ? JSON.stringify(body) : undefined,redirect:"error",signal:AbortSignal.timeout(30000)});
}
async function fail(job:Generation,message:string){
  await jobs().updateOne({_id:job._id,active:true},{$set:{state:"failed",active:false,message}});
}
async function importVideo(job:Generation,url:string){
  const existing=await media().findOne({_id:job.assetId,projectId:job.projectId});
  if(existing)return;
  const remote=new URL(url);
  if(remote.protocol!=="https:" || !remote.hostname.endsWith(".fal.media")) throw new Error("Unexpected video location.");
  const res=await fetch(remote,{redirect:"error",signal:AbortSignal.timeout(60000)});
  if(!res.ok || !res.body)throw new Error("Video download unavailable.");
  const name=randomUUID()+".mp4",file=resolveStoredFilePath(job.projectId,name);
  let keep=false;
  try {
    const handle=await fs.open(file,"wx");
    try {
      let bytes=0;
      for await(const chunk of res.body as unknown as AsyncIterable<Uint8Array>){
        bytes+=chunk.byteLength;
        if(bytes>128*1024*1024)throw new Error("Video exceeds import limit.");
        await handle.writeFile(chunk);
      }
    }finally{await handle.close();}
    const info=await inspectVideo(file);
    const doc:MediaAssetDocument={...info,_id:job.assetId,projectId:job.projectId,originalName:"B-roll - "+job.prompt.slice(0,70)+".mp4",
      storedFileName:name,mimeType:"video/mp4",createdAt:new Date()};
    const inserted=await media().updateOne({_id:job.assetId},{$setOnInsert:doc},{upsert:true});
    keep=inserted.upsertedCount===1;
  }finally{if(!keep)await fs.rm(file,{force:true});}
}
const running=new Set<string>();
async function refresh(job:Generation){
  if(!job.active || !job.statusUrl || !job.resultUrl || running.has(job._id))return;
  running.add(job._id);
  try{
    const response=await provider(queueUrl(job.statusUrl));
    if(response.status===404 || response.status===410){await fail(job,"The provider job expired.");return;}
    if(!response.ok)return;
    const status=await response.json() as {status:string;error?:unknown};
    if(status.status==="IN_PROGRESS")await jobs().updateOne({_id:job._id,active:true},{$set:{state:"generating"}});
    if(status.status!=="COMPLETED")return;
    const result=await provider(queueUrl(job.resultUrl));
    if(result.status===422 || result.status===400 || result.status===404 || status.error){await fail(job,"The provider could not generate this shot. Review the prompt and try a new take.");return;}
    if(!result.ok)return;
    const {video}=await result.json() as {video?:{url:string}};
    if(!video?.url){await fail(job,"The provider returned no video.");return;}
    await importVideo(job,video.url);
    await jobs().updateOne({_id:job._id,active:true},{$set:{active:false,state:"ready"}});
  }finally{running.delete(job._id);}
}
async function snapshot(projectId:string){
  const job=await jobs().findOne({projectId},{sort:{createdAt:-1}});
  if(!job)return null;
  if(job.state==="submitting" && Date.now()-job.createdAt.getTime()>120000){
    await fail(job,"Submission was interrupted. Check fal activity before starting another paid take.");
    return {state:"failed",message:"Submission interrupted. Check fal activity before retrying."};
  }

  const current=await jobs().findOne({_id:job._id}) ?? job;
  const asset=current.state==="ready" ? await media().findOne({_id:current.assetId,projectId}) : null;
  return {state:current.state,prompt:job.prompt,start:job.start,duration:job.duration,revision:job.revision,message:current.message,asset:asset ? toMediaAssetDTO(asset):null};
}

export async function initGenerationQueue(){
  await jobs().createIndex({projectId:1},{unique:true,partialFilterExpression:{active:true}});
  let polling=false;
  const timer=setInterval(async()=>{
    if(polling || !process.env.FAL_KEY)return;
    polling=true;
    try{
      for await(const job of jobs().find({active:true})){
        if(job.state==="submitting" && Date.now()-job.createdAt.getTime()>120000){
          await fail(job,"Submission interrupted. Check fal activity before starting another paid take.");
        }else if(Date.now()-job.createdAt.getTime()>24*3600000){
          await fail(job,"Generation expired. Check fal activity before starting another take.");
        }else{
          await refresh(job).catch(()=>{}); // Retry transient provider or storage errors on the next poll.
        }
      }
    }catch{console.warn("[B-roll] Background polling will retry.");}
    finally{polling=false;}
  },10000);
  timer.unref();
  return ()=>clearInterval(timer);
}

export const generationRouter=Router({mergeParams:true});
generationRouter.get("/",async(req:Request,res,next)=>{
  try{res.json({enabled:!!process.env.FAL_KEY,job:await snapshot(String(req.params.projectId))});}catch(e){next(e);}
});
generationRouter.post("/",async(req:Request,res,next)=>{
  const projectId=String(req.params.projectId);
  const {requestId,prompt,start,duration,aspect,revision}=req.body ?? {};
  if(!process.env.FAL_KEY){res.status(503).json({error:"Set FAL_KEY on the server to enable video generation."});return;}
  if(typeof requestId!=="string" || !/^[a-f\d-]{36}$/i.test(requestId) || typeof prompt!=="string" || !prompt.trim() || prompt.length>2000 ||
    ![3,5,8].includes(duration) || !["16:9","9:16","1:1"].includes(aspect) || !Number.isFinite(start) || start<0 || !Number.isInteger(revision) || revision<1){
    res.status(400).json({error:"Choose a valid shot, prompt, and duration."});return;
  }
  const job:Generation={_id:projectId+":"+requestId,projectId,prompt:prompt.trim(),start,duration,aspect,revision,
    assetId:new ObjectId(),state:"submitting",createdAt:new Date(),active:true};
  try{
    try{await jobs().insertOne(job);}catch(e){
      if((e as {code?:number}).code!==11000)throw e;
      if(await jobs().findOne({_id:job._id})){res.sendStatus(202);return;}
      res.status(409).json({error:"A take is already generating for this project."});return;
    }
    try{
      const response=await provider(new URL("https://queue.fal.run/"+model),{prompt:job.prompt,duration,aspect_ratio:aspect,resolution:"768P",prompt_expansion_mode:"disabled"});
      if(!response.ok)throw new Error();
      const data=await response.json() as {status_url:string;response_url:string};
      await jobs().updateOne({_id:job._id},{$set:{state:"queued",statusUrl:queueUrl(data.status_url).href,resultUrl:queueUrl(data.response_url).href}});
    }catch{
      await fail(job,"Could not confirm submission. Check the provider key, balance and fal activity before retrying.");
    }
    res.sendStatus(202);
  }catch(e){next(e);}
});
