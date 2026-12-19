import crypto from "node:crypto";
import { Collection, ObjectId } from "mongodb";
import {
  executeEditingPlan,
  projectSourceBeatsToTimeline,
  snapTimeToVisibleBeats,
  type ProtectedRange,
  type ProposedOperation,
  type Timeline,
  type TimelineBeatMarker
} from "@agentcut/shared";
import { getDB } from "../../config/db.js";
import { versions } from "../../routes/version.routes.js";
import { getMediaAssetsByProject } from "../media.service.js";
import { getTimelineByProject, saveTimelineCAS } from "../timeline.service.js";
import { getBeatMap } from "../beat-map.service.js";
import { assertProtectedRangesNotViolated } from "./agent-request.service.js";
import {
  AgentNotFoundError,
  AgentValidationError,
  PlanHashMismatchError,
  StaleTimelineRevisionError
} from "./agent-errors.js";
import { computePlanHash } from "./plan-hash.js";

export type BeatSyncMode = "gentle" | "balanced" | "energetic";

export interface BeatLockRange {
  start: number;
  end: number;
}

export interface BeatSyncSuggestion {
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

export interface BeatPlannerResult {
  suggestions: BeatSyncSuggestion[];
  summary: string;
}

export interface BeatProposalBatch {
  proposalId: string;
  projectId: string;
  assetId: string;
  beatMapId: string;
  analysisVersion: string;
  sourceFingerprint: string;
  baseTimelineRevision: number;
  syncMode: BeatSyncMode;
  maxSnapSec: number;
  protectedRanges: ProtectedRange[];
  tempoBpm?: number;
  beatsProjected: number;
  suggestions: BeatSyncSuggestion[];
  operations: ProposedOperation[];
  proposalHash: string;
  summary: string;
  status: "proposed" | "applied" | "superseded";
  createdAt: string;
}

interface BeatProposalDoc extends BeatProposalBatch {
  _id: ObjectId;
  appliedExecutionId?: string;
}

const COLLECTION_NAME = "beat_proposals";

function getProposalsCol(): Collection<BeatProposalDoc> {
  return getDB().collection<BeatProposalDoc>(COLLECTION_NAME);
}

export async function initBeatProposalIndexes(): Promise<void> {
  try {
    const col = getProposalsCol();
    await col.createIndex({ projectId: 1, proposalId: 1 }, { unique: true });
    await col.createIndex({ projectId: 1, createdAt: -1 });
  } catch (err) {
    console.error("[BeatPlanner] Failed to create beat_proposals indexes:", err);
  }
}

export function resolveToleranceForSyncMode(mode: BeatSyncMode = "gentle", overrideSec?: number): number {
  if (typeof overrideSec === "number" && Number.isFinite(overrideSec)) {
    return Math.min(0.5, Math.max(0.04, overrideSec));
  }
  switch (mode) {
    case "energetic":
      return 0.42;
    case "balanced":
      return 0.25;
    case "gentle":
    default:
      return 0.18;
  }
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function normalizeProtectedRanges(
  timeline: Timeline,
  extra?: readonly (ProtectedRange | BeatLockRange)[]
): ProtectedRange[] {
  const merged: ProtectedRange[] = [...(timeline.settings.protectedRanges ?? [])];
  for (const r of extra ?? []) {
    const timelineStart = "timelineStart" in r ? r.timelineStart : r.start;
    const timelineEnd = "timelineEnd" in r ? r.timelineEnd : r.end;
    if (
      typeof timelineStart === "number" &&
      typeof timelineEnd === "number" &&
      Number.isFinite(timelineStart) &&
      Number.isFinite(timelineEnd) &&
      timelineStart >= 0 &&
      timelineEnd > timelineStart
    ) {
      merged.push({
        id: "id" in r && r.id ? r.id : `lock_${timelineStart}_${timelineEnd}`,
        timelineStart,
        timelineEnd,
        reason: "reason" in r ? r.reason : "Locked timeline range",
        lockVideo: "lockVideo" in r ? r.lockVideo !== false : true,
        lockAudio: "lockAudio" in r ? r.lockAudio !== false : true,
        lockCaptions: "lockCaptions" in r ? r.lockCaptions !== false : true,
        lockEffects: "lockEffects" in r ? r.lockEffects !== false : true
      });
    }
  }
  return merged;
}

function overlapsProtected(start: number, end: number, ranges: readonly ProtectedRange[]): boolean {
  return ranges.some((r) => start < r.timelineEnd - 0.001 && end > r.timelineStart + 0.001);
}

/**
 * Generates conservative, deterministic beat-alignment suggestions across B-roll cutaways,
 * checking BOTH existing clip interval and proposed destination interval against protected ranges.
 */
export function suggestBeatSyncedEdits(
  timeline: Timeline,
  timelineBeats: readonly TimelineBeatMarker[],
  options?: {
    syncMode?: BeatSyncMode;
    maxSnapSec?: number;
    maxSuggestions?: number;
    lockedRanges?: readonly (ProtectedRange | BeatLockRange)[];
  }
): BeatPlannerResult {
  if (!timelineBeats || timelineBeats.length === 0) {
    return {
      suggestions: [],
      summary: "No reliable projected beats are available on active music tracks."
    };
  }

  const syncMode = options?.syncMode ?? "gentle";
  const maxSnapSec = resolveToleranceForSyncMode(syncMode, options?.maxSnapSec);
  const maxSuggestions = Math.max(
    1,
    Math.min(syncMode === "energetic" ? 6 : 3, options?.maxSuggestions ?? (syncMode === "energetic" ? 6 : 3))
  );
  const protectedRanges = normalizeProtectedRanges(timeline, options?.lockedRanges);
  const suggestions: BeatSyncSuggestion[] = [];

  for (const track of timeline.tracks) {
    if (track.enabled === false || track.type !== "video" || track.role !== "broll") continue;
    const sorted = [...track.clips].sort((a, b) => a.timelineStart - b.timelineStart);

    for (let i = 0; i < sorted.length && suggestions.length < maxSuggestions; i++) {
      const clip = sorted[i];
      const clipDur = clip.sourceEnd - clip.sourceStart;
      const clipEnd = clip.timelineStart + clipDur;

      // Protect original interval
      if (overlapsProtected(clip.timelineStart, clipEnd, protectedRanges)) continue;

      const snap = snapTimeToVisibleBeats(clip.timelineStart, timelineBeats, maxSnapSec);
      if (!snap.snapped || !snap.beat) continue;

      const deltaSec = round3(snap.time - clip.timelineStart);
      if (Math.abs(deltaSec) < 0.015) continue;

      const proposedEnd = round3(snap.time + clipDur);
      // Protect proposed destination interval (prevents sliding INTO a locked range)
      if (overlapsProtected(snap.time, proposedEnd, protectedRanges)) continue;

      const prevEnd = i > 0 ? sorted[i - 1].timelineStart + (sorted[i - 1].sourceEnd - sorted[i - 1].sourceStart) : 0;
      const nextStart = i + 1 < sorted.length ? sorted[i + 1].timelineStart : Number.POSITIVE_INFINITY;
      if (snap.time < prevEnd - 0.001 || proposedEnd > nextStart + 0.001) {
        continue;
      }

      const beforeMs = Math.round(clip.timelineStart * 1000);
      const afterMs = Math.round(snap.time * 1000);
      const deltaMs = afterMs - beforeMs;
      const sign = deltaMs >= 0 ? "+" : "";

      suggestions.push({
        clipId: clip.id,
        trackId: track.id,
        beforeSec: round3(clip.timelineStart),
        afterSec: snap.time,
        beforeMs,
        afterMs,
        deltaMs,
        beatTimeSec: snap.beat.timelineTime,
        reason: `Align '${clip.name || clip.id}' from ${clip.timelineStart.toFixed(2)}s -> ${snap.time.toFixed(2)}s (${sign}${deltaMs}ms onto beat ${snap.beat.timelineTime.toFixed(2)}s).`,
        operation: {
          id: `op_beat_${clip.id}`,
          type: "move_clip",
          description: `Align B-roll '${clip.name || clip.id}' onto beat at ${snap.time.toFixed(2)}s (${sign}${deltaMs}ms)`,
          trackId: track.id,
          clipId: clip.id,
          timeRange: { timelineStart: snap.time },
          params: {
            newTimelineStart: snap.time,
            beforeMs,
            afterMs,
            beatTime: snap.beat.timelineTime
          }
        }
      });
    }
  }

  return {
    suggestions,
    summary:
      suggestions.length > 0
        ? `Prepared ${suggestions.length} beat-synced cutaway adjustment(s) (${syncMode} mode, ±${Math.round(maxSnapSec * 1000)}ms).`
        : `B-roll cutaways already align or no safe non-locked candidates fall within ±${Math.round(maxSnapSec * 1000)}ms.`
  };
}

export async function createSignedBeatProposal(
  projectId: string,
  params: {
    assetId?: string;
    syncMode?: BeatSyncMode;
    maxSnapSec?: number;
    lockedRanges?: Array<ProtectedRange | BeatLockRange>;
  }
): Promise<BeatProposalBatch> {
  const timeline = await getTimelineByProject(projectId);
  if (!timeline) {
    throw new AgentNotFoundError("Timeline not found for project.");
  }

  const targetAssetId =
    (typeof params.assetId === "string" ? params.assetId.trim() : "") ||
    timeline.tracks.find((t) => t.role === "music" && t.enabled !== false && t.clips.length > 0)?.clips[0]?.assetId ||
    "";
  if (!targetAssetId) {
    throw new AgentValidationError("Select an audio or music asset to suggest beat-synced edits.");
  }

  const beatMap = await getBeatMap(projectId, targetAssetId);
  const syncMode: BeatSyncMode =
    params.syncMode === "balanced" || params.syncMode === "energetic" ? params.syncMode : "gentle";
  const maxSnapSec = resolveToleranceForSyncMode(syncMode, params.maxSnapSec);
  const baseRevision = timeline.revision ?? 1;
  const protectedRanges = normalizeProtectedRanges(timeline, params.lockedRanges);

  if (!beatMap || beatMap.status !== "completed" || !beatMap.reliable || beatMap.beats.length === 0) {
    return {
      proposalId: `bp_empty_${crypto.randomUUID()}`,
      projectId,
      assetId: targetAssetId,
      beatMapId: beatMap?.id ?? "",
      analysisVersion: beatMap?.analysisVersion ?? "librosa-beats-v1",
      sourceFingerprint: beatMap?.sourceFingerprint ?? "",
      baseTimelineRevision: baseRevision,
      syncMode,
      maxSnapSec,
      protectedRanges,
      beatsProjected: 0,
      suggestions: [],
      operations: [],
      proposalHash: "",
      summary: beatMap?.reason || "No reliable beats detected for this asset yet.",
      status: "proposed",
      createdAt: new Date().toISOString()
    };
  }

  const projected = projectSourceBeatsToTimeline(timeline, targetAssetId, beatMap.beats);
  const plan = suggestBeatSyncedEdits(timeline, projected, {
    syncMode,
    maxSnapSec,
    lockedRanges: protectedRanges
  });

  const proposalId = `bp_${crypto.randomUUID()}`;
  const operations = plan.suggestions.map((s) => s.operation);
  const proposalHash = operations.length
    ? computePlanHash({
        planId: proposalId,
        requestId: proposalId,
        projectId,
        targetTimelineRevision: baseRevision,
        operations
      })
    : "";

  const batch: BeatProposalBatch = {
    proposalId,
    projectId,
    assetId: targetAssetId,
    beatMapId: beatMap.id,
    analysisVersion: beatMap.analysisVersion,
    sourceFingerprint: beatMap.sourceFingerprint,
    baseTimelineRevision: baseRevision,
    syncMode,
    maxSnapSec,
    protectedRanges,
    ...(beatMap.tempoBpm !== undefined ? { tempoBpm: beatMap.tempoBpm } : {}),
    beatsProjected: projected.length,
    suggestions: plan.suggestions,
    operations,
    proposalHash,
    summary: plan.summary,
    status: "proposed",
    createdAt: new Date().toISOString()
  };

  if (operations.length > 0) {
    await getProposalsCol().insertOne({ _id: new ObjectId(), ...batch });
  }
  return batch;
}

export async function approveBeatProposalBatch(
  projectId: string,
  proposalId: string,
  input: {
    proposalHash: string;
    expectedTimelineRevision: number;
    selectedClipIds?: string[];
  }
): Promise<{ timeline: Timeline; proposal: BeatProposalBatch; appliedCount: number; executionId: string }> {
  if (!proposalId || !proposalId.trim()) {
    throw new AgentValidationError("Invalid beat proposal ID.");
  }
  if (!input.proposalHash || typeof input.proposalHash !== "string") {
    throw new PlanHashMismatchError("proposalHash is required.");
  }

  const doc = await getProposalsCol().findOne({ projectId, proposalId });
  if (!doc) {
    throw new AgentNotFoundError("Beat proposal batch not found for this project.");
  }
  if (doc.status !== "proposed") {
    throw new AgentValidationError(`Beat proposal has already been ${doc.status}.`);
  }

  const selectedSet =
    Array.isArray(input.selectedClipIds) && input.selectedClipIds.length > 0
      ? new Set(input.selectedClipIds)
      : null;
  const chosenSuggestions = selectedSet
    ? doc.suggestions.filter((s) => selectedSet.has(s.clipId))
    : doc.suggestions;

  if (chosenSuggestions.length === 0) {
    throw new AgentValidationError("Select at least one beat-synced adjustment to apply.");
  }

  const fullHash = computePlanHash({
    planId: doc.proposalId,
    requestId: doc.proposalId,
    projectId,
    targetTimelineRevision: doc.baseTimelineRevision,
    operations: doc.operations
  });
  const selectedOps = chosenSuggestions.map((s) => s.operation);
  const selectedHash = computePlanHash({
    planId: doc.proposalId,
    requestId: doc.proposalId,
    projectId,
    targetTimelineRevision: doc.baseTimelineRevision,
    operations: selectedOps
  });

  if (doc.proposalHash !== fullHash) {
    throw new PlanHashMismatchError("Stored beat proposal hash mismatch.");
  }
  if (input.proposalHash !== fullHash && (!selectedSet || input.proposalHash !== selectedHash)) {
    throw new PlanHashMismatchError("Provided proposalHash does not match the reviewed beat proposal.");
  }

  const liveTimeline = await getTimelineByProject(projectId);
  if (!liveTimeline) {
    throw new AgentNotFoundError("Timeline not found for project.");
  }
  const liveRevision = liveTimeline.revision ?? 1;
  if (input.expectedTimelineRevision !== doc.baseTimelineRevision || liveRevision !== doc.baseTimelineRevision) {
    throw new StaleTimelineRevisionError({
      expectedRevision: doc.baseTimelineRevision,
      actualRevision: liveRevision
    });
  }

  const currentBeatMap = await getBeatMap(projectId, doc.assetId);
  if (
    !currentBeatMap ||
    currentBeatMap.status !== "completed" ||
    currentBeatMap.id !== doc.beatMapId ||
    currentBeatMap.sourceFingerprint !== doc.sourceFingerprint
  ) {
    throw new AgentValidationError("The soundtrack or beat map changed after this proposal was created. Re-run Suggest synced cuts.");
  }

  for (const sug of chosenSuggestions) {
    const track = liveTimeline.tracks.find((t) => t.id === sug.trackId);
    const clip = track?.clips.find((c) => c.id === sug.clipId);
    if (!clip || Math.abs(clip.timelineStart - sug.beforeSec) > 0.01) {
      throw new AgentValidationError(
        `Clip '${sug.clipId}' moved or was removed since beat suggestions were computed. Regenerate beat suggestions.`
      );
    }
  }

  const assets = await getMediaAssetsByProject(projectId);
  const simResult = executeEditingPlan(
    liveTimeline,
    {
      id: doc.proposalId,
      requestId: doc.proposalId,
      projectId,
      summary: doc.summary,
      operations: selectedOps,
      status: "approved",
      createdAt: doc.createdAt
    },
    { assets }
  );
  if (!simResult.success) {
    throw new AgentValidationError(simResult.error);
  }

  assertProtectedRangesNotViolated(liveTimeline, simResult.timeline, selectedOps, doc.protectedRanges);

  const executionId = `bexec_${crypto.randomUUID()}`;
  const updatedCol = await getProposalsCol().findOneAndUpdate(
    { projectId, proposalId, status: "proposed" },
    { $set: { status: "applied", appliedExecutionId: executionId } },
    { returnDocument: "after" }
  );
  if (!updatedCol) {
    throw new AgentValidationError("Beat proposal was already applied or superseded concurrently.");
  }

  await versions().updateOne(
    { projectId, revision: liveRevision },
    { $setOnInsert: { timeline: liveTimeline, createdAt: new Date() } },
    { upsert: true }
  );

  const committedTimeline = await saveTimelineCAS(
    projectId,
    { tracks: simResult.timeline.tracks, settings: simResult.timeline.settings },
    { expectedRevision: doc.baseTimelineRevision, lastExecutionId: executionId }
  );

  const { _id: _ignored, ...cleanProposal } = updatedCol;
  return {
    timeline: committedTimeline,
    proposal: cleanProposal,
    appliedCount: chosenSuggestions.length,
    executionId
  };
}
