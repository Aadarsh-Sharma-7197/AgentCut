import express from "express";
import app from "./index.js";
import { connectDB } from "./config/db.js";
import { initAccounts } from "./routes/auth.routes.js";
import { initTimelineIndexes } from "./services/timeline.service.js";
import { sendRequestToWorker } from "./services/transcription-worker.service.js";

const service = express();
let ready: Promise<unknown> | undefined;
service.get("/api/health", async (_req, res) => {
  try {
    if (!process.env.TRANSCRIPTION_WORKER_URL) throw new Error("Missing binding");
    const ping = await sendRequestToWorker({ type: "ping" }, 10000);
    if (!ping.success || ping.type !== "pong") throw new Error("Worker unavailable");
    res.json({ service: "agentcut-api", transcriptionWorker: "ready", mediaWorker: "unconfigured" });
  } catch {
    res.status(503).json({ service: "agentcut-api", transcriptionWorker: "unavailable", mediaWorker: "unconfigured" });
  }
});
service.use(async (req, res, next) => {
  if (/^\/api\/projects\/[^/]+\/(media|render|generate-broll|intelligence|agent)(\/|$)/.test(req.path)) {
    res.status(503).json({ error: "Media processing is unavailable on this deployment." });
    return;
  }
  try {
    ready ??= connectDB().then(() => Promise.all([initAccounts(), initTimelineIndexes()])).catch(error => {
      ready = undefined;
      throw error;
    });
    await ready;
    next();
  } catch {
    res.status(503).json({ error: "The studio database is unavailable." });
  }
});
service.use(app);
export default service;
