import { readinessCheck, validateProductionOrigin } from "./services/readiness.js";
import { initGenerationQueue } from "./routes/generation.routes.js";
import { startRenderDispatcher } from "./services/render-dispatch.js";
import { getRedisConfig, closeRedisConnections } from "./config/redis.js";
import { getS3Config } from "./services/object-storage.service.js";
import {
  startMediaAnalysisWorker,
  startAgentWorker,
  startFirstCutWorker,
  closeQueues
} from "./queues/bullmq.service.js";
import { attachWebSocketServer } from "./services/websocket.service.js";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

const __filename = typeof import.meta?.url === "string" && import.meta.url ? fileURLToPath(import.meta.url) : "";
const __dirname = __filename ? path.dirname(__filename) : process.cwd();

// Load .env from both cwd and apps/server package directory for reliable monorepo execution
dotenv.config();
dotenv.config({ path: path.resolve(__dirname, "../.env") });
dotenv.config({ path: path.resolve(process.cwd(), "apps/server/.env") });

import express, { Request, Response, NextFunction } from "express";
import { authRouter, initAccounts, readSession, requireAccount } from "./routes/auth.routes.js";
import { AGENTCUT_VERSION, type HealthStatus } from "@agentcut/shared";
import { connectDB } from "./config/db.js";
import { initUploadIndexes } from "./routes/upload.routes.js";
import { initMediaIndexes } from "./services/media.service.js";
import { initTimelineIndexes } from "./services/timeline.service.js";
import { initRenderJobIndexes } from "./services/render-job.service.js";
import { registerPipelineShutdownHooks } from "./services/render-pipeline.service.js";
import {
  initAudioExtractionIndexes,
  registerAudioExtractionShutdownHooks
} from "./services/audio-extraction.service.js";
import {
  initSilenceDetectionIndexes,
  registerSilenceDetectionShutdownHooks
} from "./services/silence-detection.service.js";
import { initTranscriptionIndexes } from "./services/transcription.service.js";
import { registerTranscriptionWorkerShutdownHooks } from "./services/transcription-worker.service.js";
import { initSceneDetectionIndexes, registerSceneDetectionShutdownHooks } from "./services/scene-detection.service.js";
import { initSpeakerDiarizationIndexes } from "./services/speaker-diarization.service.js";
import { initBeatMapIndexes } from "./services/beat-map.service.js";
import { initBeatProposalIndexes } from "./services/agent/beat-planner.service.js";
import { initFirstCutIndexes, reconcileDanglingFirstCutJobs } from "./services/agent/first-cut.service.js";
import { initShortIndexes } from "./routes/short.routes.js";
import { initCreativeDraftIndexes } from "./services/agent/draft.service.js";
import {
  initAgentRequestIndexes,
  registerAgentShutdownHooks,
  reconcileDanglingExecutions
} from "./services/agent/agent-request.service.js";
import { projectRouter } from "./routes/project.routes.js";

const app = express();
const port = process.env.PORT || 3001;

app.disable("x-powered-by");
app.use("/api", (req,res,next) => {
  res.set("Cache-Control","private, no-store");
  const origin = req.get("origin");
  const allowedOrigin = process.env.APP_ORIGIN;
  if (!["GET","HEAD","OPTIONS"].includes(req.method) && (req.get("sec-fetch-site") === "cross-site" ||
      (origin && origin !== (allowedOrigin || req.protocol + "://" + req.get("host"))))) {
    res.status(403).json({error:"Open AgentCut to perform this action."}); return;
  }
  next();
});
const normalJson = express.json();
const timelineSavePath = /^\/api\/projects\/[a-f0-9]{24}\/timeline\/?$/i;
app.use((req,res,next) => {
  if (req.method === "PUT" && timelineSavePath.test(req.path)) return next();
  normalJson(req,res,next);
});

const ready=readinessCheck();
app.get("/ready",async (_req,res)=>{
  const ok=await ready();
  res.set("Cache-Control","no-store").status(ok?200:503).json({status:ok?"ready":"unavailable"});
});

// Health Check Endpoint
app.get("/health", (_req: Request, res: Response) => {
  const health: HealthStatus = {
    status: "ok",
    timestamp: new Date().toISOString()
  };
  res.json({
    ...health,
    version: AGENTCUT_VERSION,
    service: "server"
  });
});

// Project Management API Routes
app.use("/api/auth", authRouter);
app.use("/api/projects", readSession, requireAccount, express.json({limit:"8mb"}), projectRouter);
const web = path.resolve(__dirname, "../../web/dist");
app.use(express.static(web));
app.get(["/", "/studio", "/signin", "/signup"], (_req,res) => res.sendFile(path.join(web, "index.html")));

// 404 Handler
app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: "Route not found" });
});

// Centralized Error Handler
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const errorObj = err as { status?: number; statusCode?: number; message?: string };
  if (errorObj?.status === 413) { res.status(413).json({error:"This save exceeds the request size limit."}); return; }
  if (errorObj && (errorObj.status === 400 || errorObj.statusCode === 400)) {
    res.status(400).json({ error: "Malformed request payload." });
    return;
  }
  console.error("[ServerError]", err);
  res.status(500).json({ error: "An unexpected error occurred" });
});

export async function startServer() {
  try {
    if(process.env.NODE_ENV==="production")validateProductionOrigin();
    getRedisConfig();
    getS3Config();
    await connectDB();
    await initAccounts();
    await initMediaIndexes();
    await initUploadIndexes();
    await initTimelineIndexes();
    await initRenderJobIndexes();
    await initAudioExtractionIndexes();
    await initSilenceDetectionIndexes();
    await initTranscriptionIndexes();
    await initSceneDetectionIndexes();
    await initSpeakerDiarizationIndexes();
    await initBeatMapIndexes();
    await initFirstCutIndexes();
    await initShortIndexes();
    await initCreativeDraftIndexes();
    await initAgentRequestIndexes();
    await reconcileDanglingExecutions();
    await initBeatProposalIndexes();
    await reconcileDanglingFirstCutJobs();
    registerPipelineShutdownHooks();
    registerAudioExtractionShutdownHooks();
    registerSilenceDetectionShutdownHooks();
    registerTranscriptionWorkerShutdownHooks();
    registerSceneDetectionShutdownHooks();
    registerAgentShutdownHooks();
    const stopGenerations=await initGenerationQueue();
    const stopRenderQueue=process.env.AGENTCUT_EXTERNAL_RENDER_WORKERS==="1" ? async ()=>{} : startRenderDispatcher();
    startMediaAnalysisWorker();
    startAgentWorker();
    startFirstCutWorker();
    const server = app.listen(port, () => {
      console.log(`[Server] AgentCut API running on http://localhost:${port}`);
    });
    const wsHandle = attachWebSocketServer(server);
    server.once("close",stopGenerations);
    server.once("close",()=>{
      void stopRenderQueue();
      void wsHandle.close();
      void closeQueues().then(() => closeRedisConnections());
    });
    return server;
  } catch (err) {
    console.error("[Server] Fatal startup error:", err);
    process.exit(1);
  }
}

if (process.env.NODE_ENV !== "test" && process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  startServer();
}

export default app;
