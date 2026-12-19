export type AgentRequestStatus =
  | "queued"
  | "processing"
  | "awaiting_approval"
  | "executing"
  | "completed"
  | "failed"
  | "canceled";

export type AgentEventType =
  | "request_queued"
  | "request_started"
  | "iteration_started"
  | "tool_call_started"
  | "tool_call_completed"
  | "tool_call_failed"
  | "approval_requested"
  | "approval_granted"
  | "approval_rejected"
  | "execution_started"
  | "execution_completed"
  | "execution_failed"
  | "request_completed"
  | "request_failed"
  | "request_canceled";

export interface AgentEvent {
  id: string;
  timestamp: string;
  type: AgentEventType;
  message: string;
  data?: Record<string, unknown>;
}

export interface AgentRequestLimits {
  maxIterations: number;
  maxToolCalls: number;
  timeoutMs: number;
}

export interface AgentApprovalAction {
  toolName: string;
  params: Record<string, unknown>;
  description?: string;
}

export type ProposedOperationType =
  | "remove_silence"
  | "split_clip"
  | "trim_clip"
  | "move_clip"
  | "delete_clip"
  | "insert_source_range"
  | "add_music_bed"
  | "set_audio_mix"
  | "set_clip_effects"
  | "edit_caption"
  | "add_broll_overlay"
  | "add_floating_captions"
  | "add_motion_item"
  | "update_motion_item"
  | "remove_motion_item";

export const SUPPORTED_PROPOSED_OPERATIONS = [
  "remove_silence",
  "split_clip",
  "trim_clip",
  "move_clip",
  "delete_clip",
  "insert_source_range",
  "add_music_bed",
  "set_audio_mix",
  "set_clip_effects",
  "edit_caption",
  "add_broll_overlay",
  "add_floating_captions",
  "add_motion_item",
  "update_motion_item",
  "remove_motion_item"
] as const;

export type PlanStatus =
  | "proposed"
  | "approved"
  | "rejected"
  | "applied";

export interface PlanEvidenceReference {
  type: "speech" | "silence" | "scene";
  assetId: string;
  start?: number;
  end?: number;
  snippet?: string;
  frameUrl?: string;
}

export interface ProposedOperation {
  id: string;
  type: ProposedOperationType;
  description: string;
  explanation?: string;
  assetId?: string;
  trackId?: string;
  clipId?: string;
  timeRange?: {
    sourceStart?: number;
    sourceEnd?: number;
    timelineStart?: number;
    timelineEnd?: number;
  };
  params: Record<string, unknown>;
  evidence?: PlanEvidenceReference[];
}

export interface ExecutionReceipt {
  executionId: string;
  targetTimelineRevision: number;
  committedTimelineRevision: number;
  startedAt: string;
  committedAt?: string;
  operationsApplied: number;
  status: "executing" | "committed" | "failed";
  error?: string;
}

export interface AgentEditingPlan {
  id: string;
  requestId: string;
  projectId: string;
  timelineId?: string;
  targetTimelineRevision?: number;
  planHash?: string;
  summary: string;
  operations: ProposedOperation[];
  warnings?: string[];
  assumptions?: string[];
  status: PlanStatus;
  createdAt: string;
}

export interface AgentApprovalPlan {
  description: string;
  proposedActions: AgentApprovalAction[];
  estimatedImpact?: string;
  editingPlan?: AgentEditingPlan;
}

export interface AgentResult {
  summary?: string;
  output?: Record<string, unknown>;
}

export type AgentStepDecision =
  | { type: "tool_call"; toolName: string; params: Record<string, unknown> }
  | { type: "ask_approval"; plan: AgentApprovalPlan; editingPlan?: AgentEditingPlan }
  | { type: "finish"; result: AgentResult }
  | { type: "fail"; error: string };


export interface AgentRequest {
  id: string;
  projectId: string;
  prompt: string;
  status: AgentRequestStatus;
  iterations: number;
  toolCallsCount: number;
  limits: AgentRequestLimits;
  events: AgentEvent[];
  approvalPlan?: AgentApprovalPlan;
  editingPlan?: AgentEditingPlan;
  executionReceipt?: ExecutionReceipt;
  result?: AgentResult;
  error?: string;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  completedAt?: string;
}

export interface EditorSelection {
  playhead: number;
  revision: number;
  sourceId?: string;
  clipId?: string;
  selectedMotionId?: string;
  selectedTimelineRange?: { start: number; end: number };
  captionSegmentId?:number;
  visibleSourceIds: string[];
}

export function planRequiresExplicitReview(
  operations: readonly ProposedOperation[],
  timeline?: import("../timeline/types.js").Timeline | null
): { required: boolean; reason?: string } {
  if (!Array.isArray(operations) || operations.length === 0) {
    return { required: false };
  }
  for (const op of operations) {
    if (op.type === "add_motion_item" || op.type === "remove_motion_item") {
      return { required: true, reason: "Adding or removing motion graphics requires explicit approval." };
    }
    if (op.type === "remove_silence") {
      return { required: true, reason: "Removing dialogue or silence intervals requires explicit approval." };
    }
    if (op.type === "delete_clip") {
      return { required: true, reason: "Deleting clips requires explicit approval." };
    }
    if (op.type === "insert_source_range" && op.params?.ripple === true) {
      return { required: true, reason: "Ripple-inserting source footage shifts later clips and requires explicit approval." };
    }
    if (op.type === "edit_caption" && timeline?.settings?.captionEdits?.length) {
      const segId = op.params?.segmentId;
      if (timeline.settings.captionEdits.some((e) => e.assetId === op.assetId && e.segmentId === segId)) {
        return { required: true, reason: "Modifying manually edited captions requires explicit approval." };
      }
    }
  }
  if (operations.length >= 3) {
    return { required: true, reason: "Multi-step timeline restructuring requires explicit approval." };
  }
  if (timeline?.settings?.protectedRanges?.length) {
    for (const op of operations) {
      const tr = op.timeRange;
      if (tr?.timelineStart !== undefined) {
        const end = tr.timelineEnd ?? tr.timelineStart + (Number(op.params?.duration) || 1);
        if (timeline.settings.protectedRanges.some((pr) => tr.timelineStart! < pr.timelineEnd && end > pr.timelineStart)) {
          return { required: true, reason: "Changes near locked timeline ranges require explicit approval." };
        }
      }
    }
  }
  return { required: false };
}

export interface CreateAgentRequestDTO {
  selection?: EditorSelection;
  replyTo?: string;
  prompt: string;
  maxIterations?: number;
  maxToolCalls?: number;
  timeoutMs?: number;
}

export const VALID_STATUS_TRANSITIONS: Record<AgentRequestStatus, readonly AgentRequestStatus[]> = {
  queued: ["processing", "canceled"],
  processing: ["awaiting_approval", "completed", "failed", "canceled"],
  awaiting_approval: ["executing", "processing", "completed", "failed", "canceled"],
  executing: ["completed", "failed", "canceled"],
  completed: [],
  failed: [],
  canceled: []
};

export function isValidAgentStatusTransition(
  from: AgentRequestStatus,
  to: AgentRequestStatus
): boolean {
  return VALID_STATUS_TRANSITIONS[from]?.includes(to) ?? false;
}

export const AGENT_SAFETY_LIMITS = {
  DEFAULT_MAX_ITERATIONS: 10,
  MIN_MAX_ITERATIONS: 1,
  MAX_MAX_ITERATIONS: 50,
  DEFAULT_MAX_TOOL_CALLS: 25,
  MIN_MAX_TOOL_CALLS: 1,
  MAX_MAX_TOOL_CALLS: 100,
  DEFAULT_TIMEOUT_MS: 60000,
  MIN_TIMEOUT_MS: 1000,
  MAX_TIMEOUT_MS: 300000,
  MAX_PROMPT_LENGTH: 4000
} as const;

