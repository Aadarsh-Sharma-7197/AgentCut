import { Request, Response } from "express";
import { ObjectId } from "mongodb";
import {
  type Timeline,
  type CreateRenderJobDTO,
  createRenderPlanFromTimeline
} from "@agentcut/shared";
import * as projectService from "../services/project.service.js";
import * as timelineService from "../services/timeline.service.js";
import * as renderJobService from "../services/render-job.service.js";
import { validateServerRenderPlan } from "../services/render-plan.service.js";
import { RenderValidationError } from "../services/render-job.service.js";
import {
  ObjectStorageConfigurationError,
  createPresignedGetUrl,
  exportObjectKey,
  getObjectStream,
  headObject
} from "../services/object-storage.service.js";

import { loadCaptionSources, MissingTranscriptError } from "../services/caption-sources.js";
import { buildCaptionSrt, buildCaptionVtt } from "../services/render-captions.js";

export const validateRenderPlanHandler = (req: Request, res: Response) => handleRenderPlan(req, res);
export const downloadCaptionHandler = (format: "srt" | "vtt") => (req: Request, res: Response) => handleRenderPlan(req, res, format);

async function handleRenderPlan(req: Request, res: Response, format?: "srt" | "vtt"): Promise<void> {
  const { projectId } = req.params;

  if (typeof projectId !== "string" || !ObjectId.isValid(projectId)) {
    res.status(400).json({ error: "Invalid project ID format." });
    return;
  }

  try {
    const project = await projectService.getProjectById(projectId);
    if (!project) {
      res.status(404).json({ error: "Project not found." });
      return;
    }

    let timeline: Timeline | null = null;
    if (req.body?.timeline) {
      timeline = req.body.timeline as Timeline;
    } else {
      timeline = await timelineService.getTimelineByProject(projectId);
    }

    if (!timeline) {
      res.status(404).json({
        error: "Timeline not found for this project. Save a timeline before validating a render plan."
      });
      return;
    }

    const plan = createRenderPlanFromTimeline(timeline, {
      outputConfig: req.body?.outputConfig
    });

    const validation = await validateServerRenderPlan(projectId, plan);

    if (format) {
      if (!validation.valid || !validation.resolvedPlan) {
        res.status(422).json({ error: validation.errors.join(" ") || "Timeline is unavailable for export." });
        return;
      }
      const { clips, transcripts } = await loadCaptionSources(projectId, validation.resolvedPlan);
      const serialize = format === "vtt" ? buildCaptionVtt : buildCaptionSrt;
      const captions = serialize(clips, transcripts, plan.captionEdits);
      if (!captions) {
        res.status(422).json({ error: "No transcribed speech falls within the exported clips." });
        return;
      }
      res.attachment(`captions.${format}`).type(format === "vtt" ? "text/vtt" : "text/plain").send(captions);
      return;
    }

    res.status(200).json({
      data: {
        plan,
        validation: {
          valid: validation.valid,
          errors: validation.errors,
          warnings: validation.warnings
        }
      }
    });
  } catch (err) {
    if (err instanceof MissingTranscriptError) {
      res.status(422).json({ error: err.message });
      return;
    }
    console.error("[RenderController] validateRenderPlan error:", err);
    res.status(500).json({ error: "Failed to validate render plan." });
  }
}

export async function createRenderJobHandler(req: Request, res: Response): Promise<void> {
  const { projectId } = req.params;

  if (typeof projectId !== "string" || !ObjectId.isValid(projectId)) {
    res.status(400).json({ error: "Invalid project ID format." });
    return;
  }

  try {
    const project = await projectService.getProjectById(projectId);
    if (!project) {
      res.status(404).json({ error: "Project not found." });
      return;
    }

    const payload: CreateRenderJobDTO = req.body || {};
    const job = await renderJobService.createRenderJob(projectId, payload);

    res.status(201).json({ data: job });
  } catch (err) {
    if (err instanceof RenderValidationError) {
      res.status(400).json({
        error: err.message,
        details: err.errors
      });
      return;
    }
    console.error("[RenderController] createRenderJob error:", err);
    res.status(500).json({ error: (err as Error).message || "Failed to create render job." });
  }
}

export async function getRenderJobHandler(req: Request, res: Response): Promise<void> {
  const { projectId, jobId } = req.params;

  if (typeof projectId !== "string" || !ObjectId.isValid(projectId)) {
    res.status(400).json({ error: "Invalid project ID format." });
    return;
  }
  if (typeof jobId !== "string" || jobId.trim() === "") {
    res.status(400).json({ error: "Invalid render job ID." });
    return;
  }

  try {
    const job = await renderJobService.getRenderJobById(projectId, jobId);
    if (!job) {
      res.status(404).json({ error: "Render job not found." });
      return;
    }

    res.status(200).json({ data: job });
  } catch (err) {
    console.error("[RenderController] getRenderJob error:", err);
    res.status(500).json({ error: "Failed to fetch render job." });
  }
}

export async function listRenderJobsHandler(req: Request, res: Response): Promise<void> {
  const { projectId } = req.params;

  if (typeof projectId !== "string" || !ObjectId.isValid(projectId)) {
    res.status(400).json({ error: "Invalid project ID format." });
    return;
  }

  try {
    const limit = req.query.limit === undefined ? 0 : Number(req.query.limit);
    if (req.query.limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 50)) {
      res.status(400).json({ error: "Choose a render history limit between 1 and 50." });
      return;
    }
    const jobs = await renderJobService.getRenderJobsByProject(projectId, limit);
    res.status(200).json({ data: jobs });
  } catch (err) {
    console.error("[RenderController] listRenderJobs error:", err);
    res.status(500).json({ error: "Failed to fetch render jobs." });
  }
}

export async function cancelRenderJobHandler(req: Request, res: Response): Promise<void> {
  const { projectId, jobId } = req.params;

  if (typeof projectId !== "string" || !ObjectId.isValid(projectId)) {
    res.status(400).json({ error: "Invalid project ID format." });
    return;
  }
  if (typeof jobId !== "string" || jobId.trim() === "") {
    res.status(400).json({ error: "Invalid render job ID." });
    return;
  }

  try {
    const job = await renderJobService.cancelRenderJob(projectId, jobId);
    if (!job) {
      res.status(404).json({ error: "Render job not found." });
      return;
    }

    res.status(200).json({ data: job });
  } catch (err) {
    console.error("[RenderController] cancelRenderJob error:", err);
    res.status(400).json({ error: (err as Error).message || "Failed to cancel render job." });
  }
}

export async function downloadRenderJobOutputHandler(req: Request, res: Response): Promise<void> {
  const { projectId, jobId } = req.params;

  if (typeof projectId !== "string" || !ObjectId.isValid(projectId)) {
    res.status(400).json({ error: "Invalid project ID format." });
    return;
  }
  if (typeof jobId !== "string" || jobId.trim() === "") {
    res.status(400).json({ error: "Invalid render job ID." });
    return;
  }

  try {
    const project = await projectService.getProjectById(projectId);
    if (!project) {
      res.status(404).json({ error: "Project not found." });
      return;
    }

    const job = await renderJobService.getRenderJobById(projectId, jobId);
    if (!job) {
      res.status(404).json({ error: "Render job not found." });
      return;
    }

    if (job.status !== "completed") {
      res.status(400).json({
        error: `Render job is not completed (current status: '${job.status}'). Output file is not yet available for download.`
      });
      return;
    }

    const fileName = job.outputMetadata?.outputFileName || `render_${jobId}.mp4`;
    const key = exportObjectKey(projectId, fileName);
    const head = await headObject(key);

    if (!head || head.contentLength <= 0) {
      res.status(404).json({ error: "Rendered output file was not found in S3 object storage." });
      return;
    }

    if (req.query.presigned === "1") {
      const presignedUrl = await createPresignedGetUrl({
        key,
        downloadFileName: fileName,
        expiresInSeconds: 3600
      });
      res.status(200).json({ data: { presignedUrl, fileName, expiresIn: 3600 } });
      return;
    }

    const { stream } = await getObjectStream(key);
    res.setHeader("Content-Type", "video/mp4");
    res.setHeader("Content-Length", head.contentLength);
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);

    stream.on("error", (err) => {
      console.error("[RenderController] Error streaming download:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: "Failed to stream rendered video." });
      }
    });
    stream.pipe(res);
  } catch (err) {
    console.error("[RenderController] downloadRenderJobOutput error:", err);
    if (err instanceof ObjectStorageConfigurationError) {
      res.status(503).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: "Failed to download rendered video." });
  }
}
