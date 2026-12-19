import { Router } from "express";
import {
  createAgentRequestHandler,
  getAgentRequestHandler,
  listAgentRequestsHandler,
  cancelAgentRequestHandler,
  approveAgentRequestHandler,
  rejectAgentRequestHandler
} from "../controllers/agent.controller.js";
import {
  approveCreativeDraft,
  createOrReplaceCreativeDraft,
  getCreativeDraftById,
  getLatestCreativeDraft,
  reviseCreativeDraft,
  selectDraftVariant,
  swapCutawayOnDraft,
  updateDraftLocks
} from "../services/agent/draft.service.js";
import { TimelineNotFoundError } from "../services/timeline.service.js";
import {
  AgentNotFoundError,
  AgentValidationError,
  ExecutionAlreadyStartedError,
  PlanHashMismatchError,
  RequestNotApprovableError,
  StaleTimelineRevisionError
} from "../services/agent/agent-errors.js";
import { TimelineConcurrencyError } from "../services/timeline.service.js";
import { getTimelineByProject } from "../services/timeline.service.js";
import { getBeatMap } from "../services/beat-map.service.js";
import {
  cancelFirstCutJob,
  getFirstCutJob,
  getLatestFirstCutJob,
  startFirstCutJob
} from "../services/agent/first-cut.service.js";
import {
  approveBeatProposalBatch,
  createSignedBeatProposal,
  type BeatSyncMode
} from "../services/agent/beat-planner.service.js";

export const agentRouter = Router({ mergeParams: true });

agentRouter.post("/requests", createAgentRequestHandler);
agentRouter.get("/requests", listAgentRequestsHandler);
agentRouter.get("/requests/:requestId", getAgentRequestHandler);
agentRouter.post("/requests/:requestId/cancel", cancelAgentRequestHandler);
agentRouter.post("/requests/:requestId/approve", approveAgentRequestHandler);
agentRouter.post("/requests/:requestId/reject", rejectAgentRequestHandler);

function sendDraftError(res: import("express").Response, err: unknown) {
  if (err instanceof AgentNotFoundError || err instanceof TimelineNotFoundError) {
    res.status(404).json({ error: err.message });
    return;
  }
  if (err instanceof StaleTimelineRevisionError || err instanceof TimelineConcurrencyError) {
    res.status(409).json({ error: err.message, code: "STALE_TIMELINE_REVISION" });
    return;
  }
  if (err instanceof ExecutionAlreadyStartedError || err instanceof RequestNotApprovableError) {
    res.status(409).json({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof PlanHashMismatchError) {
    res.status(400).json({ error: err.message, code: "PLAN_HASH_MISMATCH" });
    return;
  }
  if (err instanceof AgentValidationError) {
    res.status(400).json({ error: err.message });
    return;
  }
  res.status(500).json({ error: err instanceof Error ? err.message : "Draft operation failed." });
}

agentRouter.post<{ projectId: string }>("/drafts", async (req, res) => {
  try {
    const draft = await createOrReplaceCreativeDraft(String(req.params.projectId), req.body ?? {});
    res.status(201).json({ data: draft });
  } catch (err) {
    sendDraftError(res, err);
  }
});

agentRouter.get<{ projectId: string }>("/drafts/latest", async (req, res) => {
  try {
    const draft = await getLatestCreativeDraft(String(req.params.projectId));
    res.json({ data: draft });
  } catch (err) {
    sendDraftError(res, err);
  }
});

agentRouter.get<{ projectId: string; draftId: string }>("/drafts/:draftId", async (req, res) => {
  try {
    const draft = await getCreativeDraftById(String(req.params.projectId), String(req.params.draftId));
    if (!draft) {
      res.status(404).json({ error: "Creative draft not found." });
      return;
    }
    res.json({ data: draft });
  } catch (err) {
    sendDraftError(res, err);
  }
});

agentRouter.patch<{ projectId: string; draftId: string }>("/drafts/:draftId/select", async (req, res) => {
  try {
    const variantId = req.body?.variantId === "B" ? "B" : "A";
    const draft = await selectDraftVariant(String(req.params.projectId), String(req.params.draftId), variantId);
    res.json({ data: draft });
  } catch (err) {
    sendDraftError(res, err);
  }
});

agentRouter.patch<{ projectId: string; draftId: string }>("/drafts/:draftId/locks", async (req, res) => {
  try {
    const lockedRanges = Array.isArray(req.body?.lockedRanges) ? req.body.lockedRanges : [];
    const draft = await updateDraftLocks(String(req.params.projectId), String(req.params.draftId), lockedRanges);
    res.json({ data: draft });
  } catch (err) {
    sendDraftError(res, err);
  }
});

agentRouter.post<{ projectId: string; draftId: string }>("/drafts/:draftId/revise", async (req, res) => {
  try {
    const instruction = typeof req.body?.instruction === "string" ? req.body.instruction : "";
    const out = await reviseCreativeDraft(String(req.params.projectId), String(req.params.draftId), instruction);
    res.json({ data: out });
  } catch (err) {
    sendDraftError(res, err);
  }
});

agentRouter.post<{ projectId: string }>("/beat-suggestions", async (req, res) => {
  try {
    const syncMode: BeatSyncMode =
      req.body?.syncMode === "balanced" || req.body?.syncMode === "energetic" ? req.body.syncMode : "gentle";
    const batch = await createSignedBeatProposal(String(req.params.projectId), {
      assetId: typeof req.body?.assetId === "string" ? req.body.assetId : undefined,
      syncMode,
      maxSnapSec: typeof req.body?.maxSnapSec === "number" ? req.body.maxSnapSec : undefined,
      lockedRanges: Array.isArray(req.body?.lockedRanges) ? req.body.lockedRanges : undefined
    });
    res.json({ data: batch });
  } catch (err) {
    sendDraftError(res, err);
  }
});

agentRouter.post<{ projectId: string; proposalId: string }>("/beat-proposals/:proposalId/approve", async (req, res) => {
  try {
    const result = await approveBeatProposalBatch(String(req.params.projectId), String(req.params.proposalId), {
      proposalHash: String(req.body?.proposalHash || ""),
      expectedTimelineRevision: Number(req.body?.expectedTimelineRevision),
      selectedClipIds: Array.isArray(req.body?.selectedClipIds) ? req.body.selectedClipIds : undefined
    });
    res.json({ data: result });
  } catch (err) {
    sendDraftError(res, err);
  }
});

// Durable asynchronous First-Cut Orchestration routes (Milestone 3 / P0 Consolidated)
agentRouter.post<{ projectId: string }>("/first-cut", async (req, res) => {
  try {
    const job = await startFirstCutJob(String(req.params.projectId), {
      prompt: typeof req.body?.prompt === "string" ? req.body.prompt : "",
      clientRequestId: typeof req.body?.clientRequestId === "string" ? req.body.clientRequestId : undefined,
      format: req.body?.format,
      targetDurationSeconds: typeof req.body?.targetDurationSeconds === "number" ? req.body.targetDurationSeconds : undefined,
      waitForAnalysisMs: typeof req.body?.waitForAnalysisMs === "number" ? req.body.waitForAnalysisMs : undefined,
      preferences: req.body?.preferences
    });
    res.status(202).json({ data: job });
  } catch (err) {
    sendDraftError(res, err);
  }
});

agentRouter.get<{ projectId: string }>("/first-cut/latest", async (req, res) => {
  try {
    const job = await getLatestFirstCutJob(String(req.params.projectId));
    if (!job) {
      res.status(404).json({ error: "No first-cut orchestration job found for project." });
      return;
    }
    res.json({ data: job });
  } catch (err) {
    sendDraftError(res, err);
  }
});

agentRouter.get<{ projectId: string; jobId: string }>("/first-cut/:jobId", async (req, res) => {
  try {
    const job = await getFirstCutJob(String(req.params.projectId), String(req.params.jobId));
    res.json({ data: job });
  } catch (err) {
    sendDraftError(res, err);
  }
});

agentRouter.post<{ projectId: string; jobId: string }>("/first-cut/:jobId/cancel", async (req, res) => {
  try {
    const job = await cancelFirstCutJob(String(req.params.projectId), String(req.params.jobId));
    res.json({ data: job });
  } catch (err) {
    sendDraftError(res, err);
  }
});

agentRouter.post<{ projectId: string; draftId: string }>("/drafts/:draftId/swap-cutaway", async (req, res) => {
  try {
    const draft = await swapCutawayOnDraft(String(req.params.projectId), String(req.params.draftId), req.body ?? {});
    res.json({ data: draft });
  } catch (err) {
    sendDraftError(res, err);
  }
});

agentRouter.post<{ projectId: string; draftId: string }>("/drafts/:draftId/approve", async (req, res) => {
  try {
    const { variantId, planHash, expectedTimelineRevision } = req.body ?? {};
    const out = await approveCreativeDraft(String(req.params.projectId), String(req.params.draftId), {
      variantId: variantId === "B" ? "B" : variantId === "A" ? "A" : undefined,
      planHash: String(planHash || ""),
      expectedTimelineRevision: Number(expectedTimelineRevision)
    });
    res.json({ data: out });
  } catch (err) {
    sendDraftError(res, err);
  }
});

