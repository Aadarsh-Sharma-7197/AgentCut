import { portraitBand } from "./visual-direction.js";
import { directStock } from "./auto-stock.js";
import crypto from "node:crypto";
import fs from "node:fs";
import { Collection, ObjectId } from "mongodb";
import {
  executeEditingPlan,
  type CreativeDraft,
  type CreativeDraftVariant,
  type ProtectedRange,
  type ReferenceStyleAnalysis,
  type SceneDetectionArtifact,
  type SilenceDetectionArtifact,
  type TranscriptData
} from "@agentcut/shared";
import { getDB } from "../../config/db.js";
import { resolveAssetAnalysisAudioPath, resolveStoredFilePath } from "../../config/storage.js";
import { getMediaAssetById, getMediaAssetsByProject } from "../media.service.js";
import { ensureLocalObject, mediaObjectKey } from "../object-storage.service.js";
import { findUsableCutawayStart } from "../cutaway-frame-check.service.js";
import { getTimelineByProject } from "../timeline.service.js";
import { getTranscriptionWithTranscript } from "../transcription.service.js";
import { getSceneDetection } from "../scene-detection.service.js";
import { getSilenceDetection } from "../silence-detection.service.js";
import { analyzeReferenceStyle } from "../reference-style.js";
import { detectBeatsFromPcm, type BeatAnalysisResult } from "../beat-analysis.js";
import { getBeatMap } from "../beat-map.service.js";
import { composeCreativeDraft, reviseDraftVariantScoped } from "./creative-planner.service.js";
import { computePlanHash } from "./plan-hash.js";
import {
  approveAgentRequest,
  type ExecutionResultResponse
} from "./agent-request.service.js";
import { getAgentRequestsCollection } from "../../models/agent-request.model.js";
import { AgentNotFoundError, AgentValidationError } from "./agent-errors.js";

interface CreativeDraftDoc extends CreativeDraft {
  _id: ObjectId;
  approvedExecutionId?: string;
}

const COLLECTION_NAME = "creative_drafts";
const getDraftsCol = (): Collection<CreativeDraftDoc> => getDB().collection<CreativeDraftDoc>(COLLECTION_NAME);

export async function initCreativeDraftIndexes(): Promise<void> {
  try {
    const col = getDraftsCol();
    await col.createIndex({ projectId: 1, updatedAt: -1 });
    await col.createIndex({ projectId: 1, id: 1 }, { unique: true });
  } catch (err) {
    console.error("[CreativeDraftService] Index creation failed:", err);
  }
}

export async function deleteCreativeDraftsByProject(projectId: string): Promise<number> {
  const res = await getDraftsCol().deleteMany({ projectId });
  return res.deletedCount;
}

function toDraftDTO(doc: CreativeDraftDoc): CreativeDraft & { stale?: boolean; approvedExecutionId?: string } {
  const { _id: _ignored, ...rest } = doc;
  return rest;
}

async function gatherProjectEvidence(projectId: string, syncBeats = false) {
  const [timeline, assets] = await Promise.all([
    getTimelineByProject(projectId),
    getMediaAssetsByProject(projectId)
  ]);

  if (!timeline) {
    throw new AgentValidationError("Import main footage to initialize a timeline before creating a draft.");
  }

  const transcripts = new Map<string, TranscriptData>();
  const scenes = new Map<string, SceneDetectionArtifact>();
  const silences = new Map<string, SilenceDetectionArtifact>();

  await Promise.all(
    assets.map(async (asset) => {
      const [tx, sc, si] = await Promise.all([
        getTranscriptionWithTranscript(projectId, asset.id).catch(() => null),
        getSceneDetection(projectId, asset.id).catch(() => null),
        getSilenceDetection(projectId, asset.id).catch(() => null)
      ]);
      if (tx?.status === "completed" && tx.transcript) transcripts.set(asset.id, tx.transcript);
      if (sc?.status === "completed") scenes.set(asset.id, sc);
      if (si?.status === "completed") silences.set(asset.id, si);
    })
  );

  // Reference style metrics only (never assets)
  const refAsset = assets.find((a) => a.role === "reference" || a.excludeFromExport);
  let referenceStyle: ReferenceStyleAnalysis | undefined;
  if (refAsset) {
    referenceStyle = await analyzeReferenceStyle(projectId, refAsset.id).catch(() => undefined);
  }

  // Optional beat detection: prefer completed librosa beat_maps cache, then WAV PCM fallback
  let soundtrackBeats: BeatAnalysisResult | undefined;
  const soundtrack = assets.find(
    (a) => a.role === "soundtrack" || (!a.videoCodec && Boolean(a.audioCodec) && a.role !== "reference")
  );
  if (syncBeats && soundtrack) {
    const cachedBeatMap = await getBeatMap(projectId, soundtrack.id).catch(() => null);
    if (cachedBeatMap?.status === "completed") {
      soundtrackBeats = {
        reliable: cachedBeatMap.reliable,
        ...(cachedBeatMap.tempoBpm !== undefined ? { bpm: cachedBeatMap.tempoBpm } : {}),
        beats: cachedBeatMap.beats,
        reason: cachedBeatMap.reason || (cachedBeatMap.reliable ? "Loaded cached librosa beat map." : "Track beats unreliable.")
      };
    } else {
      const wavPath = resolveAssetAnalysisAudioPath(projectId, soundtrack.id);
      if (fs.existsSync(wavPath)) {
        try {
          const buf = fs.readFileSync(wavPath);
          if (buf.length > 44) {
            const pcm = new Int16Array(buf.buffer, buf.byteOffset + 44, Math.floor((buf.length - 44) / 2));
            soundtrackBeats = detectBeatsFromPcm(pcm, 16000);
          }
        } catch {}
      } else {
        soundtrackBeats = {
          reliable: false,
          beats: [],
          reason: "Soundtrack audio analysis pending; beat markers not yet extracted."
        };
      }
    }
  }

  const verifiedCutaways = new Map<string, { sourceStart: number; visuallyConfirmed: boolean; reason?: string }>();
  const cutawayCandidates = assets
    .filter((a) => Boolean(a.videoCodec) && a.role !== "reference" && !a.excludeFromExport && a.role !== "soundtrack")
    .slice(0, 6);
  await Promise.all(
    cutawayCandidates.map(async (asset) => {
      try {
        const rec = await getMediaAssetById(projectId, asset.id);
        if (!rec) return;
        const localPath = resolveStoredFilePath(projectId, rec.storedFileName);
        if (!fs.existsSync(localPath)) {
          await ensureLocalObject(rec.s3Key ?? mediaObjectKey(projectId, rec.storedFileName), localPath).catch(() => {});
        }
        if (!fs.existsSync(localPath)) return;
        const sceneMids = (scenes.get(asset.id)?.scenes ?? []).map((s) => s.start).filter((t) => t > 0);
        const probe = await findUsableCutawayStart(localPath, 0, asset.duration, sceneMids);
        if (probe.visuallyConfirmed) {
          verifiedCutaways.set(asset.id, {
            sourceStart: probe.sourceStart,
            visuallyConfirmed: true,
            ...(probe.reason ? { reason: probe.reason } : {})
          });
        }
      } catch {}
    })
  );

  return { timeline, assets, transcripts, scenes, silences, referenceStyle, soundtrackBeats, verifiedCutaways };
}

export async function createOrReplaceCreativeDraft(
  projectId: string,
  params: {
    prompt: string;
    firstCutJobId?: string;
    autoStock?: boolean;
    semanticReview?: boolean;
    signal?: AbortSignal;
    syncBeatsWithMusic?: boolean;
    suggestBroll?: boolean;
    createMotionGraphics?: boolean;
    format?: "9:16" | "16:9" | "1:1";
    targetDurationSeconds?: number;
    lockedRanges?: ProtectedRange[];
  }
): Promise<CreativeDraft> {
  if (!params.prompt || typeof params.prompt !== "string" || !params.prompt.trim()) {
    throw new AgentValidationError("Prompt is required to create a first cut draft.");
  }
  const ev = await gatherProjectEvidence(projectId, params.syncBeatsWithMusic);
  const main = ev.timeline.tracks.find(t=>t.type==="video" && !t.role && t.enabled!==false)?.clips[0];
  const tx = main && ev.transcripts.get(main.assetId);
  const useStock = params.autoStock === true && params.suggestBroll !== false &&
    !!params.firstCutJobId && !/\b(?:no|without|skip)\s+(?:stock|b-?roll|cutaways?)\b/i.test(params.prompt);
  const shots = useStock && main && tx
    ? await directStock(projectId, main.assetId, tx, params.format ?? "16:9", params.signal, params.semanticReview === true) : [];
  if (params.signal?.aborted) throw new AgentValidationError("First cut canceled.");
  for(const shot of shots.flatMap(s=>[s,...s.alternatives??[]])) if(!ev.assets.some(a=>a.id===shot.asset.id)) ev.assets.push(shot.asset);
  const portraitBands=new Map<string,number>();
  if(params.format==="9:16" && params.createMotionGraphics!==false && main && tx){
    const rec=await getMediaAssetById(projectId,main.assetId);
    if(rec){
      const file=resolveStoredFilePath(projectId,rec.storedFileName);
      for(const cue of tx.segments.filter(c=>/\d|\b(?:built|introducing|launch|created|meet|called)\b/i.test(c.text)).slice(0,6)){
        if(params.signal?.aborted)throw new AgentValidationError("First cut canceled.");
        const anchor=cue.words?.find(w=>/\d/.test(w.word))?.start ?? Math.max(cue.start,cue.end-2);
        const y=await portraitBand(file,anchor,params.signal).catch(()=>0.62);
        portraitBands.set(main.assetId+":"+cue.start,y);
      }
    }
  }
  if(params.signal?.aborted)throw new AgentValidationError("First cut canceled.");
  const draft = composeCreativeDraft({
    portraitBands,
    directedShots: useStock ? shots : undefined,
    projectId,
    baseTimeline: ev.timeline,
    prompt: params.prompt.trim(),
    assets: ev.assets,
    transcripts: ev.transcripts,
    scenes: ev.scenes,
    silences: ev.silences,
    referenceStyle: ev.referenceStyle,
    soundtrackBeats: ev.soundtrackBeats,
    suggestBroll: params.suggestBroll,
    createMotionGraphics: params.createMotionGraphics,
    verifiedCutaways: ev.verifiedCutaways,
    explicitFormat: params.format,
    explicitDuration: params.targetDurationSeconds,
    lockedRanges: params.lockedRanges
  });
  if (params.firstCutJobId) {
    draft.firstCutJobId = params.firstCutJobId;
  }

  const doc: CreativeDraftDoc = { _id: new ObjectId(), ...draft };
  await getDraftsCol().insertOne(doc);
  return draft;
}

export async function getCreativeDraftById(
  projectId: string,
  draftId: string
): Promise<(CreativeDraft & { stale?: boolean; approvedExecutionId?: string }) | null> {
  const doc = await getDraftsCol().findOne({ projectId, id: draftId });
  if (!doc) return null;
  const liveTimeline = await getTimelineByProject(projectId);
  const dto = toDraftDTO(doc);
  const stale = Boolean(liveTimeline && (liveTimeline.revision ?? 1) !== dto.baseRevision);
  return { ...dto, stale };
}

export async function getLatestCreativeDraft(projectId: string): Promise<(CreativeDraft & { stale?: boolean }) | null> {
  const doc = await getDraftsCol().findOne({ projectId }, { sort: { updatedAt: -1 } });
  if (!doc) return null;
  const liveTimeline = await getTimelineByProject(projectId);
  const dto = toDraftDTO(doc);
  const stale = Boolean(liveTimeline && (liveTimeline.revision ?? 1) !== dto.baseRevision);
  return { ...dto, stale };
}

export async function selectDraftVariant(
  projectId: string,
  draftId: string,
  variantId: "A" | "B"
): Promise<CreativeDraft> {
  const doc = await getDraftsCol().findOne({ projectId, id: draftId });
  if (!doc) throw new AgentNotFoundError("Creative draft not found.");
  if (!doc.variants.some((v) => v.id === variantId)) {
    throw new AgentValidationError(`Variant '${variantId}' does not exist in this draft.`);
  }
  const updated = await getDraftsCol().findOneAndUpdate(
    { projectId, id: draftId },
    { $set: { activeVariant: variantId, updatedAt: new Date().toISOString() } },
    { returnDocument: "after" }
  );
  return toDraftDTO(updated!);
}

export async function updateDraftLocks(
  projectId: string,
  draftId: string,
  lockedRanges: ProtectedRange[]
): Promise<CreativeDraft> {
  const doc = await getDraftsCol().findOne({ projectId, id: draftId });
  if (!doc) throw new AgentNotFoundError("Creative draft not found.");
  const sanitized = lockedRanges
    .filter((r) => r && Number.isFinite(r.timelineStart) && Number.isFinite(r.timelineEnd) && r.timelineEnd > r.timelineStart && r.timelineStart >= 0)
    .map((r) => ({
      id: r.id || crypto.randomUUID(),
      timelineStart: Math.round(r.timelineStart * 1000) / 1000,
      timelineEnd: Math.round(r.timelineEnd * 1000) / 1000,
      reason: r.reason,
      lockVideo: r.lockVideo !== false,
      lockAudio: r.lockAudio !== false,
      lockCaptions: r.lockCaptions !== false,
      lockEffects: r.lockEffects !== false
    }));

  const updated = await getDraftsCol().findOneAndUpdate(
    { projectId, id: draftId },
    { $set: { lockedRanges: sanitized, "brief.protectedRanges": sanitized, updatedAt: new Date().toISOString() } },
    { returnDocument: "after" }
  );
  return toDraftDTO(updated!);
}

export async function reviseCreativeDraft(
  projectId: string,
  draftId: string,
  instruction: string
): Promise<{ draft: CreativeDraft; summary: string; affectedRange: { start: number; end: number } }> {
  const doc = await getDraftsCol().findOne({ projectId, id: draftId });
  if (!doc) throw new AgentNotFoundError("Creative draft not found.");
  if (!instruction.trim()) throw new AgentValidationError("Revision instruction cannot be empty.");

  const ev = await gatherProjectEvidence(projectId);
  const res = reviseDraftVariantScoped({
    draft: toDraftDTO(doc),
    instruction: instruction.trim(),
    baseTimeline: ev.timeline,
    assets: ev.assets,
    transcripts: ev.transcripts
  });

  await getDraftsCol().updateOne(
    { projectId, id: draftId },
    { $set: { variants: res.draft.variants, updatedAt: res.draft.updatedAt } }
  );

  return res;
}

export async function swapCutawayOnDraft(
  projectId: string,
  draftId: string,
  input: {
    beatId: string;
    action: "swap" | "remove" | "adjust" | "lock";
    newAssetId?: string;
    timelineStart?: number;
    duration?: number;
    locked?: boolean;
  }
): Promise<CreativeDraft> {
  const doc = await getDraftsCol().findOne({ projectId, id: draftId });
  if (!doc) throw new AgentNotFoundError("Creative draft not found.");

  const ev = await gatherProjectEvidence(projectId);
  const activeIdx = Math.max(0, doc.variants.findIndex((v) => v.id === doc.activeVariant));
  const variant = doc.variants[activeIdx];
  const placementIdx = variant.cutawayPlacements.findIndex((p) => p.beatId === input.beatId);
  const existingPlacement = placementIdx >= 0 ? variant.cutawayPlacements[placementIdx] : undefined;

  if (input.action !== "lock") {
    const overlapsLock = (start: number, duration: number) =>
      doc.lockedRanges.some(r => start < r.timelineEnd && start + duration > r.timelineStart);
    if (existingPlacement && overlapsLock(existingPlacement.timelineStart, existingPlacement.duration)) {
      throw new AgentValidationError("Unlock the protected range before editing this cutaway.");
    }
  }
  let nextOps = variant.operations.map((o) => ({ ...o, params: { ...o.params }, timeRange: o.timeRange ? { ...o.timeRange } : undefined }));
  const nextPlacements = variant.cutawayPlacements.map((p) => ({ ...p }));

  if (input.action === "lock" && existingPlacement) {
    nextPlacements[placementIdx] = { ...existingPlacement, locked: input.locked ?? !existingPlacement.locked };
  } else if (input.action === "remove") {
    if (existingPlacement?.locked) {
      throw new AgentValidationError("This cutaway is locked. Unlock it before removing.");
    }
    const targetStart = existingPlacement?.timelineStart ?? input.timelineStart;
    if (!existingPlacement || targetStart === undefined) throw new AgentValidationError("Cutaway not found.");
    nextOps = nextOps.filter(
      (o) =>
        o.type !== "add_broll_overlay" ||
        (targetStart !== undefined && Math.abs((o.timeRange?.timelineStart ?? -1) - targetStart) > 0.05)
    );
    if (placementIdx >= 0) nextPlacements[placementIdx] = { ...existingPlacement!, selected: undefined };
  } else if (input.action === "swap" || input.action === "adjust") {
    if (existingPlacement?.locked) {
      throw new AgentValidationError("This cutaway is locked. Unlock it before editing.");
    }
    const chosenAssetId = input.newAssetId ?? existingPlacement?.selected?.assetId;
    const chosenAsset = ev.assets.find((a) => a.id === chosenAssetId);
    if (!chosenAsset || chosenAsset.role === "reference" || chosenAsset.excludeFromExport || chosenAsset.role === "soundtrack" || !chosenAsset.videoCodec) {
      throw new AgentValidationError("Selected cutaway asset is unavailable or cannot be used as visual B-roll.");
    }
    const tStart = input.timelineStart ?? existingPlacement?.timelineStart ?? 2.0;
    const candidate=existingPlacement?.alternatives.find(a=>a.assetId===chosenAsset.id);
    const sourceStart=candidate?.sourceStart ?? 0;
    const dur = Math.min(chosenAsset.duration-sourceStart, Math.max(0.8,input.duration ?? existingPlacement?.duration ?? 3.5));
    if(dur<0.8)throw new AgentValidationError("Insufficient footage at the selected in-point.");
    const previous=nextOps.find(o=>o.type==="add_broll_overlay" && o.timeRange?.timelineStart===existingPlacement?.timelineStart);

    if (doc.lockedRanges.some(r => tStart < r.timelineEnd && tStart + dur > r.timelineStart)) {
      throw new AgentValidationError("Destination overlaps a protected range.");
    }
    // Replace or insert add_broll_overlay
    nextOps = nextOps.filter((o) => o.type !== "add_broll_overlay" || Math.abs((o.timeRange?.timelineStart ?? -1) - (existingPlacement?.timelineStart ?? tStart)) > 0.05);
    nextOps.push({
      id: crypto.randomUUID(),
      type: "add_broll_overlay",
      assetId: chosenAsset.id,
      timeRange: { sourceStart, sourceEnd: sourceStart+dur, timelineStart: tStart },
      params: previous?.params ?? {},
      description: `Overlay '${chosenAsset.originalName}' at ${tStart.toFixed(1)}s`
    });
    if (placementIdx >= 0) {
      nextPlacements[placementIdx] = {
        ...existingPlacement!,
        timelineStart: tStart,
        duration: dur,
        selected: {
          assetId: chosenAsset.id,
          assetName: chosenAsset.originalName,
          sourceStart,
          sourceEnd: sourceStart+dur,
          score: candidate?.score ?? 1.0,
          reason: input.action === "swap" ? "Manually chosen cutaway" : "Adjusted placement",
          visuallyConfirmed: true
        }
      };
    }
  }

  const execRes = executeEditingPlan(ev.timeline, { operations: nextOps }, { assets: ev.assets, transcripts: ev.transcripts });
  if (!execRes.success) {
    throw new AgentValidationError(execRes.error || "Updated cutaway could not be placed at that range.");
  }

  const planId = crypto.randomUUID();
  const planHash = computePlanHash({
    requestId: variant.editingPlan.requestId,
    projectId,
    planId,
    targetTimelineRevision: doc.baseRevision,
    operations: nextOps
  });

  const nextVar: CreativeDraftVariant = {
    ...variant,
    cutawayPlacements: nextPlacements,
    operations: nextOps,
    timelinePreview: execRes.timeline,
    editingPlan: { ...variant.editingPlan, id: planId, planHash, operations: nextOps, status: "proposed" },
    planHash
  };

  const nextVariants = doc.variants.map((v, i) => (i === activeIdx ? nextVar : v));
  const updated = await getDraftsCol().findOneAndUpdate(
    { projectId, id: draftId },
    { $set: { variants: nextVariants, updatedAt: new Date().toISOString() } },
    { returnDocument: "after" }
  );
  return toDraftDTO(updated!);
}

export async function approveCreativeDraft(
  projectId: string,
  draftId: string,
  input: { variantId?: "A" | "B"; planHash: string; expectedTimelineRevision: number }
): Promise<ExecutionResultResponse> {
  const doc = await getDraftsCol().findOne({ projectId, id: draftId });
  if (!doc) throw new AgentNotFoundError("Creative draft not found.");
  if (doc.approvedExecutionId) {
    throw new AgentValidationError("This draft has already been applied.");
  }

  const targetVar = doc.variants.find((v) => v.id === (input.variantId ?? doc.activeVariant));
  if (!targetVar) throw new AgentValidationError("Requested draft variant was not found.");

  const requestId = targetVar.editingPlan.requestId;
  const reqCol = getAgentRequestsCollection();
  const now = new Date();
  await reqCol.updateOne(
    { requestId, projectId },
    {
      $setOnInsert: {
        _id: new ObjectId(),
        requestId,
        projectId,
        prompt: doc.brief.objective,
        status: "awaiting_approval",
        events: [],
        createdAt: now
      },
      $set: {
        editingPlan: {
          ...targetVar.editingPlan,
          status: "proposed",
          planHash: targetVar.planHash
        },
        updatedAt: now
      }
    },
    { upsert: true }
  );

  const result = await approveAgentRequest(projectId, requestId, {
    planHash: input.planHash,
    expectedTimelineRevision: input.expectedTimelineRevision
  });

  await getDraftsCol().updateOne(
    { projectId, id: draftId },
    {
      $set: {
        activeVariant: targetVar.id,
        approvedExecutionId: result.receipt.executionId,
        updatedAt: new Date().toISOString()
      }
    }
  );

  return result;
}
