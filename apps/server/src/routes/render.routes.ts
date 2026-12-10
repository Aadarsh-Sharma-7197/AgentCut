import { Router } from "express";
import { getRenderTimings } from "../services/render-job.service.js";
import {
  validateRenderPlanHandler,
  downloadCaptionHandler,
  createRenderJobHandler,
  getRenderJobHandler,
  listRenderJobsHandler,
  cancelRenderJobHandler,
  downloadRenderJobOutputHandler
} from "../controllers/render.controller.js";

export const renderRouter = Router({ mergeParams: true });

// POST /api/projects/:projectId/render/plan — Validates timeline and returns structured RenderPlan
renderRouter.post("/plan", validateRenderPlanHandler);
renderRouter.post("/captions.srt", downloadCaptionHandler("srt"));
renderRouter.post("/captions.vtt", downloadCaptionHandler("vtt"));

// POST /api/projects/:projectId/render/jobs — Prepares and enqueues a render job
renderRouter.post("/jobs", createRenderJobHandler);

// GET /api/projects/:projectId/render/jobs/:jobId/download — Downloads rendered MP4 file
renderRouter.get("/jobs/:jobId/download", downloadRenderJobOutputHandler);

// GET /api/projects/:projectId/render/jobs/:jobId — Retrieves job status and progress
renderRouter.get("/jobs/:jobId", getRenderJobHandler);

// GET /api/projects/:projectId/render/jobs — Lists render jobs for the project
renderRouter.get("/jobs", listRenderJobsHandler);
renderRouter.get<{projectId:string}>("/timings",async(req,res,next)=>{
  try{res.json({data:await getRenderTimings(req.params.projectId)});}catch(error){next(error);}
});

// POST /api/projects/:projectId/render/jobs/:jobId/cancel — Cancels a render job
renderRouter.post("/jobs/:jobId/cancel", cancelRenderJobHandler);

