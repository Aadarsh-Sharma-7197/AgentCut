import { Router } from "express";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { getTimelineByProject, saveTimelineCAS, TimelineConcurrencyError } from "../services/timeline.service.js";
import type { Timeline } from "@agentcut/shared";

interface Version { projectId:string; revision:number; timeline:Timeline; createdAt:Date }
export const versions = () => getDB().collection<Version>("timeline_versions");
export const versionRouter = Router({mergeParams:true});

versionRouter.get<{projectId:string}>("/",async(req,res,next)=>{
  try {
    const items = await versions().find({projectId:String(req.params.projectId)},{projection:{timeline:0}})
      .sort({revision:-1}).limit(100).toArray();
    res.json({data:items});
  } catch(err){next(err);}
});
versionRouter.post<{projectId:string}>("/",async(req,res,next)=>{
  try {
    const projectId=String(req.params.projectId);
    const timeline=await getTimelineByProject(projectId);
    if (!timeline){res.status(404).json({error:"Timeline not found."});return;}
    const revision=timeline.revision ?? 1;
    if(req.body?.revision!==revision){res.status(409).json({error:"The timeline changed. Refresh before saving a version."});return;}
    await versions().updateOne({projectId,revision},{$setOnInsert:{timeline,createdAt:new Date()}},{upsert:true});
    res.sendStatus(204);
  } catch(err){next(err);}
});
versionRouter.post<{projectId:string;id:string}>("/:id/restore",async(req,res,next)=>{
  try {
    const projectId=String(req.params.projectId), expected=req.body?.revision;
    if (!ObjectId.isValid(String(req.params.id)) || !Number.isSafeInteger(expected) || expected<1){
      res.status(400).json({error:"A valid version and timeline revision are required."});return;
    }
    const version=await versions().findOne({_id:new ObjectId(String(req.params.id)),projectId});
    if(!version){res.status(404).json({error:"Version not found."});return;}
    const current=await getTimelineByProject(projectId);
    if(!current || (current.revision??1)!==expected){res.status(409).json({error:"Refresh to see the latest timeline."});return;}
    await versions().updateOne({projectId,revision:expected},{$setOnInsert:{timeline:current,createdAt:new Date()}},{upsert:true});
    const saved=await saveTimelineCAS(projectId,version.timeline,{expectedRevision:expected});
    res.json({data:saved});
  }catch(err){
    if(err instanceof TimelineConcurrencyError){res.status(409).json({error:"The timeline changed during restore. Refresh and retry."});return;}
    next(err);
  }
});
