import type { AgentRequestStatus, RenderJobStatus } from "@agentcut/shared";
import { RedisConfigurationError, publishToRedisChannel } from "../config/redis.js";

export type ProjectRealtimeEvent =
  | {
      type: "render:update";
      projectId: string;
      jobId: string;
      status: RenderJobStatus;
      progress: number;
      error?: string;
    }
  | {
      type: "analysis:update";
      projectId: string;
      assetId: string;
      modality: "audio" | "silence" | "transcription" | "scenes" | "speakers";
      status: string;
      error?: string;
    }
  | {
      type: "agent:update";
      projectId: string;
      requestId: string;
      status: AgentRequestStatus;
      error?: string;
    };

export function projectEventsChannel(projectId: string): string {
  return `agentcut:events:${projectId}`;
}

export async function publishProjectEvent(event: ProjectRealtimeEvent): Promise<void> {
  try {
    await publishToRedisChannel(projectEventsChannel(event.projectId), JSON.stringify(event));
  } catch (err) {
    if (err instanceof RedisConfigurationError) {
      console.warn("[RedisPubSub]", err.message);
      return;
    }
    console.warn("[RedisPubSub] Failed publishing project event:", err instanceof Error ? err.message : err);
  }
}
