import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { resolveStoredFilePath } from "../config/storage.js";
import { getMediaAssetById } from "./media.service.js";
import { ensureLocalObject, mediaObjectKey } from "./object-storage.service.js";
import { getFFmpegPath, validateFFmpegSafety } from "../utils/ffmpeg.js";

export const BEAT_ANALYSIS_VERSION = "librosa-beats-v1";

export type BeatAnalysisStatus = "queued" | "processing" | "completed" | "failed" | "canceled";

export interface BeatMapDTO {
  id: string;
  projectId: string;
  assetId: string;
  sourceFingerprint: string;
  analysisVersion: string;
  status: BeatAnalysisStatus;
  reliable: boolean;
  tempoBpm?: number;
  confidence?: number;
  duration?: number;
  beats: number[];
  reason?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

interface BeatMapDoc {
  _id: ObjectId;
  id: string;
  projectId: string;
  assetId: string;
  sourceFingerprint: string;
  analysisVersion: string;
  status: BeatAnalysisStatus;
  reliable: boolean;
  tempoBpm?: number;
  confidence?: number;
  duration?: number;
  beats: number[];
  reason?: string;
  error?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RawBeatAnalyzerOutput {
  success: boolean;
  analysisVersion: string;
  reliable: boolean;
  tempoBpm?: number;
  confidence?: number;
  duration?: number;
  beats: number[];
  reason?: string;
}

type BeatAnalyzerOverride = (audioWavPath: string) => Promise<RawBeatAnalyzerOutput>;
let analyzerOverride: BeatAnalyzerOverride | null = null;

export function setBeatAnalyzerOverride(fn: BeatAnalyzerOverride | null): void {
  analyzerOverride = fn;
}

const activeBeatJobs = new Map<string, { canceled: boolean; proc?: ChildProcess; promise: Promise<BeatMapDTO> }>();

function getCollection() {
  return getDB().collection<BeatMapDoc>("beat_maps");
}

function toDTO(doc: BeatMapDoc): BeatMapDTO {
  return {
    id: doc.id,
    projectId: doc.projectId,
    assetId: doc.assetId,
    sourceFingerprint: doc.sourceFingerprint,
    analysisVersion: doc.analysisVersion,
    status: doc.status,
    reliable: doc.reliable,
    ...(doc.tempoBpm !== undefined ? { tempoBpm: doc.tempoBpm } : {}),
    ...(doc.confidence !== undefined ? { confidence: doc.confidence } : {}),
    ...(doc.duration !== undefined ? { duration: doc.duration } : {}),
    beats: doc.beats ?? [],
    ...(doc.reason ? { reason: doc.reason } : {}),
    ...(doc.error ? { error: doc.error } : {}),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString()
  };
}

export async function initBeatMapIndexes(): Promise<void> {
  try {
    const col = getCollection();
    await col.createIndex({ projectId: 1, assetId: 1, analysisVersion: 1 }, { unique: true });
    await col.createIndex({ projectId: 1 });
  } catch (err) {
    console.error("[BeatMapService] Failed to create indexes:", err);
  }
}

function computeSourceFingerprint(
  record: { asset: { id: string; duration: number }; storedFileName: string; fileSize: number }
): string {
  return `${record.fileSize}:${Number(record.asset.duration).toFixed(3)}:${record.storedFileName}`;
}

function resolveWorkerPaths(): { pythonBin: string; scriptPath: string } {
  const candidates = [
    path.resolve(process.cwd(), "apps", "transcription-worker"),
    path.resolve(process.cwd(), "..", "transcription-worker"),
    path.resolve(process.cwd(), "transcription-worker")
  ];
  const workerDir = candidates.find((d) => fs.existsSync(path.join(d, "beat_analysis.py")));
  if (!workerDir) {
    throw new Error("Isolated librosa beat_analysis.py script not found in apps/transcription-worker.");
  }
  const winPy = path.join(workerDir, ".venv", "Scripts", "python.exe");
  const unixPy = path.join(workerDir, ".venv", "bin", "python");
  const pythonBin = fs.existsSync(winPy) ? winPy : fs.existsSync(unixPy) ? unixPy : "python";
  return { pythonBin, scriptPath: path.join(workerDir, "beat_analysis.py") };
}

async function extractMonoWav(sourcePath: string, outWavPath: string): Promise<void> {
  const args = ["-y", "-i", sourcePath, "-vn", "-ac", "1", "-ar", "22050", "-f", "wav", outWavPath];
  validateFFmpegSafety(args);
  const bin = getFFmpegPath();
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(bin, args, { shell: false });
    let stderr = "";
    proc.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0 && fs.existsSync(outWavPath)) resolve();
      else reject(new Error(`Audio extraction for beat detection failed (code ${code}): ${stderr.slice(-300)}`));
    });
  });
}

async function runLibrosaWorker(
  wavPath: string,
  jobTracker: { canceled: boolean; proc?: ChildProcess }
): Promise<RawBeatAnalyzerOutput> {
  if (analyzerOverride) {
    return analyzerOverride(wavPath);
  }
  const { pythonBin, scriptPath } = resolveWorkerPaths();
  return new Promise<RawBeatAnalyzerOutput>((resolve, reject) => {
    const proc = spawn(pythonBin, [scriptPath, "--audio", wavPath], { shell: false });
    jobTracker.proc = proc;
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try { proc.kill("SIGKILL"); } catch {}
      reject(new Error("Beat analysis worker timed out."));
    }, 90000);

    proc.stdout?.on("data", (c: Buffer) => { stdout += c.toString(); });
    proc.stderr?.on("data", (c: Buffer) => { stderr += c.toString(); });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (jobTracker.canceled) {
        reject(new Error("BEAT_CANCELED"));
        return;
      }
      if (code !== 0) {
        reject(new Error(`Beat worker exited with code ${code}: ${stderr.slice(-400)}`));
        return;
      }
      try {
        const lastLine = stdout.trim().split(/\r?\n/).pop() || "";
        const parsed = JSON.parse(lastLine) as RawBeatAnalyzerOutput;
        resolve(parsed);
      } catch (err) {
        reject(new Error(`Malformed JSON output from beat worker: ${(err as Error).message}`));
      }
    });
  });
}

export async function getBeatMap(projectId: string, assetId: string): Promise<BeatMapDTO | null> {
  const doc = await getCollection().findOne({
    projectId,
    assetId,
    analysisVersion: BEAT_ANALYSIS_VERSION
  });
  return doc ? toDTO(doc) : null;
}

export async function cancelBeatDetection(projectId: string, assetId: string): Promise<BeatMapDTO | null> {
  const key = `${projectId}:${assetId}`;
  const job = activeBeatJobs.get(key);
  if (job) {
    job.canceled = true;
    try { job.proc?.kill("SIGKILL"); } catch {}
  }
  const existing = await getCollection().findOneAndUpdate(
    { projectId, assetId, analysisVersion: BEAT_ANALYSIS_VERSION, status: { $in: ["queued", "processing"] } },
    { $set: { status: "canceled", updatedAt: new Date(), reason: "Beat analysis canceled by user." } },
    { returnDocument: "after" }
  );
  return existing ? toDTO(existing) : await getBeatMap(projectId, assetId);
}

export async function requestBeatDetection(
  projectId: string,
  assetId: string,
  options?: { force?: boolean }
): Promise<BeatMapDTO> {
  const record = await getMediaAssetById(projectId, assetId);
  if (!record) {
    throw new Error(`Media asset '${assetId}' not found in project '${projectId}'.`);
  }
  const asset = record.asset;
  const fingerprint = computeSourceFingerprint(record);

  if (!options?.force) {
    const cached = await getCollection().findOne({
      projectId,
      assetId,
      analysisVersion: BEAT_ANALYSIS_VERSION,
      sourceFingerprint: fingerprint,
      status: "completed"
    });
    if (cached) {
      return toDTO(cached);
    }
  }

  const key = `${projectId}:${assetId}`;
  const active = activeBeatJobs.get(key);
  if (active && !options?.force) {
    return active.promise;
  }

  const now = new Date();
  const docId = `beats_${randomUUID()}`;
  await getCollection().updateOne(
    { projectId, assetId, analysisVersion: BEAT_ANALYSIS_VERSION },
    {
      $set: {
        id: docId,
        projectId,
        assetId,
        sourceFingerprint: fingerprint,
        analysisVersion: BEAT_ANALYSIS_VERSION,
        status: "processing",
        reliable: false,
        beats: [],
        updatedAt: now
      },
      $setOnInsert: { createdAt: now }
    },
    { upsert: true }
  );

  const tracker: { canceled: boolean; proc?: ChildProcess; promise: Promise<BeatMapDTO> } = {
    canceled: false,
    promise: null as unknown as Promise<BeatMapDTO>
  };

  const runPromise = (async (): Promise<BeatMapDTO> => {
    const tempWav = path.join(os.tmpdir(), `agentcut-beat-${randomUUID()}.wav`);
    try {
      const localPath = resolveStoredFilePath(projectId, record.storedFileName);
      if (!fs.existsSync(localPath) && record.s3Key) {
        await ensureLocalObject(record.s3Key, localPath);
      } else if (!fs.existsSync(localPath)) {
        await ensureLocalObject(mediaObjectKey(projectId, record.storedFileName), localPath);
      }
      if (!fs.existsSync(localPath)) {
        throw new Error("Source audio/video file is not available locally for beat detection.");
      }

      await extractMonoWav(localPath, tempWav);
      if (tracker.canceled) throw new Error("BEAT_CANCELED");

      const raw = await runLibrosaWorker(tempWav, tracker);
      if (!raw.success) {
        throw new Error(raw.reason || "Beat detection worker returned an error.");
      }

      const finalDoc = await getCollection().findOneAndUpdate(
        { projectId, assetId, analysisVersion: BEAT_ANALYSIS_VERSION },
        {
          $set: {
            status: "completed",
            reliable: Boolean(raw.reliable),
            ...(raw.tempoBpm !== undefined ? { tempoBpm: raw.tempoBpm } : { tempoBpm: undefined }),
            ...(raw.confidence !== undefined ? { confidence: raw.confidence } : {}),
            ...(raw.duration !== undefined ? { duration: raw.duration } : {}),
            beats: Array.isArray(raw.beats) ? raw.beats : [],
            reason: raw.reason,
            updatedAt: new Date()
          },
          $unset: { error: "" }
        },
        { returnDocument: "after" }
      );
      return toDTO(finalDoc!);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isCanceled = tracker.canceled || msg === "BEAT_CANCELED";
      const finalDoc = await getCollection().findOneAndUpdate(
        { projectId, assetId, analysisVersion: BEAT_ANALYSIS_VERSION },
        {
          $set: {
            status: isCanceled ? "canceled" : "failed",
            reliable: false,
            beats: [],
            error: isCanceled ? undefined : msg,
            reason: isCanceled ? "Beat analysis canceled by user." : msg,
            updatedAt: new Date()
          }
        },
        { returnDocument: "after" }
      );
      return toDTO(finalDoc!);
    } finally {
      activeBeatJobs.delete(key);
      if (fs.existsSync(tempWav)) {
        try { fs.unlinkSync(tempWav); } catch {}
      }
    }
  })();

  tracker.promise = runPromise;
  activeBeatJobs.set(key, tracker);
  return runPromise;
}
