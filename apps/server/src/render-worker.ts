import "dotenv/config";
import { connectDB, closeDB } from "./config/db.js";
import { getRedisConfig, closeRedisConnections } from "./config/redis.js";
import { getS3Config } from "./services/object-storage.service.js";
import { initRenderJobIndexes } from "./services/render-job.service.js";
import { startRenderDispatcher } from "./services/render-dispatch.js";
import { shutdownRenderPipeline } from "./services/render-pipeline.service.js";

getRedisConfig();
getS3Config();
await connectDB();
await initRenderJobIndexes();
const stop = startRenderDispatcher();

async function shutdown() {
  await stop();
  shutdownRenderPipeline();
  await closeRedisConnections();
  await closeDB();
  process.exit(0);
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
