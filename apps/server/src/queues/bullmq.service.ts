import { randomUUID } from "node:crypto";
import { Queue, Worker, type Job } from "bullmq";
import {
  createBullMQConnection,
  getRedisConfig
} from "../config/redis.js";
import {
  publishProjectEvent,
  projectEventsChannel,
  type ProjectRealtimeEvent
} from "./events.js";
import { getDB } from "../config/db.js";
import type { RenderJobDocument } from "../models/render-job.model.js";
import { cancelActiveRender, executeRenderJob } from "../services/render-pipeline.service.js";
import { requestAudioExtraction } from "../services/audio-extraction.service.js";
import { detectSilence } from "../services/silence-detection.service.js";
import { requestTranscription } from "../services/transcription.service.js";
import { requestSceneDetection } from "../services/scene-detection.service.js";
import { requestSpeakerDiarization } from "../services/speaker-diarization.service.js";
import { executeAgentRequest } from "../services/agent/agent-request.service.js";
import { executeFirstCutJob } from "../services/agent/first-cut.service.js";

export { publishProjectEvent, projectEventsChannel, type ProjectRealtimeEvent };

export const RENDER_QUEUE_NAME = "agentcut-render";
export const MEDIA_ANALYSIS_QUEUE_NAME = "agentcut-media-analysis";
export const AGENT_QUEUE_NAME = "agentcut-agent";
export const FIRST_CUT_QUEUE_NAME = "agentcut-first-cut";

export interface RenderQueueJobData {
  jobId: string;
  projectId: string;
}

export type MediaAnalysisQueueJobData =
  | { kind: "audio"; projectId: string; assetId: string }
  | {
      kind: "silence";
      projectId: string;
      assetId: string;
      params?: { noiseThresholdDb?: unknown; minDurationSeconds?: unknown };
    }
  | {
      kind: "transcription";
      projectId: string;
      assetId: string;
      params?: { modelName?: unknown; languageHint?: unknown; device?: unknown; computeType?: unknown };
    }
  | {
      kind: "scenes";
      projectId: string;
      assetId: string;
      params?: { threshold?: unknown; minSceneDuration?: unknown; maxScenes?: unknown };
    }
  | {
      kind: "speakers";
      projectId: string;
      assetId: string;
    };

export interface AgentQueueJobData {
  projectId: string;
  requestId: string;
}

export interface FirstCutQueueJobData {
  projectId: string;
  jobId: string;
  waitForAnalysisMs?: number;
}

let renderQueue: Queue<RenderQueueJobData> | null = null;
let mediaAnalysisQueue: Queue<MediaAnalysisQueueJobData> | null = null;
let agentQueue: Queue<AgentQueueJobData> | null = null;
let firstCutQueue: Queue<FirstCutQueueJobData> | null = null;

let renderWorker: Worker<RenderQueueJobData> | null = null;
let mediaAnalysisWorker: Worker<MediaAnalysisQueueJobData> | null = null;
let agentWorker: Worker<AgentQueueJobData> | null = null;
let firstCutWorker: Worker<FirstCutQueueJobData> | null = null;

interface BullMQTestHooks {
  enqueueRender?: (data: RenderQueueJobData) => Promise<void>;
  enqueueAnalysis?: (data: MediaAnalysisQueueJobData) => Promise<void>;
  enqueueAgent?: (data: AgentQueueJobData) => Promise<void>;
  enqueueFirstCut?: (data: FirstCutQueueJobData) => Promise<void>;
}

let testHooks: BullMQTestHooks | null = null;

export function setBullMQTestHooks(hooks: BullMQTestHooks | null): void {
  testHooks = hooks;
}

function getRenderQueue(): Queue<RenderQueueJobData> {
  getRedisConfig();
  if (!renderQueue) {
    renderQueue = new Queue<RenderQueueJobData>(RENDER_QUEUE_NAME, {
      connection: createBullMQConnection(),
      defaultJobOptions: {
        removeOnComplete: 500,
        removeOnFail: 500
      }
    });
  }
  return renderQueue;
}

function getMediaAnalysisQueue(): Queue<MediaAnalysisQueueJobData> {
  getRedisConfig();
  if (!mediaAnalysisQueue) {
    mediaAnalysisQueue = new Queue<MediaAnalysisQueueJobData>(MEDIA_ANALYSIS_QUEUE_NAME, {
      connection: createBullMQConnection(),
      defaultJobOptions: {
        removeOnComplete: 500,
        removeOnFail: 500
      }
    });
  }
  return mediaAnalysisQueue;
}

function getAgentQueue(): Queue<AgentQueueJobData> {
  getRedisConfig();
  if (!agentQueue) {
    agentQueue = new Queue<AgentQueueJobData>(AGENT_QUEUE_NAME, {
      connection: createBullMQConnection(),
      defaultJobOptions: {
        removeOnComplete: 500,
        removeOnFail: 500
      }
    });
  }
  return agentQueue;
}

export async function enqueueRenderJob(jobId: string, projectId: string): Promise<void> {
  if (testHooks?.enqueueRender) {
    await testHooks.enqueueRender({ jobId, projectId });
    return;
  }
  const q = getRenderQueue();
  await q.add("render", { jobId, projectId }, { jobId: `render-${jobId}` });
}

export async function enqueueMediaAnalysisJob(data: MediaAnalysisQueueJobData): Promise<void> {
  if (testHooks?.enqueueAnalysis) {
    await testHooks.enqueueAnalysis(data);
    return;
  }
  const q = getMediaAnalysisQueue();
  await q.add(data.kind, data);
}

export async function enqueueAgentRequestJob(projectId: string, requestId: string): Promise<void> {
  if (testHooks?.enqueueAgent) {
    await testHooks.enqueueAgent({ projectId, requestId });
    return;
  }
  const q = getAgentQueue();
  await q.add("execute", { projectId, requestId }, { jobId: `agent-${requestId}` });
}

function getFirstCutQueue(): Queue<FirstCutQueueJobData> {
  getRedisConfig();
  if (!firstCutQueue) {
    firstCutQueue = new Queue<FirstCutQueueJobData>(FIRST_CUT_QUEUE_NAME, {
      connection: createBullMQConnection(),
      defaultJobOptions: {
        attempts: 2,
        removeOnComplete: 500,
        removeOnFail: 500
      }
    });
  }
  return firstCutQueue;
}

export async function enqueueFirstCutJob(
  projectId: string,
  jobId: string,
  waitForAnalysisMs?: number
): Promise<void> {
  if (testHooks?.enqueueFirstCut) {
    await testHooks.enqueueFirstCut({ projectId, jobId, waitForAnalysisMs });
    return;
  }
  const q = getFirstCutQueue();
  await q.add("first-cut", { projectId, jobId, waitForAnalysisMs }, { jobId: `fc-${jobId}` });
}

async function processRenderJob(job: Job<RenderQueueJobData>): Promise<void> {
  const { jobId } = job.data;
  const workerId = `bullmq-${randomUUID()}`;
  const jobs = getDB().collection<RenderJobDocument>("render_jobs");
  const now = new Date();
  const staleCutoff = new Date(Date.now() - 6000);

  let claimed = await jobs.findOneAndUpdate(
    { jobId, status: "queued" },
    {
      $set: {
        status: "validating",
        workerId,
        claimedAt: now,
        heartbeatAt: now,
        updatedAt: now
      }
    },
    { projection: { jobId: 1 }, returnDocument: "after" }
  );

  if (!claimed) {
    claimed = await jobs.findOneAndUpdate(
      {
        jobId,
        status: { $in: ["validating", "rendering"] },
        $or: [
          { heartbeatAt: { $lt: staleCutoff } },
          { heartbeatAt: { $exists: false }, updatedAt: { $lt: staleCutoff } }
        ]
      },
      {
        $set: {
          status: "validating",
          progress: 0,
          workerId,
          claimedAt: now,
          heartbeatAt: now,
          updatedAt: now
        }
      },
      { projection: { jobId: 1 }, returnDocument: "after" }
    );
  }

  if (!claimed) {
    return;
  }

  await publishProjectEvent({
    type: "render:update",
    projectId: job.data.projectId,
    jobId,
    status: "validating",
    progress: 0
  });

  const heartbeat = setInterval(() => {
    void jobs
      .updateOne(
        { jobId, workerId, status: { $in: ["validating", "rendering"] } },
        { $set: { heartbeatAt: new Date() } }
      )
      .then((result) => {
        if (!result.matchedCount) {
          void cancelActiveRender(jobId).catch(() => {});
        }
      })
      .catch(() => {});
  }, 1500);

  try {
    await executeRenderJob(jobId, workerId);
  } catch (error) {
    console.error("[BullMQ:Render]", error instanceof Error ? error.message : "Render failed");
    await jobs
      .updateOne(
        { jobId, workerId, status: { $in: ["validating", "rendering"] } },
        { $set: { status: "failed", updatedAt: new Date(), error: "Worker could not complete the export." } }
      )
      .catch(() => {});
    await publishProjectEvent({
      type: "render:update",
      projectId: job.data.projectId,
      jobId,
      status: "failed",
      progress: 0,
      error: "Worker could not complete the export."
    });
  } finally {
    clearInterval(heartbeat);
  }
}

async function processMediaAnalysisJob(job: Job<MediaAnalysisQueueJobData>): Promise<void> {
  const data = job.data;
  switch (data.kind) {
    case "audio":
      await requestAudioExtraction(data.projectId, data.assetId);
      break;
    case "silence":
      await detectSilence(
        data.projectId,
        data.assetId,
        (data.params || {}) as Parameters<typeof detectSilence>[2]
      );
      break;
    case "transcription":
      await requestTranscription(
        data.projectId,
        data.assetId,
        (data.params || {}) as Parameters<typeof requestTranscription>[2]
      );
      break;
    case "scenes":
      await requestSceneDetection(
        data.projectId,
        data.assetId,
        (data.params || {}) as Parameters<typeof requestSceneDetection>[2]
      );
      break;
    case "speakers":
      await requestSpeakerDiarization(data.projectId, data.assetId);
      break;
  }
}

async function processAgentJob(job: Job<AgentQueueJobData>): Promise<void> {
  await executeAgentRequest(job.data.projectId, job.data.requestId);
}

export async function dispatchRenderJobForTest(data: RenderQueueJobData): Promise<void> {
  await processRenderJob({ data } as Job<RenderQueueJobData>);
}

export async function dispatchMediaAnalysisJobForTest(data: MediaAnalysisQueueJobData): Promise<void> {
  await processMediaAnalysisJob({ data } as Job<MediaAnalysisQueueJobData>);
}

export async function dispatchAgentJobForTest(data: AgentQueueJobData): Promise<void> {
  await processAgentJob({ data } as Job<AgentQueueJobData>);
}

export async function dispatchFirstCutJobForTest(data: FirstCutQueueJobData): Promise<void> {
  await executeFirstCutJob(data.projectId, data.jobId, {
    waitForAnalysisMs: data.waitForAnalysisMs,
    workerId: "bullmq-test"
  });
}

export function startRenderWorker(
  concurrency = Math.max(1, Number(process.env.RENDER_WORKER_CONCURRENCY) || 1)
): Worker<RenderQueueJobData> {
  getRedisConfig();
  if (!renderWorker) {
    renderWorker = new Worker<RenderQueueJobData>(RENDER_QUEUE_NAME, processRenderJob, {
      connection: createBullMQConnection(),
      concurrency,
      lockDuration: 10000,
      stalledInterval: 3000,
      maxStalledCount: 2
    });
    renderWorker.on("failed", (job, err) => {
      console.error(`[BullMQ:Render] Job ${job?.data?.jobId ?? "unknown"} failed:`, err.message);
    });
  }
  return renderWorker;
}

export function startMediaAnalysisWorker(concurrency = 2): Worker<MediaAnalysisQueueJobData> {
  getRedisConfig();
  if (!mediaAnalysisWorker) {
    mediaAnalysisWorker = new Worker<MediaAnalysisQueueJobData>(
      MEDIA_ANALYSIS_QUEUE_NAME,
      processMediaAnalysisJob,
      {
        connection: createBullMQConnection(),
        concurrency
      }
    );
    mediaAnalysisWorker.on("failed", (job, err) => {
      console.error(`[BullMQ:MediaAnalysis] Job ${job?.name ?? "unknown"} failed:`, err.message);
    });
  }
  return mediaAnalysisWorker;
}

export function startAgentWorker(concurrency = 2): Worker<AgentQueueJobData> {
  getRedisConfig();
  if (!agentWorker) {
    agentWorker = new Worker<AgentQueueJobData>(AGENT_QUEUE_NAME, processAgentJob, {
      connection: createBullMQConnection(),
      concurrency
    });
    agentWorker.on("failed", (job, err) => {
      console.error(`[BullMQ:Agent] Request ${job?.data?.requestId ?? "unknown"} failed:`, err.message);
    });
  }
  return agentWorker;
}

export function startFirstCutWorker(concurrency = 2): Worker<FirstCutQueueJobData> {
  getRedisConfig();
  if (!firstCutWorker) {
    firstCutWorker = new Worker<FirstCutQueueJobData>(
      FIRST_CUT_QUEUE_NAME,
      async (job) => {
        await executeFirstCutJob(job.data.projectId, job.data.jobId, {
          waitForAnalysisMs: job.data.waitForAnalysisMs,
          workerId: `bullmq-fc-${job.id ?? randomUUID().slice(0, 6)}`
        });
      },
      {
        connection: createBullMQConnection(),
        concurrency,
        lockDuration: 15000,
        stalledInterval: 4000,
        maxStalledCount: 2
      }
    );
    firstCutWorker.on("failed", (job, err) => {
      console.error(`[BullMQ:FirstCut] Job ${job?.data?.jobId ?? "unknown"} failed:`, err.message);
    });
  }
  return firstCutWorker;
}

export async function closeQueues(): Promise<void> {
  const closables = [
    renderWorker,
    mediaAnalysisWorker,
    agentWorker,
    firstCutWorker,
    renderQueue,
    mediaAnalysisQueue,
    agentQueue,
    firstCutQueue
  ].filter(Boolean) as Array<{ close: () => Promise<void> }>;

  renderWorker = null;
  mediaAnalysisWorker = null;
  agentWorker = null;
  firstCutWorker = null;
  renderQueue = null;
  mediaAnalysisQueue = null;
  agentQueue = null;
  firstCutQueue = null;

  await Promise.all(closables.map((item) => item.close().catch(() => {})));
}
