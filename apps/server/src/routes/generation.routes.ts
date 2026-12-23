import {importGeneratedMedia} from "../services/import-media.js";
import {searchCommons,resolveCommons} from "../services/commons.js";
import { ObjectId } from "mongodb";
import { Router, type Request } from "express";
import { getDB } from "../config/db.js";
import { toMediaAssetDTO, type MediaAssetDocument } from "../models/media.model.js";

interface Generation {
  _id:string;
  projectId:string;
  prompt:string;
  mediaType?:"video"|"image";
  estimatedCostUsd?:number;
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

const videoModel="minimax/h3-max/text-to-video";
const imageModel="fal-ai/flux/schnell";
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
    const payload=await result.json() as {video?:{url:string};images?:Array<{url:string}>};
    const isImage=job.mediaType==="image";
    const assetUrl=isImage ? payload.images?.[0]?.url : payload.video?.url;
    if(!assetUrl){await fail(job,"The provider returned no generated asset.");return;}
    await importGeneratedMedia(job,assetUrl,isImage);
    await jobs().updateOne({_id:job._id,active:true},{$set:{active:false,state:"ready"}});
  }finally{running.delete(job._id);}
}
async function snapshot(projectId:string){
  const job=await jobs().findOne({projectId},{sort:{createdAt:-1}});
  if(!job)return null;
  if(job.state==="submitting" && Date.now()-job.createdAt.getTime()>120000){
    await fail(job,"Submission was interrupted. Check fal activity before starting another paid take.");
    return {state:"failed",mediaType:job.mediaType??"video",estimatedCostUsd:job.estimatedCostUsd,message:"Submission interrupted. Check fal activity before retrying."};
  }

  const current=await jobs().findOne({_id:job._id}) ?? job;
  const asset=current.state==="ready" ? await media().findOne({_id:current.assetId,projectId}) : null;
  return {state:current.state,mediaType:job.mediaType??"video",estimatedCostUsd:job.estimatedCostUsd,prompt:job.prompt,start:job.start,duration:job.duration,revision:job.revision,message:current.message,asset:asset ? toMediaAssetDTO(asset):null};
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
  const {requestId,prompt,start,duration,aspect,revision,mediaType:rawType,approved}=req.body ?? {};
  const mediaType: "video" | "image" = rawType === "image" ? "image" : "video";
  if(!process.env.FAL_KEY){res.status(503).json({error:"Set FAL_KEY on the server to enable hosted image/video generation."});return;}
  if(approved !== true){res.status(400).json({error:"Explicit paid generation approval (approved: true) is required."});return;}
  if(typeof requestId!=="string" || !/^[a-f\d-]{36}$/i.test(requestId) || typeof prompt!=="string" || !prompt.trim() || prompt.length>2000 ||
    (mediaType==="video" && ![3,5,8].includes(duration)) || !["16:9","9:16","1:1"].includes(aspect) || !Number.isFinite(start) || start<0 || !Number.isInteger(revision) || revision<1){
    res.status(400).json({error:"Choose a valid shot, prompt, and duration."});return;
  }
  const actualDuration = mediaType==="image" ? 8 : duration;
  const estimatedCostUsd = mediaType==="image" ? 0.03 : Number((actualDuration * 0.08).toFixed(2));
  const job:Generation={_id:projectId+":"+requestId,projectId,prompt:prompt.trim(),mediaType,estimatedCostUsd,start,duration:actualDuration,aspect,revision,
    assetId:new ObjectId(),state:"submitting",createdAt:new Date(),active:true};
  try{
    try{await jobs().insertOne(job);}catch(e){
      if((e as {code?:number}).code!==11000)throw e;
      if(await jobs().findOne({_id:job._id})){res.sendStatus(202);return;}
      res.status(409).json({error:"A generation job is already running for this project."});return;
    }
    try{
      const endpointUrl = mediaType==="image" ? imageModel : videoModel;
      const bodyPayload = mediaType==="image"
        ? {prompt:job.prompt,image_size:aspect==="9:16"?"portrait_16_9":aspect==="1:1"?"square_hd":"landscape_16_9"}
        : {prompt:job.prompt,duration,aspect_ratio:aspect,resolution:"768P",prompt_expansion_mode:"disabled"};
      const response=await provider(new URL("https://queue.fal.run/"+endpointUrl),bodyPayload);
      if(!response.ok)throw new Error();
      const data=await response.json() as {status_url:string;response_url:string};
      await jobs().updateOne({_id:job._id},{$set:{state:"queued",statusUrl:queueUrl(data.status_url).href,resultUrl:queueUrl(data.response_url).href}});
    }catch{
      await fail(job,"Could not confirm submission. Check the provider key, balance and fal activity before retrying.");
    }
    res.sendStatus(202);
  }catch(e){next(e);}
});
import { searchStock,resolveStock } from "../services/pexels.js";
generationRouter.get("/stock",(_req,res)=>{res.json({enabled:Boolean(process.env.PEXELS_API_KEY?.trim())});});
generationRouter.post("/stock/search",async(req:Request,res)=>{
  const key=process.env.PEXELS_API_KEY?.trim();
  if(!key && req.body?.provider!=="commons"){res.status(503).json({error:"Pexels is not connected."});return;}
  const {query,aspect}=req.body??{};
  if(typeof query!=="string"||!query.trim()||query.length>90||!["9:16","16:9","1:1"].includes(aspect)){
    res.status(400).json({error:"Choose an aspect and a short search phrase."});return;
  }
  try{res.json({shots:req.body.provider==="commons"?await searchCommons(String(req.params.projectId),query.trim(),aspect):await searchStock(String(req.params.projectId),query.trim(),aspect,key!)});}
  catch(e){
    if(req.body.provider==="commons"){res.status(503).json({error:"Commons is busy. Retry in a moment."});return;}
    const reason=e instanceof Error?e.message:"";
    res.status(reason==="limit"?429:502).json({error:reason==="limit"?"Pexels search limit reached. Try again later.":reason==="key"?"Pexels rejected the server key.":"Pexels unavailable. Retry or import a local clip."});
  }
});
generationRouter.post("/stock/import",async(req:Request,res)=>{
  const projectId=String(req.params.projectId);
  const shot=resolveCommons(projectId,req.body?.token)??(process.env.PEXELS_API_KEY?.trim()?resolveStock(projectId,req.body?.token):undefined);
  if(!shot){res.status(410).json({error:"Search again to refresh this clip."});return;}
  try{
    const assetId=new ObjectId(shot.token.replaceAll("-","").slice(0,24));
    await importGeneratedMedia({projectId,assetId,prompt:shot.author},shot.preview,false,shot);
    const asset=await media().findOne({_id:assetId,projectId});
    if(!asset)throw new Error();
    res.json({asset:toMediaAssetDTO(asset)});
  }catch{res.status(502).json({error:"Could not import this MP4. Choose another clip or retry."});}
});
