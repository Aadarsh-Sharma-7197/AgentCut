import express, { Router } from "express";
import { Binary, ObjectId } from "mongodb";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { getDB } from "../config/db.js";
import { getMaxUploadSizeBytes, resolveStoredFilePath, SUPPORTED_EXTENSIONS } from "../config/storage.js";
import { inspectVideo } from "../utils/ffprobe.js";
import { prepareTimelineMedia } from "../services/picture-clip.js";
import { getMediaAssetById } from "../services/media.service.js";
import { toMediaAssetDTO, type MediaAssetDocument } from "../models/media.model.js";

const chunkBytes = 4 * 1024 * 1024;
const expires = () => new Date(Date.now() + 7 * 86400000);
const hash = (value:Buffer|string) => createHash("sha256").update(value).digest("hex");
interface Upload { _id:string; projectId:string; name:string; size:number; hashes:string[]; mime:string; expires:Date }
interface Chunk { _id:string; upload:string; index:number; data:Binary; expires:Date }
const uploads = () => getDB().collection<Upload>("media_uploads");
const chunks = () => getDB().collection<Chunk>("media_upload_chunks");
export async function initUploadIndexes(){
  await Promise.all([uploads().createIndex({expires:1},{expireAfterSeconds:0}),chunks().createIndex({expires:1},{expireAfterSeconds:0}),chunks().createIndex({upload:1})]);
}
export const uploadRouter=Router({mergeParams:true});
type Scope={projectId:string;id:string;index:string};
uploadRouter.post<Scope>("/",async(req,res,next)=>{
  try {
    const {name,size,hashes,mime}=req.body??{};
    if(typeof name!=="string" || name.length>255 || !SUPPORTED_EXTENSIONS.some(ext=>ext===path.extname(name).toLowerCase()) ||
       !Number.isSafeInteger(size)||size<=0||size>getMaxUploadSizeBytes()||!Array.isArray(hashes)||hashes.length!==Math.ceil(size/chunkBytes)||
       !hashes.every(h=>typeof h==="string" && /^[a-f0-9]{64}$/.test(h))){
      res.status(400).json({error:"Invalid recording, file size or chunk manifest."});return;
    }
    const projectId=req.params.projectId;
    const id=hash(JSON.stringify([projectId,name,size,hashes]));
    const existing=await getMediaAssetById(projectId,id.slice(0,24));
    if(existing){res.json({asset:existing.asset});return;}
    await uploads().updateOne({_id:id},{$setOnInsert:{projectId,name,size,hashes,mime:typeof mime==="string"?mime.slice(0,100):"video/mp4"},$set:{expires:expires()}},{upsert:true});
    const received=await chunks().distinct("index",{upload:id});
    res.json({id,received});
  }catch(err){next(err);}
});
uploadRouter.put<Scope>("/:id/:index",express.raw({type:"application/octet-stream",limit:chunkBytes}),async(req,res,next)=>{
  try {
    const {_id,projectId}={_id:req.params.id,projectId:req.params.projectId};
    const upload=await uploads().findOne({_id,projectId,expires:{$gt:new Date()}});
    if(!upload){res.status(404).json({error:"Upload expired. Reselect the recording."});return;}
    const i=Number(req.params.index), bytes=req.body;
    if(!Number.isInteger(i)||i<0||i>=upload.hashes.length||!Buffer.isBuffer(bytes)||bytes.length!==Math.min(chunkBytes,upload.size-i*chunkBytes)||hash(bytes)!==upload.hashes[i]){
      res.status(400).json({error:"Chunk does not match its manifest."});return;
    }
    await chunks().updateOne({_id:_id+"."+i},{$setOnInsert:{upload:_id,index:i,data:new Binary(bytes)},$set:{expires:expires()}},{upsert:true});
    res.sendStatus(204);
  }catch(err){next(err);}
});
uploadRouter.post<Scope>("/:id/finish",async(req,res,next)=>{
  let staged:string|undefined;
  try {
    const {id,projectId}=req.params;
    if(!/^[a-f0-9]{64}$/.test(id)){res.sendStatus(400);return;}
    const existing=await getMediaAssetById(projectId,id.slice(0,24));
    if(existing){res.json({data:existing.asset});return;}
    const upload=await uploads().findOne({_id:id,projectId,expires:{$gt:new Date()}});
    if(!upload){res.status(404).json({error:"Upload expired. Reselect the recording."});return;}
    let storedFileName=randomUUID()+path.extname(upload.name).toLowerCase();
    staged=resolveStoredFilePath(projectId,storedFileName);
    const file=await fs.open(staged,"wx");
    try {
      for(let i=0;i<upload.hashes.length;i++){
        const part=await chunks().findOne({_id:id+"."+i});
        if(!part){res.status(409).json({error:"A chunk is missing. Reselect the recording to resume."});return;}
        await file.writeFile(part.data.buffer);
      }
    }finally{await file.close();}
    let info;
    const originalPath=staged;
    try{staged=await prepareTimelineMedia(staged);storedFileName=path.basename(staged);info=await inspectVideo(staged,true);}catch{res.status(400).json({error:"Could not read this media file."});return;}
    const doc=await getDB().collection<MediaAssetDocument>("media_assets").findOneAndUpdate(
      {_id:new ObjectId(id.slice(0,24)),projectId},{$setOnInsert:{
        originalName:upload.name,storedFileName,fileSize:info.fileSize || upload.size,mimeType:originalPath===staged ? upload.mime : "video/mp4",
        duration:info.duration,width:info.width,height:info.height,frameRate:info.frameRate,videoCodec:info.videoCodec,audioCodec:info.audioCodec,format:info.format,createdAt:new Date()
      }},{upsert:true,returnDocument:"after"});
    if(!doc)throw Error("Media registration failed.");
    if(doc.storedFileName===storedFileName)staged=undefined;
    await chunks().deleteMany({upload:id});
    await uploads().deleteOne({_id:id});
    res.status(201).json({data:toMediaAssetDTO(doc)});
  }catch(err){next(err);}finally{if(staged)await fs.rm(staged,{force:true}).catch(()=>{});}
});
