import { Router } from "express";
import { getTimelineHandler, putTimelineHandler } from "../controllers/timeline.controller.js";

import { versionRouter } from "./version.routes.js";

export const timelineRouter = Router({ mergeParams: true });

timelineRouter.use("/versions",versionRouter);

timelineRouter.get("/", getTimelineHandler);
timelineRouter.put("/", putTimelineHandler);

