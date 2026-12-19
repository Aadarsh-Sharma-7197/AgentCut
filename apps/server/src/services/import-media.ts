import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { resolveStoredFilePath } from "../config/storage.js";
import { inspectVideo } from "../utils/ffprobe.js";
import { mediaObjectKey, putObjectFromFile } from "../services/object-storage.service.js";
import { prepareTimelineMedia } from "../services/picture-clip.js";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import type { MediaAssetDocument } from "../models/media.model.js";
import { commonsVideo,convertCommons,agentHeader } from "./commons.js";
import { safeVideo } from "./pexels.js";
const media=()=>getDB().collection<MediaAssetDocument>("media_assets");
export async function importGeneratedMedia(job:{assetId:ObjectId;projectId:string;prompt:string},url:string,isImage=false,stock?:{id:number;author:string;page:string;license?:string;aspect?:string}){
  const existing=await media().findOne({_id:job.assetId,projectId:job.projectId});
  if(existing)return;
  const remote=new URL(url);
  const commons=Boolean(stock?.license);
  if(stock ? !(commons?commonsVideo(url):safeVideo(url)) : remote.protocol!=="https:" || (!remote.hostname.endsWith(".fal.media") && !remote.hostname.endsWith(".fal.ai"))) throw new Error("Unexpected generated asset location.");
  const res=await fetch(remote,{headers:commons?agentHeader:undefined,redirect:"error",signal:AbortSignal.timeout(60000)});
  if(!res.ok || !res.body)throw new Error("Generated asset download unavailable.");
  if(stock && !commons && !res.headers.get("content-type")?.startsWith("video/mp4"))throw new Error("Not MP4");
  const ext=commons?(remote.pathname.endsWith(".ogv")?".ogv":".webm"):isImage ? ".png" : ".mp4";
  const name=randomUUID()+ext,rawFile=resolveStoredFilePath(job.projectId,name);
  let finalFile=rawFile;
  let keep=false;
  try {
    const handle=await fs.open(rawFile,"wx");
    try {
      let bytes=0;
      for await(const chunk of res.body as unknown as AsyncIterable<Uint8Array>){
        bytes+=chunk.byteLength;
        if(bytes>128*1024*1024)throw new Error("Generated asset exceeds import limit.");
        await handle.writeFile(chunk);
      }
    }finally{await handle.close();}
    finalFile=commons?await convertCommons(rawFile,stock!.aspect!):isImage ? await prepareTimelineMedia(rawFile) : rawFile;
    const finalName=finalFile===rawFile ? name : (finalFile.split(/[\\/]/).pop() || name);
    const info=await inspectVideo(finalFile);
    if(stock && (!info.videoCodec || info.duration<1 || info.duration>121))throw new Error("Invalid stock media");
    const s3Key=mediaObjectKey(job.projectId,finalName);
    await putObjectFromFile(s3Key,finalFile,"video/mp4");
    const doc:MediaAssetDocument={...info,_id:job.assetId,projectId:job.projectId,originalName:(isImage?"Generated image - ":"B-roll - ")+job.prompt.slice(0,65)+".mp4",
      ...(stock ? {role:"cutaway" as const,originalName:(commons?"Commons · ":"Pexels "+stock.id+" · ")+stock.author.slice(0,90)+".mp4",
        stockSource:{provider:commons?"Commons":"Pexels",license:stock.license,id:stock.id,author:stock.author,page:stock.page}} : {}),
      storedFileName:finalName,s3Key,mimeType:"video/mp4",createdAt:new Date()};
    const inserted=await media().updateOne({_id:job.assetId},{$setOnInsert:doc},{upsert:true});
    keep=inserted.upsertedCount===1;
  }finally{
    if(!keep){
      await fs.rm(rawFile,{force:true}).catch(()=>{});
      if(finalFile!==rawFile)await fs.rm(finalFile,{force:true}).catch(()=>{});
    }
  }
}
