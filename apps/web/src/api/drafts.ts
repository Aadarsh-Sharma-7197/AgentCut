import type {
  ApiResponse,
  CreativeDraft,
  FirstCutPreferences,
  ProposedOperation,
  ProtectedRange,
  Timeline
} from "@agentcut/shared";
import type { ApproveAgentRequestResponse } from "./agent";

export async function createDraftApi(
  projectId: string,
  payload: {
    prompt: string;
    format?: "9:16" | "16:9" | "1:1";
    targetDurationSeconds?: number;
    lockedRanges?: ProtectedRange[];
  }
): Promise<CreativeDraft> {
  const res = await fetch(`/api/projects/${projectId}/agent/drafts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const json: ApiResponse<CreativeDraft> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || `Failed to create draft (HTTP ${res.status}).`);
  }
  return json.data;
}

export async function getLatestDraftApi(
  projectId: string
): Promise<(CreativeDraft & { stale?: boolean }) | null> {
  const res = await fetch(`/api/projects/${projectId}/agent/drafts/latest`);
  const json: ApiResponse<(CreativeDraft & { stale?: boolean }) | null> = await res.json();
  if (!res.ok) {
    throw new Error(json.error || `Failed to fetch draft (HTTP ${res.status}).`);
  }
  return json.data ?? null;
}

export async function getDraftByIdApi(
  projectId: string,
  draftId: string
): Promise<CreativeDraft & { stale?: boolean }> {
  const res = await fetch(`/api/projects/${projectId}/agent/drafts/${draftId}`);
  const json: ApiResponse<CreativeDraft & { stale?: boolean }> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || `Failed to fetch draft ${draftId} (HTTP ${res.status}).`);
  }
  return json.data;
}

export async function selectDraftVariantApi(
  projectId: string,
  draftId: string,
  variantId: "A" | "B"
): Promise<CreativeDraft> {
  const res = await fetch(`/api/projects/${projectId}/agent/drafts/${draftId}/select`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ variantId })
  });
  const json: ApiResponse<CreativeDraft> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || "Failed to switch opening variant.");
  }
  return json.data;
}

export async function updateDraftLocksApi(
  projectId: string,
  draftId: string,
  lockedRanges: ProtectedRange[]
): Promise<CreativeDraft> {
  const res = await fetch(`/api/projects/${projectId}/agent/drafts/${draftId}/locks`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ lockedRanges })
  });
  const json: ApiResponse<CreativeDraft> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || "Failed to update locked ranges.");
  }
  return json.data;
}

export async function reviseDraftApi(
  projectId: string,
  draftId: string,
  instruction: string
): Promise<{ draft: CreativeDraft; summary: string; affectedRange: { start: number; end: number } }> {
  const res = await fetch(`/api/projects/${projectId}/agent/drafts/${draftId}/revise`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ instruction })
  });
  const json: ApiResponse<{ draft: CreativeDraft; summary: string; affectedRange: { start: number; end: number } }> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || "Failed to revise draft.");
  }
  return json.data;
}

export async function swapCutawayApi(
  projectId: string,
  draftId: string,
  payload: {
    beatId: string;
    action: "swap" | "remove" | "adjust" | "lock";
    newAssetId?: string;
    timelineStart?: number;
    duration?: number;
    locked?: boolean;
  }
): Promise<CreativeDraft> {
  const res = await fetch(`/api/projects/${projectId}/agent/drafts/${draftId}/swap-cutaway`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const json: ApiResponse<CreativeDraft> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || "Failed to update cutaway.");
  }
  return json.data;
}

export async function approveDraftApi(
  projectId: string,
  draftId: string,
  payload: { variantId: "A" | "B"; planHash: string; expectedTimelineRevision: number }
): Promise<ApproveAgentRequestResponse> {
  const res = await fetch(`/api/projects/${projectId}/agent/drafts/${draftId}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const json = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || `Failed to approve draft (HTTP ${res.status}).`);
  }
  return json.data as ApproveAgentRequestResponse;
}

export type FirstCutStage =
  | "waiting_for_uploads"
  | "analyzing"
  | "planning_story"
  | "selecting_cutaways"
  | "preparing_graphics"
  | "styling_captions"
  | "validating_draft"
  | "ready_for_review"
  | "failed"
  | "canceled";

export type FirstCutStepStatusValue =
  | "pending"
  | "running"
  | "completed"
  | "warning"
  | "failed"
  | "skipped";

export interface FirstCutStepStatus {
  key: string;
  label: string;
  status: FirstCutStepStatusValue;
  detail?: string;
}

export interface FirstCutJobClientDTO {
  id: string;
  projectId: string;
  clientRequestId?: string;
  prompt: string;
  format?: "9:16" | "16:9" | "1:1";
  targetDurationSeconds?: number;
  preferences?: FirstCutPreferences;
  baseTimelineRevision?: number;
  stage: FirstCutStage;
  progress: number;
  detail: string;
  stepStatuses?: FirstCutStepStatus[];
  draftId?: string;
  baseRevisionChanged?: boolean;
  warnings: string[];
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export type BeatSyncModeClient = "gentle" | "balanced" | "energetic";

export interface BeatProposalSuggestionClient {
  clipId: string;
  trackId: string;
  beforeSec: number;
  afterSec: number;
  beforeMs: number;
  afterMs: number;
  deltaMs: number;
  beatTimeSec: number;
  reason: string;
  operation: ProposedOperation;
}

export interface BeatProposalBatchClient {
  proposalId: string;
  projectId: string;
  assetId: string;
  beatMapId: string;
  analysisVersion: string;
  sourceFingerprint: string;
  baseTimelineRevision: number;
  syncMode: BeatSyncModeClient;
  maxSnapSec: number;
  protectedRanges: ProtectedRange[];
  tempoBpm?: number;
  beatsProjected: number;
  suggestions: BeatProposalSuggestionClient[];
  operations: ProposedOperation[];
  proposalHash: string;
  summary: string;
  status: "proposed" | "applied" | "superseded";
  createdAt: string;
}

export async function suggestBeatsApi(
  projectId: string,
  payload: {
    assetId?: string;
    syncMode?: BeatSyncModeClient;
    maxSnapSec?: number;
    lockedRanges?: ProtectedRange[];
  }
): Promise<BeatProposalBatchClient> {
  const res = await fetch(`/api/projects/${projectId}/agent/beat-suggestions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const json: ApiResponse<BeatProposalBatchClient> & { error?: string } = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || `Failed to generate beat suggestions (HTTP ${res.status}).`);
  }
  return json.data;
}

export async function approveBeatProposalApi(
  projectId: string,
  proposalId: string,
  payload: {
    proposalHash: string;
    expectedTimelineRevision: number;
    selectedClipIds?: string[];
  }
): Promise<{
  timeline: Timeline;
  proposal: BeatProposalBatchClient;
  appliedCount: number;
  executionId: string;
}> {
  const res = await fetch(`/api/projects/${projectId}/agent/beat-proposals/${proposalId}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const json = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || `Failed to apply beat proposal (HTTP ${res.status}).`);
  }
  return json.data;
}

export async function startFirstCutApi(
  projectId: string,
  payload: {
    prompt: string;
    clientRequestId?: string;
    format?: "9:16" | "16:9" | "1:1";
    targetDurationSeconds?: number;
    preferences?: Partial<FirstCutPreferences>;
  }
): Promise<FirstCutJobClientDTO> {
  const res = await fetch(`/api/projects/${projectId}/agent/first-cut`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const json: ApiResponse<FirstCutJobClientDTO> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || `Failed to start first-cut job (HTTP ${res.status}).`);
  }
  return json.data;
}

export async function getFirstCutJobApi(
  projectId: string,
  jobId: string
): Promise<FirstCutJobClientDTO> {
  const res = await fetch(`/api/projects/${projectId}/agent/first-cut/${jobId}`);
  const json: ApiResponse<FirstCutJobClientDTO> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || `Failed to fetch first-cut job (HTTP ${res.status}).`);
  }
  return json.data;
}

export async function getLatestFirstCutJobApi(
  projectId: string
): Promise<FirstCutJobClientDTO | null> {
  const res = await fetch(`/api/projects/${projectId}/agent/first-cut/latest`);
  if (res.status === 404) return null;
  const json: ApiResponse<FirstCutJobClientDTO | null> = await res.json();
  if (!res.ok) {
    throw new Error(json.error || `Failed to fetch latest first-cut job (HTTP ${res.status}).`);
  }
  return json.data ?? null;
}

export async function cancelFirstCutJobApi(
  projectId: string,
  jobId: string
): Promise<FirstCutJobClientDTO> {
  const res = await fetch(`/api/projects/${projectId}/agent/first-cut/${jobId}/cancel`, {
    method: "POST"
  });
  const json: ApiResponse<FirstCutJobClientDTO> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || `Failed to cancel first-cut job (HTTP ${res.status}).`);
  }
  return json.data;
}
