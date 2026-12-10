import "dotenv/config";
import { connectDB, closeDB } from "./config/db.js";
import { initRenderJobIndexes } from "./services/render-job.service.js";
import { startRenderDispatcher } from "./services/render-dispatch.js";
import { shutdownRenderPipeline } from "./services/render-pipeline.service.js";

await connectDB();
await initRenderJobIndexes();
const stop=startRenderDispatcher();
async function shutdown() {
  stop();
  shutdownRenderPipeline();
  await closeDB();
  process.exit(0);
}
process.once("SIGTERM",shutdown);
process.once("SIGINT",shutdown);
