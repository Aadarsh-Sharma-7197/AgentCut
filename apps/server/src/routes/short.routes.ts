import { randomUUID } from "node:crypto";
import { Router } from "express";
import { ObjectId } from "mongodb";
import {
  deriveShortsFromEditedTimeline,
  validateTimeline,
  type Timeline,
  type TranscriptData
} from "@agentcut/shared";
import { getDB } from "../config/db.js";
import * as timelineService from "../services/timeline.service.js";
import * as mediaService from "../services/media.service.js";
import { getTranscriptionWithTranscript } from "../services/transcription.service.js";
import * as renderJobService from "../services/render-job.service.js";

export interface ProjectShortDoc {
  _id: ObjectId;
  shortId: string;
  projectId: string;
  index: number;
  title: string;
  reason: string;
  masterStart: number;
  masterEnd: number;
  masterRevision: number;
  limitationReason?: string;
  timeline: Timeline;
  lastRenderJobId?: string;
  createdAt: Date;
  updatedAt: Date;
}

const COLLECTION_NAME = "project_shorts";
const getShortsCol = () => getDB().collection<ProjectShortDoc>(COLLECTION_NAME);

export async function initShortIndexes(): Promise<void> {
  const col = getShortsCol();
  await col.createIndex({ projectId: 1, index: 1 });
  await col.createIndex({ projectId: 1, shortId: 1 }, { unique: true });
}

export async function deleteShortsByProject(projectId: string): Promise<number> {
  const res = await getShortsCol().deleteMany({ projectId });
  return res.deletedCount;
}

function toShortDTO(doc: ProjectShortDoc) {
  return {
    id: doc.shortId,
    projectId: doc.projectId,
    index: doc.index,
    title: doc.title,
    reason: doc.reason,
    masterStart: doc.masterStart,
    masterEnd: doc.masterEnd,
    masterRevision: doc.masterRevision,
    timeline: doc.timeline,
    lastRenderJobId: doc.lastRenderJobId,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString()
  };
}

export const shortRouter = Router({ mergeParams: true });

shortRouter.get<{ projectId: string }>("/", async (req, res, next) => {
  try {
    const projectId = String(req.params.projectId);
    const docs = await getShortsCol().find({ projectId }).sort({ index: 1 }).toArray();
    const limitationReason = docs.find((d) => d.limitationReason)?.limitationReason;
    res.json({
      data: {
        shorts: docs.map(toShortDTO),
        requested: 3,
        ...(limitationReason ? { limitationReason } : {})
      }
    });
  } catch (err) {
    next(err);
  }
});

shortRouter.post<{ projectId: string }>("/generate", async (req, res, next) => {
  try {
    const projectId = String(req.params.projectId);
    const master = await timelineService.getTimelineByProject(projectId);
    if (!master) {
      res.status(404).json({ error: "Create and edit a master timeline before generating Shorts." });
      return;
    }

    const assets = await mediaService.getMediaAssetsByProject(projectId);
    const transcripts = new Map<string, TranscriptData>();
    await Promise.all(
      assets.map(async (asset) => {
        const tx = await getTranscriptionWithTranscript(projectId, asset.id);
        if (tx?.status === "completed" && tx.transcript) {
          transcripts.set(asset.id, tx.transcript);
        }
      })
    );

    const maxShorts =
      typeof req.body?.count === "number" && Number.isInteger(req.body.count) && req.body.count >= 1 && req.body.count <= 5
        ? req.body.count
        : 3;

    const derived = deriveShortsFromEditedTimeline(master, transcripts, {
      maxShorts,
      idGenerator: () => randomUUID()
    });

    const col = getShortsCol();
    await col.deleteMany({ projectId });

    const now = new Date();
    const masterRev = master.revision ?? 1;
    const docs: ProjectShortDoc[] = derived.shorts.map((s, idx) => ({
      _id: new ObjectId(),
      shortId: s.id,
      projectId,
      index: s.index,
      title: s.title,
      reason: s.reason,
      masterStart: s.masterStart,
      masterEnd: s.masterEnd,
      masterRevision: masterRev,
      ...(idx === 0 && derived.limitationReason ? { limitationReason: derived.limitationReason } : {}),
      timeline: s.timeline,
      createdAt: now,
      updatedAt: now
    }));

    if (docs.length > 0) {
      await col.insertMany(docs);
    }

    res.status(201).json({
      data: {
        shorts: docs.map(toShortDTO),
        requested: derived.requested,
        masterRevision: masterRev,
        ...(derived.limitationReason ? { limitationReason: derived.limitationReason } : {})
      }
    });
  } catch (err) {
    next(err);
  }
});

shortRouter.get<{ projectId: string; shortId: string }>("/:shortId", async (req, res, next) => {
  try {
    const doc = await getShortsCol().findOne({
      projectId: String(req.params.projectId),
      shortId: String(req.params.shortId)
    });
    if (!doc) {
      res.status(404).json({ error: "Short sequence not found." });
      return;
    }
    res.json({ data: toShortDTO(doc) });
  } catch (err) {
    next(err);
  }
});

shortRouter.put<{ projectId: string; shortId: string }>("/:shortId", async (req, res, next) => {
  try {
    const projectId = String(req.params.projectId);
    const shortId = String(req.params.shortId);
    const existing = await getShortsCol().findOne({ projectId, shortId });
    if (!existing) {
      res.status(404).json({ error: "Short sequence not found." });
      return;
    }

    const incomingTimeline = req.body?.timeline as Timeline | undefined;
    if (!incomingTimeline || typeof incomingTimeline !== "object") {
      res.status(400).json({ error: "timeline payload is required." });
      return;
    }

    const assets = await mediaService.getMediaAssetsByProject(projectId);
    const sanitizedTimeline: Timeline = {
      ...incomingTimeline,
      id: existing.timeline.id,
      projectId,
      settings: {
        ...incomingTimeline.settings,
        width: existing.timeline.settings.width === 720 ? 720 : 1080,
        height: existing.timeline.settings.width === 720 ? 1280 : 1920
      },
      revision: (existing.timeline.revision ?? 1) + 1,
      createdAt: existing.timeline.createdAt,
      updatedAt: new Date().toISOString()
    };

    const validation = validateTimeline(sanitizedTimeline, { assets });
    if (!validation.valid) {
      res.status(400).json({
        error: "Invalid Short timeline structure.",
        details: validation.errors
      });
      return;
    }

    const nextTitle =
      typeof req.body?.title === "string" && req.body.title.trim()
        ? req.body.title.trim().slice(0, 140)
        : existing.title;

    const updated = await getShortsCol().findOneAndUpdate(
      { projectId, shortId },
      {
        $set: {
          title: nextTitle,
          timeline: sanitizedTimeline,
          updatedAt: new Date()
        }
      },
      { returnDocument: "after" }
    );
    if (!updated) {
      res.status(404).json({ error: "Short sequence not found." });
      return;
    }
    res.json({ data: toShortDTO(updated) });
  } catch (err) {
    next(err);
  }
});

shortRouter.post<{ projectId: string; shortId: string }>("/:shortId/export", async (req, res, next) => {
  try {
    const projectId = String(req.params.projectId);
    const shortId = String(req.params.shortId);
    const existing = await getShortsCol().findOne({ projectId, shortId });
    if (!existing) {
      res.status(404).json({ error: "Short sequence not found." });
      return;
    }

    const job = await renderJobService.createRenderJob(
      projectId,
      req.body?.outputConfig ? { outputConfig: req.body.outputConfig } : undefined,
      existing.timeline
    );

    const updated = await getShortsCol().findOneAndUpdate(
      { projectId, shortId },
      { $set: { lastRenderJobId: job.id, updatedAt: new Date() } },
      { returnDocument: "after" }
    );

    res.status(201).json({
      data: {
        short: toShortDTO(updated ?? existing),
        job
      }
    });
  } catch (err) {
    if (err instanceof renderJobService.RenderValidationError) {
      res.status(400).json({ error: err.message, details: err.errors });
      return;
    }
    next(err);
  }
});
