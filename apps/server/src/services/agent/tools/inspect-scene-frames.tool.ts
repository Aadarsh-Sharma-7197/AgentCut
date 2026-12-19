import fs from "node:fs/promises";
import type { AgentTool } from "../agent-tools.js";
import type { AgentExecutionContext } from "../agent-context.js";
import { getMediaAssetById } from "../../media.service.js";
import { getSceneDetection, getSceneFrame } from "../../scene-detection.service.js";
import { AgentNotFoundError, AgentValidationError } from "../agent-errors.js";

export interface InspectSceneFramesInput {
  assetId: string;
  sceneIndices?: number[];
  maxFrames?: number;
}

export interface InspectedSceneFrameMeta {
  sceneId: string;
  sceneIndex: number;
  start: number;
  end: number;
  representativeTimestamp: number;
  mimeType: "image/jpeg";
  byteLength: number;
}

export interface InspectSceneFramesOutput {
  status: "completed" | "unavailable";
  assetId: string;
  inspectedFrames: InspectedSceneFrameMeta[];
  message?: string;
}

export const inspectSceneFramesTool: AgentTool<InspectSceneFramesInput, InspectSceneFramesOutput> = {
  name: "inspect_scene_frames",
  description:
    "Load up to 4 representative JPEG keyframes for detected scenes of a video asset so Gemini Vision can inspect visual framing, subjects, lighting, and shot composition.",
  validate(input: unknown): InspectSceneFramesInput {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new AgentValidationError("inspect_scene_frames input must be an object with an 'assetId' string.");
    }
    const raw = input as Record<string, unknown>;
    if (typeof raw.assetId !== "string" || !raw.assetId.trim()) {
      throw new AgentValidationError("assetId is required and must be a non-empty string.");
    }
    const assetId = raw.assetId.trim();

    let sceneIndices: number[] | undefined;
    if (raw.sceneIndices !== undefined) {
      if (
        !Array.isArray(raw.sceneIndices) ||
        raw.sceneIndices.length > 8 ||
        !raw.sceneIndices.every((idx) => typeof idx === "number" && Number.isInteger(idx) && idx >= 0)
      ) {
        throw new AgentValidationError("sceneIndices must be an array of up to 8 non-negative integer scene indices.");
      }
      sceneIndices = raw.sceneIndices;
    }

    let maxFrames = 4;
    if (raw.maxFrames !== undefined) {
      if (typeof raw.maxFrames !== "number" || !Number.isFinite(raw.maxFrames) || raw.maxFrames < 1) {
        throw new AgentValidationError("maxFrames must be a positive integer.");
      }
      maxFrames = Math.min(4, Math.floor(raw.maxFrames));
    }

    return { assetId, sceneIndices, maxFrames };
  },
  async execute(input: InspectSceneFramesInput, context: AgentExecutionContext): Promise<InspectSceneFramesOutput> {
    context.checkCancellation();

    const asset = await getMediaAssetById(context.projectId, input.assetId);
    if (!asset) {
      throw new AgentNotFoundError(`Media asset '${input.assetId}' not found in project '${context.projectId}'.`);
    }

    const analysis = await getSceneDetection(context.projectId, input.assetId);
    if (!analysis || analysis.status !== "completed" || analysis.scenes.length === 0) {
      return {
        status: "unavailable",
        assetId: input.assetId,
        inspectedFrames: [],
        message: "Scene detection has not completed for this asset. Run detect scenes first to inspect frames visually."
      };
    }

    const limit = input.maxFrames ?? 4;
    let chosen = analysis.scenes;
    if (input.sceneIndices && input.sceneIndices.length > 0) {
      const wanted = new Set(input.sceneIndices);
      chosen = analysis.scenes.filter((s) => wanted.has(s.index)).slice(0, limit);
    } else if (analysis.scenes.length > limit) {
      const step = (analysis.scenes.length - 1) / Math.max(1, limit - 1);
      const picked = new Set<number>();
      for (let i = 0; i < limit; i++) {
        picked.add(Math.round(i * step));
      }
      chosen = Array.from(picked)
        .sort((a, b) => a - b)
        .map((idx) => analysis.scenes[idx])
        .filter(Boolean);
    } else {
      chosen = analysis.scenes.slice(0, limit);
    }

    const existingFrames = context.visualFrames ?? [];
    const inspectedFrames: InspectedSceneFrameMeta[] = [];

    for (const scene of chosen) {
      context.checkCancellation();
      const frame = await getSceneFrame(context.projectId, input.assetId, analysis.id, scene.id);
      if (!frame) continue;

      const bytes = await fs.readFile(frame.filePath);
      if (bytes.length === 0 || bytes.length > 2 * 1024 * 1024) continue;

      const dataBase64 = bytes.toString("base64");
      const frameEntry = {
        assetId: input.assetId,
        sceneId: scene.id,
        sceneIndex: scene.index,
        representativeTimestamp: scene.representativeTimestamp,
        mimeType: "image/jpeg" as const,
        dataBase64
      };

      const deduped = existingFrames.filter(
        (f) => !(f.assetId === input.assetId && f.sceneId === scene.id)
      );
      deduped.push(frameEntry);
      existingFrames.splice(0, existingFrames.length, ...deduped.slice(-6));

      inspectedFrames.push({
        sceneId: scene.id,
        sceneIndex: scene.index,
        start: scene.start,
        end: scene.end,
        representativeTimestamp: scene.representativeTimestamp,
        mimeType: "image/jpeg",
        byteLength: bytes.length
      });
    }

    context.visualFrames = existingFrames;

    if (inspectedFrames.length === 0) {
      return {
        status: "unavailable",
        assetId: input.assetId,
        inspectedFrames: [],
        message: "No readable scene keyframes were available for visual inspection."
      };
    }

    return {
      status: "completed",
      assetId: input.assetId,
      inspectedFrames,
      message: `Loaded ${inspectedFrames.length} JPEG scene keyframe(s) into multimodal context ordered as attached images.`
    };
  }
};
