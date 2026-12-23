import { spawn } from "node:child_process";
import { Collection, ObjectId } from "mongodb";
import type {
  SpeakerAssignmentState,
  SpeakerDiarizationArtifact,
  SpeakerDiarizationSegment,
  TranscriptSegment
} from "@agentcut/shared";
import { getDB } from "../config/db.js";
import { resolveAssetAnalysisAudioPath, resolveStoredFilePath } from "../config/storage.js";
import { getFFmpegPath } from "../utils/ffmpeg.js";
import { getAudioExtraction } from "./audio-extraction.service.js";
import { getMediaAssetById } from "./media.service.js";
import { analysisAudioObjectKey, ensureLocalObject } from "./object-storage.service.js";
import { getProjectById } from "./project.service.js";
import { suggestMicLabels } from "./speaker-channels.js";
import { getTranscriptionWithTranscript } from "./transcription.service.js";
import { publishProjectEvent } from "../queues/events.js";

const COLLECTION_NAME = "speaker_diarizations";

interface SpeakerDiarizationDoc {
  _id: ObjectId;
  projectId: string;
  assetId: string;
  status: SpeakerDiarizationArtifact["status"];
  mode: SpeakerDiarizationArtifact["mode"];
  speakerCount: number;
  speakers: string[];
  segments: SpeakerDiarizationSegment[];
  error?: string;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

function getCollection(): Collection<SpeakerDiarizationDoc> {
  return getDB().collection<SpeakerDiarizationDoc>(COLLECTION_NAME);
}

export async function initSpeakerDiarizationIndexes(): Promise<void> {
  const col = getCollection();
  await col.createIndex({ projectId: 1, assetId: 1 }, { unique: true });
}

function toDTO(doc: SpeakerDiarizationDoc): SpeakerDiarizationArtifact {
  return {
    id: doc._id.toHexString(),
    projectId: doc.projectId,
    assetId: doc.assetId,
    status: doc.status,
    mode: doc.mode,
    speakerCount: doc.speakerCount,
    speakers: doc.speakers,
    segments: doc.segments,
    error: doc.error,
    completedAt: doc.completedAt?.toISOString(),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString()
  };
}

interface AcousticFeature {
  rms: number;
  zcr: number;
  pitchHz: number;
  lowRatio: number;
  midRatio: number;
  highRatio: number;
}

function goertzelPower(samples: Int16Array, sampleRate: number, freqHz: number): number {
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const coeff = 2 * Math.cos(w);
  let q1 = 0;
  let q2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const q0 = coeff * q1 - q2 + samples[i];
    q2 = q1;
    q1 = q0;
  }
  return Math.max(0, q1 * q1 + q2 * q2 - q1 * q2 * coeff);
}

function extractWindowFeature(samples: Int16Array, sampleRate = 16000): AcousticFeature {
  const n = samples.length;
  if (n < 64) {
    return { rms: 0, zcr: 0, pitchHz: 0, lowRatio: 0.33, midRatio: 0.33, highRatio: 0.33 };
  }

  let sumSq = 0;
  let crossings = 0;
  let prev = samples[0];
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    sumSq += v * v;
    if ((v >= 0 && prev < 0) || (v < 0 && prev >= 0)) {
      crossings++;
    }
    prev = v;
  }

  const rms = Math.sqrt(sumSq / n);
  const zcr = crossings / (n - 1);

  // Autocorrelation pitch search across 75 Hz .. 320 Hz with first-peak octave-error guard
  const minLag = Math.floor(sampleRate / 320); // ~50
  const maxLag = Math.min(Math.floor(sampleRate / 75), Math.floor(n / 2)); // ~213
  const corrs = new Float64Array(maxLag + 1);
  let bestCorr = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let num = 0;
    let d1 = 0;
    let d2 = 0;
    for (let i = 0; i < n - lag; i++) {
      const a = samples[i];
      const b = samples[i + lag];
      num += a * b;
      d1 += a * a;
      d2 += b * b;
    }
    const denom = Math.sqrt(d1 * d2);
    if (denom > 0) {
      const corr = num / denom;
      corrs[lag] = corr;
      if (corr > bestCorr) {
        bestCorr = corr;
      }
    }
  }
  let bestLag = 0;
  if (bestCorr > 0.3) {
    const threshold = bestCorr * 0.92;
    for (let lag = minLag; lag <= maxLag; lag++) {
      if (corrs[lag] >= threshold) {
        // Walk to local peak in this fundamental hump
        let peakLag = lag;
        while (peakLag + 1 <= maxLag && corrs[peakLag + 1] > corrs[peakLag]) {
          peakLag++;
        }
        bestLag = peakLag;
        break;
      }
    }
  }
  const pitchHz = bestCorr > 0.3 && bestLag > 0 ? sampleRate / bestLag : 0;

  const pLow = goertzelPower(samples, sampleRate, 180) + goertzelPower(samples, sampleRate, 320);
  const pMid = goertzelPower(samples, sampleRate, 650) + goertzelPower(samples, sampleRate, 1100);
  const pHigh = goertzelPower(samples, sampleRate, 2200) + goertzelPower(samples, sampleRate, 3600);
  const totalP = pLow + pMid + pHigh + 1e-6;

  return {
    rms,
    zcr,
    pitchHz,
    lowRatio: pLow / totalP,
    midRatio: pMid / totalP,
    highRatio: pHigh / totalP
  };
}

async function decodeMonoPcm16k(wavPath: string): Promise<Int16Array> {
  const ffmpeg = getFFmpegPath();
  return new Promise<Int16Array>((resolve, reject) => {
    const proc = spawn(
      ffmpeg,
      ["-nostdin", "-v", "error", "-i", wavPath, "-vn", "-ar", "16000", "-ac", "1", "-f", "s16le", "pipe:1"],
      { shell: false, stdio: ["ignore", "pipe", "pipe"], windowsHide: true }
    );
    const chunks: Buffer[] = [];
    let errText = "";
    proc.stdout.on("data", (d: Buffer) => chunks.push(d));
    proc.stderr.on("data", (d: Buffer) => {
      errText += d.toString();
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(errText.trim() || `FFmpeg PCM decode exited with code ${code}`));
        return;
      }
      const buf = Buffer.concat(chunks);
      const count = Math.floor(buf.length / 2);
      const pcm = new Int16Array(count);
      for (let i = 0; i < count; i++) {
        pcm[i] = buf.readInt16LE(i * 2);
      }
      resolve(pcm);
    });
  });
}

function euclidean(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

/**
 * Pure acoustic diarizer exported directly for unit tests on PCM arrays as well as server pipeline use.
 */
export function diarizeMonoPcmSegments(
  pcm: Int16Array,
  cues: TranscriptSegment[],
  sampleRate = 16000
): SpeakerDiarizationSegment[] {
  const winLen = Math.floor(sampleRate * 0.2); // 200ms analysis frames
  const quietRmsFloor = 220;

  interface CueStats {
    cue: TranscriptSegment;
    status: "quiet" | "overlap" | "speech";
    vec?: number[];
  }

  const cueStats: CueStats[] = cues.map((cue) => {
    const startSample = Math.max(0, Math.floor(cue.start * sampleRate));
    const endSample = Math.min(pcm.length, Math.ceil(cue.end * sampleRate));
    const activeWindows: AcousticFeature[] = [];

    for (let pos = startSample; pos + 320 <= endSample; pos += winLen) {
      const slice = pcm.subarray(pos, Math.min(endSample, pos + winLen));
      const f = extractWindowFeature(slice, sampleRate);
      if (f.rms >= quietRmsFloor) {
        activeWindows.push(f);
      }
    }

    if (activeWindows.length === 0) {
      return { cue, status: "quiet" };
    }

    // Check internal multi-speaker variation inside cue (overlapping/alternating voices)
    const pitched = activeWindows.filter((w) => w.pitchHz > 0);
    if (pitched.length >= 3) {
      const sortedPitch = pitched.map((w) => w.pitchHz).sort((a, b) => a - b);
      const lowP = sortedPitch[0];
      const highP = sortedPitch[sortedPitch.length - 1];
      const relSpread = (highP - lowP) / Math.max(80, lowP);
      const nearLow = pitched.filter((w) => Math.abs(w.pitchHz - lowP) <= lowP * 0.15).length;
      const nearHigh = pitched.filter((w) => Math.abs(w.pitchHz - highP) <= highP * 0.15).length;
      const sortedZcr = activeWindows.map((w) => w.zcr).sort((a, b) => a - b);
      const zcrSpread = (sortedZcr[sortedZcr.length - 1] - sortedZcr[0]) / Math.max(0.01, sortedZcr[0]);
      if ((relSpread >= 0.42 || zcrSpread >= 0.5) && nearLow >= 2 && nearHigh >= 2) {
        return { cue, status: "overlap" };
      }
    }

    const avg = (fn: (w: AcousticFeature) => number) =>
      activeWindows.reduce((s, w) => s + fn(w), 0) / activeWindows.length;
    const validPitch = pitched.length ? pitched.reduce((s, w) => s + w.pitchHz, 0) / pitched.length : 150;

    return {
      cue,
      status: "speech",
      vec: [Math.log2(validPitch) * 2.2, avg((w) => w.zcr) * 6, avg((w) => w.lowRatio) * 3, avg((w) => w.highRatio) * 3]
    };
  });

  const speechItems = cueStats.filter((c): c is CueStats & { vec: number[] } => c.status === "speech" && Boolean(c.vec));
  if (speechItems.length === 0) {
    return cueStats.map((c) => ({
      segmentId: c.cue.id,
      start: c.cue.start,
      end: c.cue.end,
      speaker: c.status === "overlap" ? "Overlap" : "Unknown",
      confidence: c.status === "overlap" ? 0.4 : 0.25,
      state: c.status === "overlap" ? "overlap" : "quiet",
      reason: c.status === "overlap" ? "Mixed/overlapping voices inside cue" : "Quiet or non-speech energy"
    }));
  }

  // Z-score normalize dimensions across speech cues
  const dims = speechItems[0].vec.length;
  const mean = Array(dims).fill(0);
  const std = Array(dims).fill(1);
  for (const item of speechItems) {
    for (let d = 0; d < dims; d++) mean[d] += item.vec[d] / speechItems.length;
  }
  for (let d = 0; d < dims; d++) {
    const variance = speechItems.reduce((s, item) => s + (item.vec[d] - mean[d]) ** 2, 0) / speechItems.length;
    std[d] = Math.max(0.15, Math.sqrt(variance));
  }
  const normVecs = speechItems.map((item) => item.vec.map((v, d) => (v - mean[d]) / std[d]));

  // Raw un-normalized separation check to avoid forcing 2 clusters on 1 monotone speaker
  let maxRawDist = 0;
  let pairA = 0;
  let pairB = 0;
  for (let i = 0; i < speechItems.length; i++) {
    for (let j = i + 1; j < speechItems.length; j++) {
      const dist = euclidean(speechItems[i].vec, speechItems[j].vec);
      if (dist > maxRawDist) {
        maxRawDist = dist;
        pairA = i;
        pairB = j;
      }
    }
  }

  const assignments = new Array<number>(speechItems.length).fill(0);
  const confidences = new Array<number>(speechItems.length).fill(0.88);
  const states = new Array<SpeakerAssignmentState>(speechItems.length).fill("assigned");

  if (speechItems.length >= 2 && maxRawDist >= 1.15) {
    // Seed 2 centroids at max-separation pair (+ optional 3rd if strong outlier cluster exists)
    const centroids = [normVecs[pairA].slice(), normVecs[pairB].slice()];
    for (let iter = 0; iter < 12; iter++) {
      for (let i = 0; i < normVecs.length; i++) {
        const d0 = euclidean(normVecs[i], centroids[0]);
        const d1 = euclidean(normVecs[i], centroids[1]);
        assignments[i] = d0 <= d1 ? 0 : 1;
      }
      for (let c = 0; c < centroids.length; c++) {
        const members = normVecs.filter((_, idx) => assignments[idx] === c);
        if (members.length > 0) {
          for (let d = 0; d < dims; d++) {
            centroids[c][d] = members.reduce((s, m) => s + m[d], 0) / members.length;
          }
        }
      }
    }

    for (let i = 0; i < normVecs.length; i++) {
      const d0 = euclidean(normVecs[i], centroids[0]);
      const d1 = euclidean(normVecs[i], centroids[1]);
      const near = Math.min(d0, d1);
      const far = Math.max(d0, d1);
      const margin = (far - near) / Math.max(far, 0.001);
      const conf = Math.round(Math.min(0.99, Math.max(0.35, 0.48 + margin * 0.52)) * 100) / 100;
      confidences[i] = conf;
      if (conf < 0.56) {
        states[i] = "uncertain";
      }
    }
  }

  // Label speakers chronologically by first assigned appearance ("Speaker 1", "Speaker 2")
  const clusterToLabel = new Map<number, string>();
  let nextLabelNum = 1;
  let speechIdx = 0;

  return cueStats.map((stat) => {
    if (stat.status === "quiet") {
      return {
        segmentId: stat.cue.id,
        start: stat.cue.start,
        end: stat.cue.end,
        speaker: "Unknown",
        confidence: 0.25,
        state: "quiet",
        reason: "Quiet / low energy section"
      };
    }
    if (stat.status === "overlap") {
      return {
        segmentId: stat.cue.id,
        start: stat.cue.start,
        end: stat.cue.end,
        speaker: "Overlap",
        confidence: 0.45,
        state: "overlap",
        reason: "Mixed / overlapping voices detected"
      };
    }

    const idx = speechIdx++;
    const st = states[idx];
    const conf = confidences[idx];
    if (st === "uncertain") {
      return {
        segmentId: stat.cue.id,
        start: stat.cue.start,
        end: stat.cue.end,
        speaker: "Unknown",
        confidence: conf,
        state: "uncertain",
        reason: "Acoustic cluster separation below threshold"
      };
    }

    const cl = assignments[idx];
    let label = clusterToLabel.get(cl);
    if (!label) {
      label = `Speaker ${nextLabelNum++}`;
      clusterToLabel.set(cl, label);
    }

    return {
      segmentId: stat.cue.id,
      start: stat.cue.start,
      end: stat.cue.end,
      speaker: label,
      confidence: conf,
      state: "assigned"
    };
  });
}

export async function getSpeakerDiarization(
  projectId: string,
  assetId: string
): Promise<SpeakerDiarizationArtifact | null> {
  const doc = await getCollection().findOne({ projectId, assetId });
  return doc ? toDTO(doc) : null;
}

export async function requestSpeakerDiarization(
  projectId: string,
  assetId: string
): Promise<SpeakerDiarizationArtifact> {
  const project = await getProjectById(projectId);
  if (!project) throw new Error(`Project '${projectId}' not found.`);

  const mediaAsset = await getMediaAssetById(projectId, assetId);
  if (!mediaAsset) throw new Error(`Media asset '${assetId}' not found in project '${projectId}'.`);

  const audio = await getAudioExtraction(projectId, assetId);
  if (!audio || audio.status !== "completed") {
    throw new Error("Extract audio before running speaker diarization.");
  }

  const tx = await getTranscriptionWithTranscript(projectId, assetId);
  if (!tx || tx.status !== "completed" || !tx.transcript) {
    throw new Error("Transcribe this media asset before running speaker diarization.");
  }

  const col = getCollection();
  const now = new Date();
  await col.updateOne(
    { projectId, assetId },
    {
      $set: {
        projectId,
        assetId,
        status: "processing",
        mode: "mono_mixed",
        speakerCount: 0,
        speakers: [],
        segments: [],
        error: undefined,
        updatedAt: now
      },
      $setOnInsert: { createdAt: now }
    },
    { upsert: true }
  );
  void publishProjectEvent({
    type: "analysis:update",
    projectId,
    assetId,
    modality: "speakers",
    status: "processing"
  });

  try {
    const cues = tx.transcript.segments;
    const localVideo = resolveStoredFilePath(projectId, mediaAsset.storedFileName);
    const localWav = resolveAssetAnalysisAudioPath(projectId, assetId);
    try {
      await ensureLocalObject(analysisAudioObjectKey(projectId, assetId), localWav);
    } catch {}

    let mode: "mono_mixed" | "stereo_channels" = "mono_mixed";
    let segments: SpeakerDiarizationSegment[] = [];

    // Prefer deterministic split-channel L/R labeling when source actually has separate stereo mics
    if (mediaAsset.s3Key || (localVideo && cues.length > 0)) {
      try {
        const videoFile = await ensureLocalObject(
          mediaAsset.s3Key ?? "",
          localVideo
        ).catch(() => localVideo);
        const controller = new AbortController();
        const stereo = await suggestMicLabels(videoFile, cues, controller.signal);
        if (stereo.stereo && stereo.labels.length > 0) {
          mode = "stereo_channels";
          const byId = new Map(stereo.labels.map((l) => [l.segmentId, l.speaker]));
          segments = cues.map((c) => {
            const sp = byId.get(c.id);
            return sp
              ? { segmentId: c.id, start: c.start, end: c.end, speaker: sp, confidence: 0.92, state: "assigned" }
              : { segmentId: c.id, start: c.start, end: c.end, speaker: "Unknown", confidence: 0.35, state: "uncertain", reason: "No dominant stereo channel" };
          });
        }
      } catch {}
    }

    if (segments.length === 0) {
      const pcm = await decodeMonoPcm16k(localWav);
      segments = diarizeMonoPcmSegments(pcm, cues, 16000);
    }

    const speakers = Array.from(
      new Set(segments.filter((s) => s.state === "assigned" && s.speaker !== "Unknown").map((s) => s.speaker))
    );
    const completedAt = new Date();
    const updated = await col.findOneAndUpdate(
      { projectId, assetId },
      {
        $set: {
          status: "completed",
          mode,
          speakerCount: speakers.length,
          speakers,
          segments,
          completedAt,
          error: undefined,
          updatedAt: completedAt
        }
      },
      { returnDocument: "after" }
    );
    if (!updated) throw new Error("Failed updating speaker diarization.");

    void publishProjectEvent({
      type: "analysis:update",
      projectId,
      assetId,
      modality: "speakers",
      status: "completed"
    });
    return toDTO(updated);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Speaker diarization failed.";
    await col.updateOne(
      { projectId, assetId },
      { $set: { status: "failed", error: errMsg, updatedAt: new Date() } }
    );
    void publishProjectEvent({
      type: "analysis:update",
      projectId,
      assetId,
      modality: "speakers",
      status: "failed",
      error: errMsg
    });
    throw err;
  }
}

export async function updateSpeakerOverrides(
  projectId: string,
  assetId: string,
  overrides: Array<{ segmentId: number; speaker: string }>
): Promise<SpeakerDiarizationArtifact | null> {
  const existing = await getCollection().findOne({ projectId, assetId });
  if (!existing || existing.status !== "completed") return null;

  const map = new Map(
    overrides.map((o) => [o.segmentId, o.speaker.trim().slice(0, 80)])
  );
  const nextSegments: SpeakerDiarizationSegment[] = existing.segments.map((seg) => {
    if (!map.has(seg.segmentId)) return seg;
    const sp = map.get(seg.segmentId)!;
    return {
      ...seg,
      speaker: sp || "Unknown",
      state: sp && sp !== "Unknown" ? "assigned" : "uncertain",
      confidence: sp && sp !== "Unknown" ? 1 : seg.confidence,
      manualOverride: true,
      reason: sp ? "Manually corrected by editor" : seg.reason
    };
  });

  const speakers = Array.from(
    new Set(nextSegments.filter((s) => s.state === "assigned" && s.speaker !== "Unknown").map((s) => s.speaker))
  );

  const updated = await getCollection().findOneAndUpdate(
    { projectId, assetId },
    {
      $set: {
        segments: nextSegments,
        speakers,
        speakerCount: speakers.length,
        updatedAt: new Date()
      }
    },
    { returnDocument: "after" }
  );
  return updated ? toDTO(updated) : null;
}

export async function deleteSpeakerDiarizationsByProject(projectId: string): Promise<number> {
  const res = await getCollection().deleteMany({ projectId });
  return res.deletedCount;
}
