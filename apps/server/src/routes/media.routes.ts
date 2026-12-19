import { Router, Request, Response, NextFunction } from "express";
import { uploadRouter } from "./upload.routes.js";
import multer from "multer";
import { isMediaAssetRole, MEDIA_ASSET_ROLES } from "@agentcut/shared";
import { getMediaAssetById, updateMediaAssetRole } from "../services/media.service.js";
import { resolveStoredFilePath } from "../config/storage.js";
import {
  ObjectStorageConfigurationError,
  createPresignedGetUrl,
  ensureLocalObject,
  mediaObjectKey
} from "../services/object-storage.service.js";
import { extractVisual } from "../services/picture-clip.js";
import { suggestMicLabels } from "../services/speaker-channels.js";
import { getTranscriptionWithTranscript } from "../services/transcription.service.js";
import { discoverChapters, findRepeatedTakes, shortlistHighlights } from "../services/shortlist-highlights.js";
import { analyzeReferenceStyle } from "../services/reference-style.js";
import { cancelBeatDetection, getBeatMap, requestBeatDetection } from "../services/beat-map.service.js";
import {
  getSpeakerDiarization,
  requestSpeakerDiarization,
  updateSpeakerOverrides
} from "../services/speaker-diarization.service.js";
import { enqueueMediaAnalysisJob } from "../queues/bullmq.service.js";
import { RedisConfigurationError } from "../config/redis.js";
import {
  uploadMiddleware,
  uploadMediaHandler,
  getMediaListHandler,
  getMediaAssetHandler,
  streamMediaHandler,
  requestAudioExtractionHandler,
  getAudioExtractionHandler,
  streamAudioExtractionHandler,
  detectSilenceHandler,
  getSilenceDetectionHandler,
  requestTranscriptionHandler,
  getTranscriptionHandler,
  cancelTranscriptionHandler,
  requestSceneDetectionHandler,
  getSceneDetectionHandler,
  cancelSceneDetectionHandler,
  getSceneFrameHandler,
  getMediaIntelligenceHandler,
  getMediaIntelligenceTimelineHandler,
  searchAssetSpeechHandler,
  searchAssetSilenceHandler,
  searchAssetScenesHandler,
  searchAssetUnifiedHandler
} from "../controllers/media.controller.js";

export const mediaRouter = Router({ mergeParams: true });

// Custom wrapper to cleanly catch multer validation errors (size limit, unsupported extension) as 400 Bad Request
function handleUpload(req: Request, res: Response, next: NextFunction) {
  uploadMiddleware.single("file")(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({ error: "File exceeds the maximum upload size limit." });
      }
      return res.status(400).json({ error: err.message });
    } else if (err instanceof Error) {
      return res.status(400).json({ error: err.message });
    }
    next();
  });
}

mediaRouter.use("/uploads",uploadRouter);
mediaRouter.post("/", handleUpload, uploadMediaHandler);
mediaRouter.get("/", getMediaListHandler);
mediaRouter.get("/:assetId", getMediaAssetHandler);
mediaRouter.get("/:assetId/stream", streamMediaHandler);
mediaRouter.get<{projectId:string;assetId:string}>("/:assetId/presign",async(req,res,next)=>{
  try {
    const source=await getMediaAssetById(req.params.projectId,req.params.assetId);
    if(!source){res.status(404).json({error:"Media asset not found in this project."});return;}
    const key=source.s3Key ?? mediaObjectKey(req.params.projectId,source.storedFileName);
    const presignedUrl=await createPresignedGetUrl({key,expiresInSeconds:3600});
    res.json({data:{presignedUrl,s3Key:key,expiresIn:3600}});
  } catch(error){
    if(error instanceof ObjectStorageConfigurationError){res.status(503).json({error:error.message});return;}
    next(error);
  }
});
mediaRouter.post<{projectId:string;assetId:string}>("/:assetId/visual",async(req,res,next)=>{
  try {
    const {format,start,end}=req.body ?? {};
    const source=await getMediaAssetById(req.params.projectId,req.params.assetId);
    if (!source?.asset.width) {res.status(404).json({error:"Choose a video in this project."});return;}
    if (!["png","gif"].includes(format) || !Number.isFinite(start) || start<0 || start>=source.asset.duration ||
       (format==="gif" && (!Number.isFinite(end) || end-start<0.1 || end-start>8.001 || end>source.asset.duration))) {
      res.status(400).json({error:"Choose a frame inside the source or a GIF range between 0.1 and 8 seconds."});return;
    }
    const file=await ensureLocalObject(source.s3Key ?? mediaObjectKey(req.params.projectId,source.storedFileName),resolveStoredFilePath(req.params.projectId,source.storedFileName));
    try {
      const image=await extractVisual(file,format,start,format==="gif"?end-start:0);
      res.type(format==="png"?"image/png":"image/gif").send(image);
    } catch {res.status(422).json({error:"Could not extract the picture. Try an earlier frame or a shorter range."});}
  } catch(error){next(error);}
});
mediaRouter.get<{projectId:string;assetId:string}>("/:assetId/highlights",async(req,res,next)=>{
  try {
    const result = await getTranscriptionWithTranscript(req.params.projectId,req.params.assetId);
    if (!result?.transcript) {res.status(422).json({error:"Transcribe this source to find highlights."});return;}
    const matches = shortlistHighlights(result.transcript.segments);
    res.json({data:{matches,totalMatches:matches.length}});
  } catch(error) {next(error);}
});

// Audio extraction routes
mediaRouter.post<{projectId:string;assetId:string}>("/:assetId/mic-labels",async(req,res,next)=>{
  const controller=new AbortController();
  res.once("close",()=>controller.abort());
  try {
    const {projectId,assetId}=req.params;
    const source=await getMediaAssetById(projectId,assetId);
    if(!source){res.status(404).json({error:"Source not found."});return;}
    const analysis=await getTranscriptionWithTranscript(projectId,assetId);
    if(!analysis?.transcript){res.status(422).json({error:"Transcribe this source first."});return;}
    const localPath=await ensureLocalObject(source.s3Key ?? mediaObjectKey(projectId,source.storedFileName),resolveStoredFilePath(projectId,source.storedFileName));
    const result=await suggestMicLabels(localPath,analysis.transcript.segments,controller.signal);
    if(!controller.signal.aborted)res.json({data:result});
  } catch(error){if(!controller.signal.aborted)next(error);}
});
mediaRouter.post<{projectId:string;assetId:string}>("/:assetId/speakers",async(req,res,next)=>{
  try {
    const {projectId,assetId}=req.params;
    const source=await getMediaAssetById(projectId,assetId);
    if(!source){res.status(404).json({error:"Source not found."});return;}
    if(req.query.background==="1"){
      await enqueueMediaAnalysisJob({kind:"speakers",projectId,assetId});
      const existing=await getSpeakerDiarization(projectId,assetId);
      res.status(202).json({data:existing ?? {projectId,assetId,status:"queued",mode:"mono_mixed",speakerCount:0,speakers:[],segments:[]}});
      return;
    }
    const result=await requestSpeakerDiarization(projectId,assetId);
    res.status(200).json({data:result});
  } catch(error){
    if(error instanceof RedisConfigurationError){res.status(503).json({error:error.message});return;}
    const msg=error instanceof Error?error.message:"Speaker diarization failed.";
    if(msg.includes("before running")){res.status(400).json({error:msg});return;}
    next(error);
  }
});
mediaRouter.get<{projectId:string;assetId:string}>("/:assetId/speakers",async(req,res,next)=>{
  try {
    const data=await getSpeakerDiarization(req.params.projectId,req.params.assetId);
    if(!data){res.status(404).json({error:"Speaker diarization has not been run for this asset."});return;}
    res.json({data});
  } catch(error){next(error);}
});
mediaRouter.patch<{projectId:string;assetId:string}>("/:assetId/speakers",async(req,res,next)=>{
  try {
    const overrides=req.body?.overrides;
    if(!Array.isArray(overrides) || !overrides.every((o:unknown)=>Boolean(o && typeof o==="object" && typeof (o as {segmentId?:unknown}).segmentId==="number" && typeof (o as {speaker?:unknown}).speaker==="string"))){
      res.status(400).json({error:"overrides must be an array of { segmentId, speaker }."});return;
    }
    const updated=await updateSpeakerOverrides(req.params.projectId,req.params.assetId,overrides);
    if(!updated){res.status(404).json({error:"Completed speaker diarization not found."});return;}
    res.json({data:updated});
  } catch(error){next(error);}
});
mediaRouter.get<{projectId:string;assetId:string}>("/:assetId/reference-style",async(req,res,next)=>{
  try {
    const style=await analyzeReferenceStyle(req.params.projectId,req.params.assetId);
    res.json({data:style});
  } catch(error){
    const msg=error instanceof Error?error.message:"Could not analyze reference style.";
    if(msg.includes("not found")){res.status(404).json({error:msg});return;}
    if(msg.includes("before analyzing") || msg.includes("No measurable")){res.status(422).json({error:msg});return;}
    next(error);
  }
});
mediaRouter.patch<{projectId:string;assetId:string}>("/:assetId/role", async (req, res, next) => {
  try {
    const { projectId, assetId } = req.params;
    const role = req.body?.role;
    if (!isMediaAssetRole(role)) {
      res.status(400).json({ error: `Role must be one of: ${MEDIA_ASSET_ROLES.join(", ")}.` });
      return;
    }
    const updated = await updateMediaAssetRole(projectId, assetId, role);
    if (!updated) {
      res.status(404).json({ error: "Media asset not found in this project." });
      return;
    }
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});
mediaRouter.get<{projectId:string;assetId:string}>("/:assetId/chapters",async(req,res,next)=>{
  try {
    const result=await getTranscriptionWithTranscript(req.params.projectId,req.params.assetId);
    if(!result?.transcript){res.status(422).json({error:"Transcribe this source first."});return;}
    const items=discoverChapters(result.transcript.segments);
    const offset=Math.max(0,Number(req.query.offset)||0);
    res.json({data:{matches:items.slice(offset,offset+6),totalMatches:items.length}});
  } catch(error){next(error);}
});
mediaRouter.get<{projectId:string;assetId:string}>("/:assetId/repeated-takes",async(req,res,next)=>{
  try {
    const result=await getTranscriptionWithTranscript(req.params.projectId,req.params.assetId);
    if(!result?.transcript){res.status(422).json({error:"Transcribe this source first."});return;}
    res.json({data:findRepeatedTakes(result.transcript.segments).map(pair=>[pair.first,pair.second].map(c=>({start:c.start,end:c.end,text:c.text})))});
  } catch(error){next(error);}
});
mediaRouter.post("/:assetId/extract-audio", requestAudioExtractionHandler);
mediaRouter.post("/:assetId/audio/extract", requestAudioExtractionHandler);
mediaRouter.post("/:assetId/audio", requestAudioExtractionHandler);
mediaRouter.get("/:assetId/audio", getAudioExtractionHandler);
mediaRouter.get("/:assetId/audio/stream", streamAudioExtractionHandler);

// Silence detection routes
mediaRouter.post("/:assetId/silence/detect", detectSilenceHandler);
mediaRouter.post("/:assetId/silence", detectSilenceHandler);
mediaRouter.post("/:assetId/detect-silence", detectSilenceHandler);
mediaRouter.get("/:assetId/silence", getSilenceDetectionHandler);
mediaRouter.get("/:assetId/silence/status", getSilenceDetectionHandler);

// Multilingual transcription routes
mediaRouter.post("/:assetId/transcription", requestTranscriptionHandler);
mediaRouter.post("/:assetId/transcribe", requestTranscriptionHandler);
mediaRouter.get("/:assetId/transcription", getTranscriptionHandler);
mediaRouter.get("/:assetId/transcription/:transcriptionId", getTranscriptionHandler);
mediaRouter.post("/:assetId/transcription/cancel", cancelTranscriptionHandler);
mediaRouter.post("/:assetId/transcription/:transcriptionId/cancel", cancelTranscriptionHandler);

// Scene detection routes
mediaRouter.post("/:assetId/scenes", requestSceneDetectionHandler);
mediaRouter.post("/:assetId/scenes/detect", requestSceneDetectionHandler);
mediaRouter.post("/:assetId/detect-scenes", requestSceneDetectionHandler);
mediaRouter.get("/:assetId/scenes", getSceneDetectionHandler);
mediaRouter.get("/:assetId/scenes/analyses/:analysisId", getSceneDetectionHandler);
mediaRouter.post("/:assetId/scenes/cancel", cancelSceneDetectionHandler);
mediaRouter.get("/:assetId/scenes/analyses/:analysisId/frames/:sceneId", getSceneFrameHandler);
mediaRouter.get("/:assetId/scenes/frames/:sceneId", getSceneFrameHandler);

// Unified Media Intelligence routes (Step 5.5)
mediaRouter.get("/:assetId/intelligence", getMediaIntelligenceHandler);
mediaRouter.get("/:assetId/intelligence/timeline", getMediaIntelligenceTimelineHandler);

// Searchable Media Intelligence routes (Step 5.6)
mediaRouter.get("/:assetId/intelligence/search/speech", searchAssetSpeechHandler);
mediaRouter.get("/:assetId/intelligence/search/silence", searchAssetSilenceHandler);
mediaRouter.get("/:assetId/intelligence/search/scenes", searchAssetScenesHandler);
mediaRouter.get("/:assetId/intelligence/search", searchAssetUnifiedHandler);

// Local librosa beat analysis routes (Milestone 2)
mediaRouter.post<{ projectId: string; assetId: string }>("/:assetId/beats", async (req, res, next) => {
  try {
    const projectId = String(req.params.projectId);
    const assetId = String(req.params.assetId);
    const force = Boolean(req.body?.force);
    const beatMap = await requestBeatDetection(projectId, assetId, { force });
    res.json({ data: beatMap });
  } catch (err) {
    next(err);
  }
});

mediaRouter.get<{ projectId: string; assetId: string }>("/:assetId/beats", async (req, res, next) => {
  try {
    const beatMap = await getBeatMap(String(req.params.projectId), String(req.params.assetId));
    if (!beatMap) {
      res.status(404).json({ error: "Beat analysis not run for this asset yet." });
      return;
    }
    res.json({ data: beatMap });
  } catch (err) {
    next(err);
  }
});

mediaRouter.post<{ projectId: string; assetId: string }>("/:assetId/beats/cancel", async (req, res, next) => {
  try {
    const beatMap = await cancelBeatDetection(String(req.params.projectId), String(req.params.assetId));
    res.json({ data: beatMap });
  } catch (err) {
    next(err);
  }
});
