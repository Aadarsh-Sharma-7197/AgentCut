import { getDB } from "../config/db.js";
import type { RenderJobDocument } from "../models/render-job.model.js";
import { startRenderWorker, closeQueues } from "../queues/bullmq.service.js";
import { getRedisConfig } from "../config/redis.js";

/**
 * Starts the BullMQ render worker pool for this server/worker process
 * plus a low-frequency stale-heartbeat reaper for crashed workers.
 */
export function startRenderDispatcher() {
  getRedisConfig();
  startRenderWorker();

  const jobs = getDB().collection<RenderJobDocument>("render_jobs");
  const reaper = setInterval(() => {
    const now = new Date();
    const staleCutoff = new Date(Date.now() - 120000);
    void jobs
      .updateMany(
        {
          status: { $in: ["rendering", "validating"] },
          $or: [
            { heartbeatAt: { $lt: staleCutoff } },
            { heartbeatAt: { $exists: false }, updatedAt: { $lt: staleCutoff } }
          ]
        },
        {
          $set: {
            status: "failed",
            updatedAt: now,
            error: "The render worker stopped responding. Start a new export."
          }
        }
      )
      .catch(() => {});
  }, 30000);

  return async () => {
    clearInterval(reaper);
    await closeQueues();
  };
}
