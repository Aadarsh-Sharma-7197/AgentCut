import type { TranscriptData } from "@agentcut/shared";
import type { ServerResolvedRenderPlan } from "./render-plan.service.js";
import { getTranscriptionWithTranscript } from "./transcription.service.js";

export class MissingTranscriptError extends Error {}

export async function loadCaptionSources(projectId: string, plan: ServerResolvedRenderPlan) {
  const roles = new Map(plan.tracks.map(track => [track.trackId, track.role]));
  const dialogue = plan.audioClips.filter(clip => roles.get(clip.trackId) !== "music");
  const clips = dialogue.length ? dialogue : plan.videoClips.filter(clip => clip.hasAudio && roles.get(clip.trackId) !== "broll");
  const transcripts = new Map<string, TranscriptData>();
  for (const id of new Set(clips.map(clip => clip.assetId))) {
    const result = await getTranscriptionWithTranscript(projectId, id);
    if (!result?.transcript) throw new MissingTranscriptError("Transcribe each dialogue source in Media bin before exporting captions.");
    transcripts.set(id, result.transcript);
  }
  return { clips, transcripts };
}
