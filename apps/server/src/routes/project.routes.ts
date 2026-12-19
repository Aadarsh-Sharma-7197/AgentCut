import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { Router } from "express";
import {
  createProjectHandler,
  renameProjectHandler,
  getAllProjectsHandler,
  getProjectByIdHandler,
  deleteProjectHandler
} from "../controllers/project.controller.js";
import { searchProjectIntelligenceHandler } from "../controllers/media.controller.js";
import { mediaRouter } from "./media.routes.js";
import { timelineRouter } from "./timeline.routes.js";
import { renderRouter } from "./render.routes.js";
import { generationRouter } from "./generation.routes.js";
import { agentRouter } from "./agent.routes.js";
import { shortRouter } from "./short.routes.js";

export const projectRouter = Router();

projectRouter.post("/", createProjectHandler);
projectRouter.get("/", getAllProjectsHandler);
projectRouter.use("/:id", async (req, res, next) => {
  try {
    const id = req.params.id;
    if (!ObjectId.isValid(id)) { res.status(400).json({error:"Invalid project ID."}); return; }
    const project = await getDB().collection("projects").findOne({_id:new ObjectId(id),ownerId:res.locals.user.id},{projection:{_id:1}});
    if (!project) { res.status(404).json({error:"Project not found in your studio."}); return; }
    next();
  } catch(error) { next(error); }
});
projectRouter.get("/:id", getProjectByIdHandler);
projectRouter.patch("/:id", renameProjectHandler);
projectRouter.delete("/:id", deleteProjectHandler);

// Mount media assets routes under /api/projects/:projectId/media
projectRouter.use("/:projectId/media", mediaRouter);
projectRouter.use("/:projectId/generate-broll", generationRouter);

// Project-wide media intelligence search (Step 5.6)
projectRouter.get("/:projectId/intelligence/search", searchProjectIntelligenceHandler);


// Mount timeline persistence routes under /api/projects/:projectId/timeline
projectRouter.use("/:projectId/timeline", timelineRouter);

// Mount rendering routes under /api/projects/:projectId/render
projectRouter.use("/:projectId/render", renderRouter);

// Mount agent runtime routes under /api/projects/:projectId/agent
projectRouter.use("/:projectId/agent", agentRouter);

// Mount master-derived editable Shorts routes under /api/projects/:projectId/shorts
projectRouter.use("/:projectId/shorts", shortRouter);

