import crypto from "node:crypto";
import { Collection, ObjectId } from "mongodb";
import { DEFAULT_FIRST_CUT_PREFERENCES, type FirstCutPreferences } from "@agentcut/shared";
import { getDB } from "../../config/db.js";
import { getProjectById } from "../project.service.js";
import { getMediaAssetsByProject } from "../media.service.js";
import { getTimelineByProject } from "../timeline.service.js";
import { getTranscription, requestTranscription } from "../transcription.service.js";
import { getSceneDetection, requestSceneDetection } from "../scene-detection.service.js";
import { getBeatMap, requestBeatDetection } from "../beat-map.service.js";
import { requestAudioExtraction } from "../audio-extraction.service.js";
import { createOrReplaceCreativeDraft } from "./draft.service.js";
import { AgentNotFoundError, AgentValidationError } from "./agent-errors.js";
import { enqueueFirstCutJob } from "../../queues/bullmq.service.js";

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

export type FirstCutStepStatusValue = "pending" | "running" | "completed" | "warning" | "failed" | "skipped";

export interface FirstCutStepStatus {
  key: string;
  label: string;
  status: FirstCutStepStatusValue;
  detail?: string;
}

export interface FirstCutJobDTO {
  id: string;
  projectId: string;
  clientRequestId?: string;
  prompt: string;
  format?: "9:16" | "16:9" | "1:1";
  targetDurationSeconds?: number;
  preferences: FirstCutPreferences;
  baseTimelineRevision: number;
  sourceAssetVersions: Record<string, string>;
  workerId?: string;
  attempts: number;
  stage: FirstCutStage;
  progress: number;
  detail: string;
  stepStatuses: FirstCutStepStatus[];
  draftId?: string;
  baseRevisionChanged?: boolean;
  warnings: string[];
  error?: string;
  createdAt: string;
  updatedAt: string;
}

interface FirstCutJobDoc extends FirstCutJobDTO {
  _id: ObjectId;
  heartbeatAt?: Date;
}

const COLLECTION_NAME = "first_cut_jobs";
const activeFirstCutControllers = new Map<string, AbortController>();

function getCollection(): Collection<FirstCutJobDoc> {
  return getDB().collection<FirstCutJobDoc>(COLLECTION_NAME);
}

function toDTO(doc: FirstCutJobDoc): FirstCutJobDTO {
  const { _id: _ignored, heartbeatAt: _hb, ...rest } = doc;
  return rest;
}

export async function initFirstCutIndexes(): Promise<void> {
  try {
    const col = getCollection();
    await col.createIndex({ projectId: 1, createdAt: -1 });
    await col.createIndex({ projectId: 1, id: 1 }, { unique: true });
    await col.createIndex({ projectId: 1, clientRequestId: 1 }, { sparse: true });
  } catch (err) {
    console.error("[FirstCutService] Failed to create indexes:", err);
  }
}

async function updateJobStage(
  projectId: string,
  jobId: string,
  stage: FirstCutStage,
  progress: number,
  detail: string,
  extra?: Partial<FirstCutJobDTO>
): Promise<FirstCutJobDTO | null> {
  const updated = await getCollection().findOneAndUpdate(
    { projectId, id: jobId, stage: { $ne: "canceled" } },
    {
      $set: {
        stage,
        progress,
        detail,
        ...extra,
        heartbeatAt: new Date(),
        updatedAt: new Date().toISOString()
      }
    },
    { returnDocument: "after" }
  );
  return updated ? toDTO(updated) : null;
}

export async function getFirstCutJob(projectId: string, jobId: string): Promise<FirstCutJobDTO> {
  const doc = await getCollection().findOne({ projectId, id: jobId });
  if (!doc) {
    throw new AgentNotFoundError(`First-cut job '${jobId}' not found.`);
  }
  return toDTO(doc);
}

export async function getLatestFirstCutJob(projectId: string): Promise<FirstCutJobDTO | null> {
  const doc = await getCollection().findOne({ projectId }, { sort: { createdAt: -1 } });
  return doc ? toDTO(doc) : null;
}

export async function cancelFirstCutJob(projectId: string, jobId: string): Promise<FirstCutJobDTO> {
  const ctrl = activeFirstCutControllers.get(jobId);
  if (ctrl) ctrl.abort();
  const doc = await getCollection().findOneAndUpdate(
    { projectId, id: jobId, stage: { $nin: ["ready_for_review", "failed"] } },
    {
      $set: {
        stage: "canceled",
        detail: "First-cut generation canceled by user.",
        updatedAt: new Date().toISOString()
      }
    },
    { returnDocument: "after" }
  );
  if (!doc) {
    return getFirstCutJob(projectId, jobId);
  }
  return toDTO(doc);
}

export interface StartFirstCutInput {
  prompt: string;
  clientRequestId?: string;
  format?: "9:16" | "16:9" | "1:1";
  targetDurationSeconds?: number;
  waitForAnalysisMs?: number;
  preferences?: Partial<FirstCutPreferences>;
}

function normalizePreferences(prompt: string, input?: Partial<FirstCutPreferences>): FirstCutPreferences {
  const explicitBeatPrompt = /\b(beat[-\s]?sync|sync(?:ed)?\s+(?:to|with)\s+(?:music|beats?)|on[-\s]?beat)\b/i.test(prompt);
  return {
    analyzeSpeech: input?.analyzeSpeech !== undefined ? Boolean(input.analyzeSpeech) : DEFAULT_FIRST_CUT_PREFERENCES.analyzeSpeech,
    detectScenes: input?.detectScenes !== undefined ? Boolean(input.detectScenes) : DEFAULT_FIRST_CUT_PREFERENCES.detectScenes,
    suggestBroll: input?.suggestBroll !== undefined ? Boolean(input.suggestBroll) : DEFAULT_FIRST_CUT_PREFERENCES.suggestBroll,
    createMotionGraphics: input?.createMotionGraphics !== undefined ? Boolean(input.createMotionGraphics) : DEFAULT_FIRST_CUT_PREFERENCES.createMotionGraphics,
    // Strictly opt-in via explicit toggle or explicit beat-sync request
    autoStock: input?.autoStock === true,
    semanticReview: input?.autoStock === true && input.semanticReview === true,
    syncBeatsWithMusic:
      input?.syncBeatsWithMusic !== undefined
        ? Boolean(input.syncBeatsWithMusic)
        : explicitBeatPrompt
  };
}

/**
 * Enqueues a durable First-Cut Orchestration job backed by BullMQ (or isolated local runner when Redis is off).
 * Deduplicates simultaneous duplicate submissions / double clicks idempotently.
 */
export async function startFirstCutJob(
  projectId: string,
  input: StartFirstCutInput
): Promise<FirstCutJobDTO> {
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) {
    throw new AgentValidationError("Prompt is required to orchestrate a first cut.");
  }
  const project = await getProjectById(projectId);
  if (!project) {
    throw new AgentNotFoundError(`Project '${projectId}' not found.`);
  }

  // Idempotency: return active in-flight job if matching clientRequestId or same recent active prompt
  if (input.clientRequestId) {
    const existingByClientId = await getCollection().findOne({ projectId, clientRequestId: input.clientRequestId });
    if (existingByClientId) {
      return toDTO(existingByClientId);
    }
  }
  const activeExisting = await getCollection().findOne({
    projectId,
    prompt,
    stage: { $nin: ["ready_for_review", "failed", "canceled"] }
  });
  if (activeExisting) {
    return toDTO(activeExisting);
  }

  const [timeline, assets] = await Promise.all([
    getTimelineByProject(projectId),
    getMediaAssetsByProject(projectId)
  ]);

  const prefs = normalizePreferences(prompt, input.preferences);
  const jobId = `fc_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  const sourceAssetVersions: Record<string, string> = {};
  for (const a of assets) {
    sourceAssetVersions[a.id] = `${a.fileSize}:${Number(a.duration).toFixed(3)}`;
  }

  const initialSteps: FirstCutStepStatus[] = [
    { key: "uploads", label: "Source uploads verified", status: assets.length > 0 ? "completed" : "pending" },
    { key: "speech", label: "Speech indexed", status: prefs.analyzeSpeech ? "pending" : "skipped" },
    { key: "scenes", label: "Scenes detected", status: prefs.detectScenes ? "pending" : "skipped" },
    {
      key: "beats",
      label: "Music beats analyzed",
      status: prefs.syncBeatsWithMusic ? "pending" : "skipped",
      ...(prefs.syncBeatsWithMusic ? {} : { detail: "Beat synchronization off (opt-in)" })
    },
    { key: "story", label: "Story assembled", status: "pending" },
    { key: "cutaways", label: "Contextual B-roll", status: prefs.suggestBroll ? "pending" : "skipped" },
    { key: "graphics", label: "Motion graphics", status: prefs.createMotionGraphics ? "pending" : "skipped" },
    { key: "captions", label: "Captions prepared", status: "pending" },
    { key: "validation", label: "Timeline validated", status: "pending" }
  ];

  const initialDoc: FirstCutJobDoc = {
    _id: new ObjectId(),
    id: jobId,
    projectId,
    ...(input.clientRequestId ? { clientRequestId: input.clientRequestId } : {}),
    prompt,
    ...(input.format ? { format: input.format } : {}),
    ...(input.targetDurationSeconds !== undefined ? { targetDurationSeconds: input.targetDurationSeconds } : {}),
    preferences: prefs,
    baseTimelineRevision: timeline?.revision ?? 1,
    sourceAssetVersions,
    attempts: 0,
    stage: "waiting_for_uploads",
    progress: 5,
    detail: "Queued for background orchestration...",
    stepStatuses: initialSteps,
    warnings: [],
    heartbeatAt: new Date(),
    createdAt: now,
    updatedAt: now
  };
  await getCollection().insertOne(initialDoc);

  // Dispatch through BullMQ if Redis is configured, otherwise isolated in-memory queue callback (with waitForAnalysisMs honored)
  const waitMs = Math.min(45000, Math.max(500, input.waitForAnalysisMs ?? 15000));
  if (Boolean(process.env.REDIS_URL?.trim())) {
    await enqueueFirstCutJob(projectId, jobId, waitMs);
  } else {
    setImmediate(() => {
      void executeFirstCutJob(projectId, jobId, { waitForAnalysisMs: waitMs, workerId: "local-fallback" });
    });
  }

  return toDTO(initialDoc);
}

/**
 * BullMQ / worker entrypoint for executing a durable First-Cut orchestration job.
 * Safe against concurrent workers, cancellations, server crashes, and stale manual revisions.
 */
export async function executeFirstCutJob(
  projectId: string,
  jobId: string,
  options?: { waitForAnalysisMs?: number; workerId?: string }
): Promise<FirstCutJobDTO | null> {
  const workerId = options?.workerId ?? `worker-${crypto.randomUUID().slice(0, 8)}`;
  const staleCutoff = new Date(Date.now() - 8000);

  // Atomic claim: claim only if unclaimed 'waiting_for_uploads' OR stale interrupted worker
  let claimed = await getCollection().findOneAndUpdate(
    { projectId, id: jobId, stage: "waiting_for_uploads" },
    {
      $set: {
        workerId,
        heartbeatAt: new Date(),
        updatedAt: new Date().toISOString()
      },
      $inc: { attempts: 1 }
    },
    { returnDocument: "after" }
  );

  if (!claimed) {
    claimed = await getCollection().findOneAndUpdate(
      {
        projectId,
        id: jobId,
        stage: { $nin: ["ready_for_review", "failed", "canceled", "waiting_for_uploads"] },
        $or: [
          { heartbeatAt: { $lt: staleCutoff } },
          { heartbeatAt: { $exists: false } }
        ],
        attempts: { $lt: 3 }
      },
      {
        $set: {
          workerId,
          heartbeatAt: new Date(),
          updatedAt: new Date().toISOString()
        },
        $inc: { attempts: 1 }
      },
      { returnDocument: "after" }
    );
  }

  if (!claimed) {
    return await getCollection().findOne({ projectId, id: jobId }).then((d) => (d ? toDTO(d) : null));
  }

  const ctrl = new AbortController();
  activeFirstCutControllers.set(jobId, ctrl);
  const heartbeat = setInterval(() => {
    void getCollection()
      .findOne({ projectId, id: jobId }, { projection: { stage: 1 } })
      .then((doc) => {
        if (!doc || doc.stage === "canceled") {
          ctrl.abort();
          return;
        }
        return getCollection().updateOne(
          { projectId, id: jobId, workerId, stage: { $nin: ["ready_for_review", "failed", "canceled"] } },
          { $set: { heartbeatAt: new Date() } }
        );
      })
      .catch(() => {});
  }, 1500);

  const steps: FirstCutStepStatus[] = claimed.stepStatuses.map((s) => ({ ...s }));
  const setStep = (key: string, status: FirstCutStepStatusValue, detail?: string) => {
    const s = steps.find((item) => item.key === key);
    if (s) {
      s.status = status;
      if (detail !== undefined) s.detail = detail;
    }
  };

  try {
    const assets = await getMediaAssetsByProject(projectId);
    const timeline = await getTimelineByProject(projectId);
    if (!timeline || assets.length === 0) {
      setStep("uploads", "failed", "No media or timeline initialized");
      return await updateJobStage(
        projectId,
        jobId,
        "failed",
        0,
        "Import footage and initialize a timeline before generating a first cut.",
        { stepStatuses: steps, error: "No timeline or uploaded assets available." }
      );
    }

    if (ctrl.signal.aborted) return null;
    const prefs = claimed.preferences ?? DEFAULT_FIRST_CUT_PREFERENCES;
    setStep("uploads", "completed", `${assets.length} asset(s) ready`);
    if (prefs.analyzeSpeech) setStep("speech", "running", "Indexing spoken dialogue");
    if (prefs.detectScenes) setStep("scenes", "running", "Detecting visual scene cuts");
    if (prefs.syncBeatsWithMusic) setStep("beats", "running", "Extracting soundtrack beats");

    await updateJobStage(
      projectId,
      jobId,
      "analyzing",
      20,
      "Running required background audio, speech, and visual scene analyses...",
      { stepStatuses: steps }
    );

    const warnings: string[] = [];
    const mainAndCutaways = assets.filter((a) => a.role !== "reference" && a.role !== "soundtrack");
    const soundtracks = assets.filter((a) => a.role === "soundtrack" || (!a.videoCodec && Boolean(a.audioCodec) && a.role !== "reference"));

    await Promise.allSettled([
      ...mainAndCutaways.map(async (asset) => {
        if (prefs.analyzeSpeech && asset.audioCodec) {
          const tx = await getTranscription(projectId, asset.id).catch(() => null);
          if (!tx || (tx.status !== "completed" && tx.status !== "processing" && tx.status !== "queued")) {
            await requestAudioExtraction(projectId, asset.id).catch(() => null);
            await requestTranscription(projectId, asset.id, { modelName: "base" }).catch(() => null);
          }
        }
        if (prefs.detectScenes && asset.videoCodec) {
          const sc = await getSceneDetection(projectId, asset.id).catch(() => null);
          if (!sc || (sc.status !== "completed" && sc.status !== "detecting")) {
            await requestSceneDetection(projectId, asset.id).catch(() => null);
          }
        }
      }),
      ...(prefs.syncBeatsWithMusic
        ? soundtracks.map(async (track) => {
            const bm = await getBeatMap(projectId, track.id).catch(() => null);
            if (!bm || (bm.status !== "completed" && bm.status !== "processing" && bm.status !== "queued")) {
              await requestBeatDetection(projectId, track.id).catch(() => null);
            }
          })
        : [])
    ]);

    const maxWaitMs = Math.min(45000, Math.max(500, options?.waitForAnalysisMs ?? 15000));
    const deadline = Date.now() + maxWaitMs;
    while (!ctrl.signal.aborted && Date.now() < deadline) {
      let anyPending = false;
      for (const asset of mainAndCutaways) {
        if (prefs.analyzeSpeech && asset.audioCodec) {
          const tx = await getTranscription(projectId, asset.id).catch(() => null);
          if (tx && (tx.status === "queued" || tx.status === "processing")) anyPending = true;
        }
        if (prefs.detectScenes && asset.videoCodec) {
          const sc = await getSceneDetection(projectId, asset.id).catch(() => null);
          if (sc && sc.status === "detecting") anyPending = true;
        }
      }
      if (prefs.syncBeatsWithMusic) {
        for (const track of soundtracks) {
          const bm = await getBeatMap(projectId, track.id).catch(() => null);
          if (bm && (bm.status === "queued" || bm.status === "processing")) anyPending = true;
        }
      }
      if (!anyPending) break;
      await new Promise((r) => setTimeout(r, 350));
    }

    if (ctrl.signal.aborted) return null;

    // Inspect honest completion vs failure/timeout for each modality
    let txCompleted = 0;
    let txFailed = 0;
    let txPending = 0;
    for (const asset of mainAndCutaways) {
      if (!prefs.analyzeSpeech || !asset.audioCodec) continue;
      const tx = await getTranscription(projectId, asset.id).catch(() => null);
      if (tx?.status === "completed") txCompleted++;
      else if (tx?.status === "failed") txFailed++;
      else txPending++;
    }
    if (!prefs.analyzeSpeech) setStep("speech", "skipped", "Disabled in preferences");
    else if (mainAndCutaways.every((a) => !a.audioCodec)) setStep("speech", "skipped", "No spoken audio streams found");
    else if (txFailed > 0 && txCompleted === 0) {
      setStep("speech", "failed", "Transcription failed; timed cuts limited");
      warnings.push("Speech transcription failed; draft assembled using visual/timeline bounds without captions.");
    } else if (txPending > 0) {
      setStep("speech", "warning", "Still indexing; proceeded with available evidence");
      warnings.push("Speech indexing did not finish before timeout; regenerate once transcription completes for full captions.");
    } else {
      setStep("speech", "completed", `${txCompleted} track(s) indexed`);
    }

    let scCompleted = 0;
    let scFailed = 0;
    let scPending = 0;
    for (const asset of mainAndCutaways) {
      if (!prefs.detectScenes || !asset.videoCodec) continue;
      const sc = await getSceneDetection(projectId, asset.id).catch(() => null);
      if (sc?.status === "completed") scCompleted++;
      else if (sc?.status === "failed") scFailed++;
      else scPending++;
    }
    if (!prefs.detectScenes) setStep("scenes", "skipped", "Disabled in preferences");
    else if (scFailed > 0 && scCompleted === 0) setStep("scenes", "warning", "Scene detection unavailable");
    else if (scPending > 0) setStep("scenes", "warning", "Scene indexing partial");
    else setStep("scenes", "completed", `${scCompleted} video(s) segmented`);

    if (prefs.syncBeatsWithMusic) {
      if (soundtracks.length === 0) {
        setStep("beats", "skipped", "No soundtrack attached");
      } else {
        const bms = await Promise.all(soundtracks.map((s) => getBeatMap(projectId, s.id).catch(() => null)));
        const reliableBm = bms.find((b) => b?.status === "completed" && b.reliable);
        if (reliableBm) setStep("beats", "completed", `${reliableBm.tempoBpm} BPM (${reliableBm.beats.length} beats)`);
        else setStep("beats", "warning", bms.find((b) => b?.reason)?.reason || "Beats unreliable or pending");
      }
    }

    // Check cancellation barrier before compiling draft
    const preDraft = await getCollection().findOne({ projectId, id: jobId }, { projection: { stage: 1 } });
    if (!preDraft || preDraft.stage === "canceled" || ctrl.signal.aborted) return null;

    setStep("story", "running");
    await updateJobStage(projectId, jobId, "planning_story", 65, "Compiling story beats and operations...", {
      stepStatuses: steps
    });

    const draft = await createOrReplaceCreativeDraft(projectId, {
      prompt: claimed.prompt,
      firstCutJobId: jobId,
      autoStock: prefs.autoStock,
      semanticReview: prefs.semanticReview,
      signal: ctrl.signal,
      syncBeatsWithMusic: prefs.syncBeatsWithMusic,
      suggestBroll: prefs.suggestBroll,
      createMotionGraphics: prefs.createMotionGraphics,
      ...(claimed.format ? { format: claimed.format } : {}),
      ...(claimed.targetDurationSeconds !== undefined ? { targetDurationSeconds: claimed.targetDurationSeconds } : {})
    });

    // Reflect ACTUAL produced draft contents honestly in stepStatuses (never fake success!)
    const activeVar = draft.variants.find((v) => v.id === draft.activeVariant) ?? draft.variants[0];
    setStep("story", "completed", `${activeVar?.beats?.length ?? 0} story beat(s) (${draft.variants.length} variant${draft.variants.length > 1 ? "s" : ""})`);

    const brollCount = activeVar?.operations.filter((o) => o.type === "add_broll_overlay").length ?? 0;
    const missingBroll = activeVar?.missingShotSuggestions?.length ?? 0;
    if (!prefs.suggestBroll) {
      setStep("cutaways", "skipped", "Disabled in preferences");
    } else if (brollCount > 0 && missingBroll === 0) {
      setStep("cutaways", "completed", `Placed ${brollCount} cutaway(s)`);
    } else if (missingBroll > 0) {
      setStep("cutaways", "warning", activeVar!.missingShotSuggestions[0]);
    } else {
      setStep("cutaways", "warning", "No suitable B-roll candidates found");
    }

    const motionCount = activeVar?.operations.filter((o) => o.type === "add_motion_item").length ?? 0;
    if (!prefs.createMotionGraphics) setStep("graphics", "skipped", "Disabled in preferences");
    else if (motionCount > 0) setStep("graphics", "completed", `${motionCount} callout(s) planned`);
    else setStep("graphics", "skipped", "Not requested in brief");

    const hasCaptionsOp = activeVar?.operations.some((o) => o.type === "add_floating_captions");
    if (hasCaptionsOp) setStep("captions", "completed", draft.brief.captionTreatment.look || "Styled");
    else setStep("captions", "skipped", draft.brief.captionTreatment.fallbackNote || "Omitted");

    const latestTimeline = await getTimelineByProject(projectId);
    const baseRevisionChanged = Boolean(latestTimeline && (latestTimeline.revision ?? 1) !== claimed.baseTimelineRevision);
    if (baseRevisionChanged) {
      warnings.push("Timeline was modified manually while this draft compiled. Review carefully or regenerate before approving.");
    }

    const hasValidPreview = Boolean(activeVar?.timelinePreview && activeVar?.planHash);
    setStep("validation", hasValidPreview ? "completed" : "warning", hasValidPreview ? `Plan hash verified (${activeVar.operations.length} ops)` : "Preview fell back safely");

    const mergedWarnings = [...warnings, ...(activeVar?.limitations ?? []), ...(activeVar?.missingShotSuggestions ?? [])];

    // Atomic final barrier: never mark ready_for_review if canceled while compiling
    const finalRes = await getCollection().findOneAndUpdate(
      { projectId, id: jobId, stage: { $ne: "canceled" } },
      {
        $set: {
          stage: "ready_for_review",
          progress: 100,
          detail: `Draft ready (${draft.variants.length} variant${draft.variants.length > 1 ? "s" : ""}, ${activeVar?.operations.length ?? 0} operations).`,
          stepStatuses: steps,
          draftId: draft.id,
          baseRevisionChanged,
          warnings: mergedWarnings,
          heartbeatAt: new Date(),
          updatedAt: new Date().toISOString()
        }
      },
      { returnDocument: "after" }
    );
    return finalRes ? toDTO(finalRes) : null;
  } catch (err) {
    if (ctrl.signal.aborted) return null;
    const msg = err instanceof Error ? err.message : String(err);
    setStep("validation", "failed", msg);
    return await updateJobStage(projectId, jobId, "failed", 0, "First-cut orchestration failed.", {
      stepStatuses: steps,
      error: msg
    }).catch(() => null);
  } finally {
    clearInterval(heartbeat);
    activeFirstCutControllers.delete(jobId);
  }
}

/**
 * Reconciles interrupted first-cut jobs after a server restart or worker crash:
 * re-queues jobs with remaining retry budget or fails exhausted interrupted jobs cleanly.
 */
export async function reconcileDanglingFirstCutJobs(): Promise<void> {
  try {
    const staleThreshold = new Date(Date.now() - 8000);
    const dangling = await getCollection()
      .find({
        stage: { $nin: ["ready_for_review", "failed", "canceled"] },
        $or: [
          { heartbeatAt: { $lt: staleThreshold } },
          { heartbeatAt: { $exists: false } }
        ]
      })
      .toArray();

    for (const job of dangling) {
      if ((job.attempts ?? 0) >= 3) {
        await updateJobStage(job.projectId, job.id, "failed", 0, "First-cut worker crashed repeatedly.", {
          error: "Worker terminated unexpectedly after maximum retries."
        });
      } else if (Boolean(process.env.REDIS_URL?.trim())) {
        await enqueueFirstCutJob(job.projectId, job.id, 15000).catch(() => {});
      } else {
        await updateJobStage(job.projectId, job.id, "failed", 0, "Server restarted during first-cut generation. Retry to regenerate.", {
          error: "Interrupted by server restart."
        });
      }
    }
  } catch (err) {
    console.error("[FirstCutService] Reconciliation failed:", err);
  }
}
