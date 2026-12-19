import type { AgentTool } from "../agent-tools.js";
import type { AgentExecutionContext } from "../agent-context.js";
import { getMediaAssetById } from "../../media.service.js";
import { getBeatMap } from "../../beat-map.service.js";
import { AgentNotFoundError, AgentValidationError } from "../agent-errors.js";

export interface SearchBeatsInput {
  assetId: string;
  minTime?: number;
  maxTime?: number;
}

export interface SearchBeatsOutput {
  status: "completed" | "unavailable";
  analysisVersion: string;
  reliable: boolean;
  tempoBpm?: number;
  totalBeats: number;
  beats: number[];
  message: string;
}

export const searchBeatsTool: AgentTool<SearchBeatsInput, SearchBeatsOutput> = {
  name: "search_beats",
  description: "Retrieve analyzed musical beat timestamps and BPM for an imported audio or video asset.",
  validate(input: unknown): SearchBeatsInput {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new AgentValidationError("search_beats input must be an object with an 'assetId' string.");
    }
    const raw = input as Record<string, unknown>;
    if (typeof raw.assetId !== "string" || !raw.assetId.trim()) {
      throw new AgentValidationError("assetId is required and must be a non-empty string.");
    }
    const minTime = typeof raw.minTime === "number" && Number.isFinite(raw.minTime) && raw.minTime >= 0
      ? raw.minTime
      : undefined;
    const maxTime = typeof raw.maxTime === "number" && Number.isFinite(raw.maxTime) && raw.maxTime > 0
      ? raw.maxTime
      : undefined;
    return { assetId: raw.assetId.trim(), minTime, maxTime };
  },
  async execute(input: SearchBeatsInput, context: AgentExecutionContext): Promise<SearchBeatsOutput> {
    context.checkCancellation();
    const asset = await getMediaAssetById(context.projectId, input.assetId);
    if (!asset) {
      throw new AgentNotFoundError(`Media asset '${input.assetId}' not found in project '${context.projectId}'.`);
    }

    const beatMap = await getBeatMap(context.projectId, input.assetId);
    if (!beatMap || beatMap.status !== "completed") {
      return {
        status: "unavailable",
        analysisVersion: beatMap?.analysisVersion ?? "librosa-beats-v1",
        reliable: false,
        totalBeats: 0,
        beats: [],
        message: "Beat map has not been analyzed yet. Ask the user to run Beat Detection on this soundtrack first."
      };
    }

    const filtered = beatMap.beats.filter((t) => {
      if (input.minTime !== undefined && t < input.minTime) return false;
      if (input.maxTime !== undefined && t > input.maxTime) return false;
      return true;
    });

    return {
      status: "completed",
      analysisVersion: beatMap.analysisVersion,
      reliable: beatMap.reliable,
      ...(beatMap.tempoBpm !== undefined ? { tempoBpm: beatMap.tempoBpm } : {}),
      totalBeats: filtered.length,
      beats: filtered.slice(0, 200),
      message: beatMap.reason || (beatMap.reliable ? "Detected reliable beats." : "Beat map unreliable.")
    };
  }
};
