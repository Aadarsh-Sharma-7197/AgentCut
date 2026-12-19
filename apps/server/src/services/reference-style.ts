import type { ReferenceStyleAnalysis, TranscriptSegment } from "@agentcut/shared";
import { getMediaAssetById } from "./media.service.js";
import { getSceneDetection } from "./scene-detection.service.js";
import { getTranscriptionWithTranscript } from "./transcription.service.js";

/**
 * Derives measurable visual pacing & speech rhythm metrics from a project-owned reference asset
 * and maps them into editable timeline styling recommendations (no external asset copying).
 */
export async function analyzeReferenceStyle(
  projectId: string,
  assetId: string
): Promise<ReferenceStyleAnalysis> {
  const media = await getMediaAssetById(projectId, assetId);
  if (!media) {
    throw new Error("Media asset not found in this project.");
  }

  const sceneAnalysis = await getSceneDetection(projectId, assetId);
  if (!sceneAnalysis || sceneAnalysis.status !== "completed" || sceneAnalysis.scenes.length === 0) {
    throw new Error("Run Detect scenes on this reference footage before analyzing its pacing and style.");
  }

  const durations = sceneAnalysis.scenes
    .map((s) => s.duration)
    .filter((d) => Number.isFinite(d) && d > 0)
    .sort((a, b) => a - b);

  if (durations.length === 0 || sceneAnalysis.videoDuration <= 0) {
    throw new Error("No measurable scene durations found in this asset.");
  }

  const mid = Math.floor(durations.length / 2);
  const medianShotDuration =
    durations.length % 2 === 1 ? durations[mid] : (durations[mid - 1] + durations[mid]) / 2;
  const minShotDuration = durations[0];
  const maxShotDuration = durations[durations.length - 1];
  const totalDuration = sceneAnalysis.videoDuration;
  const cutDensityPerMinute = ((durations.length - 1) * 60) / Math.max(1, totalDuration);

  const tx = await getTranscriptionWithTranscript(projectId, assetId);
  let speechWordsPerSecond: number | undefined;
  if (tx?.status === "completed" && tx.transcript?.segments.length) {
    const segs = tx.transcript.segments;
    const speechSec = segs.reduce((acc, s: TranscriptSegment) => acc + Math.max(0, s.end - s.start), 0);
    const totalWords = segs.reduce(
      (acc, s: TranscriptSegment) => acc + (s.text.trim().split(/\s+/).filter(Boolean).length || 0),
      0
    );
    if (speechSec > 0.5) {
      speechWordsPerSecond = Math.round((totalWords / speechSec) * 100) / 100;
    }
  }

  let pacing: ReferenceStyleAnalysis["pacing"] = "measured";
  if (medianShotDuration < 2.5 || cutDensityPerMinute >= 22) pacing = "rapid";
  else if (medianShotDuration < 5.0 || cutDensityPerMinute >= 12) pacing = "brisk";
  else if (medianShotDuration >= 10) pacing = "deliberate";

  const fastSpeech = (speechWordsPerSecond ?? 0) >= 2.6;
  // Report rhythm & emphasis treatment without guessing font families from scene duration alone.
  const suggestedCaptionStyle: ReferenceStyleAnalysis["suggestedCaptionStyle"] =
    pacing === "rapid" || fastSpeech
      ? { look: "highlight", entrance: "pop", position: 76, background: true }
      : pacing === "brisk"
        ? { look: "pop", entrance: "pop", position: 80, background: true }
        : pacing === "measured"
          ? { look: "rise", entrance: "rise", position: 84, background: false }
          : { look: "clean", entrance: "none", position: 86, background: false };

  const confidence = Math.round(
    Math.min(0.95, 0.3 + Math.min(0.5, durations.length * 0.08) + (speechWordsPerSecond !== undefined ? 0.15 : 0)) *
      100
  ) / 100;

  const suggestedTransition: ReferenceStyleAnalysis["suggestedTransition"] =
    pacing === "rapid" || pacing === "brisk" ? "cut" : pacing === "measured" ? "slide" : "dissolve";
  const suggestedTransitionSeconds = suggestedTransition === "cut" ? 0 : 0.45;
  const suggestedCutawayCadenceSeconds =
    Math.round(Math.min(12, Math.max(2, medianShotDuration)) * 10) / 10;

  const notes: string[] = [
    `Measured ${durations.length} shots over ${totalDuration.toFixed(1)}s (${cutDensityPerMinute.toFixed(1)} cuts/min, median shot ${medianShotDuration.toFixed(1)}s, confidence ${Math.round(confidence * 100)}%).`,
    ...(speechWordsPerSecond !== undefined
      ? [`Speech rate averages ${speechWordsPerSecond.toFixed(2)} words/sec.`]
      : ["Transcribe audio to incorporate speech cadence alongside visual cuts."]),
    `Rhythm-only transfer: suggested cutaway cadence ~${suggestedCutawayCadenceSeconds}s and ${suggestedTransition} transitions (font names and reference pixels/audio/logos are never copied).`
  ];

  return {
    assetId,
    assetName: media.asset.originalName,
    confidence,
    shotCount: durations.length,
    totalDuration: Math.round(totalDuration * 100) / 100,
    medianShotDuration: Math.round(medianShotDuration * 100) / 100,
    minShotDuration: Math.round(minShotDuration * 100) / 100,
    maxShotDuration: Math.round(maxShotDuration * 100) / 100,
    cutDensityPerMinute: Math.round(cutDensityPerMinute * 10) / 10,
    pacing,
    speechWordsPerSecond,
    suggestedCaptionStyle,
    suggestedTransition,
    suggestedTransitionSeconds,
    suggestedCutawayCadenceSeconds,
    notes,
    provenance: {
      sourceAssetId: assetId,
      sourceAssetName: media.asset.originalName,
      mode: "style_metrics_only",
      usesExternalAssets: false
    }
  };
}
