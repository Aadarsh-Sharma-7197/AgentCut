import app from "../apps/server/dist/index.js";
import { connectDB } from "../apps/server/dist/config/db.js";
import { initAccounts } from "../apps/server/dist/routes/auth.routes.js";
import { initTimelineIndexes } from "../apps/server/dist/services/timeline.service.js";

let ready;
export default async function handler(req, res) {
  const pathname = new URL(req.url, "http://localhost").pathname;
  if (pathname === "/api/health") {
    return res.status(200).json({ service: "agentcut-api", mediaWorker: "unconfigured" });
  }
  // Full media operations require durable files shared by the API and workers.
  // Keep uploads and exports out of ephemeral function storage.
  if (/^\/api\/projects\/[^/]+\/(media|render|generate-broll|intelligence|agent)(\/|$)/.test(pathname)) {
    return res.status(503).json({ error: "Media processing is unavailable on this deployment." });
  }
  try {
    ready ??= connectDB().then(() => Promise.all([initAccounts(), initTimelineIndexes()])).catch(error => {
      ready = undefined;
      throw error;
    });
    await ready;
  } catch {
    return res.status(503).json({ error: "The studio database is unavailable." });
  }
  return app(req, res);
}
