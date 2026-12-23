import { Collection, ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import {
  type RenderJob,
  type RenderJobStatus,
  type CreateRenderJobDTO,
  createRenderPlanFromTimeline, createEmptyTimeline, addTrack, addClip
} from "@agentcut/shared";
import { RenderJobDocument, toRenderJobDTO } from "../models/render-job.model.js";
import * as timelineService from "./timeline.service.js";
import { getMediaAssetById } from "./media.service.js";
import { validateServerRenderPlan } from "./render-plan.service.js";
import { cancelActiveRender, isJobActive } from "./render-pipeline.service.js";
import { enqueueRenderJob, publishProjectEvent } from "../queues/bullmq.service.js";

const COLLECTION_NAME = "render_jobs";

function getCollection(): Collection<RenderJobDocument> {
  return getDB().collection<RenderJobDocument>(COLLECTION_NAME);
}

export async function initRenderJobIndexes(): Promise<void> {
  try {
    const col = getCollection();
    await col.createIndex({ projectId: 1, createdAt: -1 });
    await col.createIndex({ jobId: 1 }, { unique: true });
    await col.createIndex({status:1,createdAt:1});
  } catch (err) {
    console.error("[RenderJobService] Error creating indexes:", err);
  }
}

export class RenderValidationError extends Error {
  public errors: string[];
  constructor(message: string, errors: string[]) {
    super(message);
    this.name = "RenderValidationError";
    this.errors = errors;
  }
}

/**
 * Creates and persists a new RenderJob in the "queued" status.
 * Strictly validates the project's timeline and assets before accepting the job.
 * Does NOT execute FFmpeg (FFmpeg execution belongs to Step 4.2).
 */
export async function createRenderJob(
  projectId: string,
  input?: CreateRenderJobDTO,
  overrideTimeline?: import("@agentcut/shared").Timeline
): Promise<RenderJob> {
  // 1. Retrieve the saved timeline (or explicit edited Short timeline) for the project
  const timeline = overrideTimeline ?? (await timelineService.getTimelineByProject(projectId));
  if (!timeline) {
    throw new Error("No timeline found for this project. Save a timeline before requesting a render.");
  }

  // 2. Generate structured render plan
  let sequence = timeline;
  if (!overrideTimeline && input?.sourceExcerpt !== undefined) {
    const range = input.sourceExcerpt;
    if (!range || typeof range.assetId !== "string" || !Number.isFinite(range.start) || !Number.isFinite(range.end)
        || range.start < 0 || range.end <= range.start || range.end-range.start > 45.001) {
      throw new RenderValidationError("Choose a source excerpt of up to 45 seconds.",[]);
    }
    const source = await getMediaAssetById(projectId,range.assetId);
    if (!source?.asset.width || range.end > source.asset.duration + 0.001 || range.start >= source.asset.duration) {
      throw new RenderValidationError("This excerpt is outside the project video.",[]);
    }
    sequence = createEmptyTimeline({projectId,id:timeline.id,settings:{width:1080,height:1920,frameRate:timeline.settings.frameRate}});
    sequence = addTrack(sequence,{id:"excerpt",type:"video",name:"Source excerpt"});
    sequence = addClip(sequence,{trackId:"excerpt",assetId:range.assetId,timelineStart:0,sourceStart:range.start,
      sourceEnd:Math.min(source.asset.duration,range.end),name:source.asset.originalName});
    sequence.settings.floatingCaptions = true;
    sequence.settings.captionStyle = timeline.settings.captionStyle;
    sequence.settings.captionEdits = timeline.settings.captionEdits?.filter(edit=>edit.assetId===range.assetId);
  }
  const plan = createRenderPlanFromTimeline(sequence, {
    outputConfig: input?.outputConfig
  });

  // 3. Perform server-side validation against project database records and disk files
  const validation = await validateServerRenderPlan(projectId, plan);
  if (!validation.valid) {
    throw new RenderValidationError(
      `Render plan validation failed with ${validation.errors.length} error(s).`,
      validation.errors
    );
  }

  // 4. Persist the render job document in MongoDB
  const collection = getCollection();
  const now = new Date();
  const jobId = new ObjectId().toHexString();

  const doc: RenderJobDocument = {
    _id: new ObjectId(),
    jobId,
    projectId,
    timelineId: timeline.id,
    status: "queued",
    progress: 0,
    plan,
    createdAt: now,
    updatedAt: now
  };

  await collection.insertOne(doc, { ignoreUndefined: true });
  await enqueueRenderJob(jobId, projectId);
  await publishProjectEvent({
    type: "render:update",
    projectId,
    jobId,
    status: "queued",
    progress: 0
  });
  const dto = toRenderJobDTO(doc);

  return dto;
}

/**
 * Retrieves the raw MongoDB document of a render job by its job ID.
 */
export async function getRenderJobRawById(jobId: string): Promise<RenderJobDocument | null> {
  const collection = getCollection();
  return collection.findOne({ jobId });
}

/**
 * Retrieves a render job by its project ID and job ID.
 */
export async function getRenderJobById(
  projectId: string,
  jobId: string
): Promise<RenderJob | null> {
  const collection = getCollection();
  const doc = await collection.findOne({ projectId, jobId });
  if (!doc) {
    return null;
  }
  return toRenderJobDTO(doc);
}

/**
 * Retrieves all render jobs for a project sorted by creation date descending.
 */
export async function getRenderJobsByProject(projectId: string, limit = 0): Promise<RenderJob[]> {
  const collection = getCollection();
  const docs = await collection
    .find({ projectId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();

  return docs.map(toRenderJobDTO);
}

export async function getRenderTimings(projectId:string) {
  const docs=await getCollection().find({projectId,status:"completed",claimedAt:{$type:"date"}},
    {projection:{createdAt:1,claimedAt:1,updatedAt:1}}).sort({createdAt:-1}).limit(100).toArray();
  function p95(values:number[]) {
    return values.length ? values.sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1] : null;
  }
  return {samples:docs.length,queueP95Ms:p95(docs.map(j=>j.claimedAt!.getTime()-j.createdAt.getTime())),
    processingP95Ms:p95(docs.map(j=>j.updatedAt.getTime()-j.claimedAt!.getTime()))};
}

/**
 * Updates the status and metadata of a render job.
 */
export async function updateRenderJobStatus(
  jobId: string,
  status: RenderJobStatus,
  updates?: {
    progress?: number;
    error?: string;
    outputMetadata?: RenderJobDocument["outputMetadata"];
  }
): Promise<RenderJob | null> {
  const collection = getCollection();
  const now = new Date();

  const updateFields: Partial<RenderJobDocument> = {
    status,
    updatedAt: now
  };

  if (typeof updates?.progress === "number") {
    updateFields.progress = updates.progress;
  }
  if (updates?.error !== undefined) {
    updateFields.error = updates.error;
  }
  if (updates?.outputMetadata !== undefined) {
    updateFields.outputMetadata = updates.outputMetadata;
  }

  const filter = {jobId,status:{$in:["queued","validating","rendering"] as RenderJobStatus[]}};

  const result = await collection.findOneAndUpdate(
    filter,
    { $set: updateFields },
    { returnDocument: "after" }
  );

  if (!result) {
    return getRenderJobRawById(jobId).then((doc) => (doc ? toRenderJobDTO(doc) : null));
  }

  const dto = toRenderJobDTO(result);
  await publishProjectEvent({
    type: "render:update",
    projectId: dto.projectId,
    jobId: dto.id,
    status: dto.status,
    progress: dto.progress,
    error: dto.error
  });

  return dto;
}

/**
 * Cancels a queued or validating render job.
 */
export async function cancelRenderJob(
  projectId: string,
  jobId: string
): Promise<RenderJob | null> {
  const job = await getRenderJobById(projectId, jobId);
  if (!job) {
    return null;
  }

  if (job.status === "completed" || job.status === "failed") {
    throw new Error(`Cannot cancel a job with status '${job.status}'.`);
  }

  // If process is actively running in background, cancel process and clean up temporary files
  if (isJobActive(jobId)) {
    await cancelActiveRender(jobId);
    return getRenderJobById(projectId, jobId);
  }

  return updateRenderJobStatus(jobId, "canceled");
}

/**
 * Removes render job metadata documents for a project from MongoDB.
 * Never touches or removes any physical files on disk.
 */
export async function deleteRenderJobsByProject(projectId: string): Promise<number> {
  const collection = getCollection();
  const result = await collection.deleteMany({ projectId });
  return result.deletedCount;
}


