import { spawn } from "node:child_process";
import { getFFmpegPath, validateFFmpegSafety } from "../utils/ffmpeg.js";

export interface SampledFrameMetrics {
  timestamp: number;
  meanLuma: number;
  lumaStdDev: number;
  isBlankOrLowInfo: boolean;
}

/**
 * Probes a single video frame at `timestamp` using FFmpeg into a 64x36 RGB buffer
 * to compute objective luminance and spatial variance (no black fade-in cutaways).
 */
export async function probeFrameLumaMetrics(
  videoPath: string,
  timestamp: number
): Promise<SampledFrameMetrics | null> {
  const safeTs = Math.max(0, Math.round(timestamp * 1000) / 1000);
  const args = [
    "-nostdin",
    "-v",
    "error",
    "-ss",
    safeTs.toFixed(3),
    "-i",
    videoPath,
    "-vframes",
    "1",
    "-s",
    "64x36",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-"
  ];
  validateFFmpegSafety(args);
  const bin = getFFmpegPath();

  return await new Promise<SampledFrameMetrics | null>((resolve) => {
    const proc = spawn(bin, args, { shell: false });
    const chunks: Buffer[] = [];
    proc.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk));
    proc.on("error", () => resolve(null));
    proc.on("close", (code) => {
      if (code !== 0) {
        resolve(null);
        return;
      }
      const raw = Buffer.concat(chunks);
      const pixelCount = Math.floor(raw.length / 3);
      if (pixelCount < 64) {
        resolve(null);
        return;
      }
      let sum = 0;
      let sumSq = 0;
      for (let i = 0; i < pixelCount * 3; i += 3) {
        const luma = 0.2126 * raw[i] + 0.7152 * raw[i + 1] + 0.0722 * raw[i + 2];
        sum += luma;
        sumSq += luma * luma;
      }
      const mean = sum / pixelCount;
      const variance = Math.max(0, sumSq / pixelCount - mean * mean);
      const stdDev = Math.sqrt(variance);
      // Black / fade-in (< 18), blown pure white (> 248), or solid uniform slate (stdDev < 3.5)
      const isBlankOrLowInfo = mean < 18 || mean > 248 || stdDev < 3.5;
      resolve({
        timestamp: safeTs,
        meanLuma: Math.round(mean * 100) / 100,
        lumaStdDev: Math.round(stdDev * 100) / 100,
        isBlankOrLowInfo
      });
    });
  });
}

export interface CutawayStartProbeResult {
  sourceStart: number;
  visuallyConfirmed: boolean;
  adjustedFromBlank: boolean;
  reason?: string;
}

/**
 * Evaluates candidate cutaway start timestamps against real decoded frames and skips
 * dark/black fade-in openings (such as black leading edges on B-roll recordings).
 */
export async function findUsableCutawayStart(
  videoPath: string,
  initialStart: number,
  duration: number,
  sceneCandidates: number[] = []
): Promise<CutawayStartProbeResult> {
  const maxStart = Math.max(0, duration - 1.0);
  const candidates = Array.from(
    new Set(
      [
        initialStart,
        ...sceneCandidates,
        Math.min(maxStart, initialStart + 0.9),
        Math.min(maxStart, initialStart + 1.8),
        Math.min(maxStart, duration * 0.3),
        Math.min(maxStart, duration * 0.5)
      ]
        .filter((t) => Number.isFinite(t) && t >= 0 && t <= maxStart)
        .map((t) => Math.round(t * 1000) / 1000)
    )
  );

  let sawBlank = false;
  for (let i = 0; i < candidates.length; i++) {
    const ts = candidates[i];
    const metrics = await probeFrameLumaMetrics(videoPath, ts);
    if (!metrics) continue;
    if (!metrics.isBlankOrLowInfo) {
      return {
        sourceStart: ts,
        visuallyConfirmed: true,
        adjustedFromBlank: i > 0 && sawBlank,
        ...(i > 0 && sawBlank
          ? { reason: `Skipped blank/dark edge at ${candidates[0].toFixed(1)}s -> clean frame at ${ts.toFixed(1)}s` }
          : {})
      };
    }
    sawBlank = true;
  }

  return {
    sourceStart: initialStart,
    visuallyConfirmed: false,
    adjustedFromBlank: false
  };
}
