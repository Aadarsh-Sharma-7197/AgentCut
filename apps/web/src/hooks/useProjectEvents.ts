import { useEffect, useRef, useState } from "react";
import type { AgentRequestStatus, RenderJobStatus } from "@agentcut/shared";

export type ProjectRealtimeEvent =
  | {
      type: "ws:connected";
      projectId: string;
    }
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

export function useProjectEvents(
  projectId: string | undefined,
  onEvent: (event: ProjectRealtimeEvent) => void,
  enabled = true
): { connected: boolean } {
  const [connected, setConnected] = useState(false);
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    if (!enabled || !projectId || typeof window === "undefined" || typeof WebSocket === "undefined") {
      setConnected(false);
      return;
    }

    let disposed = false;
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const url = `${protocol}//${window.location.host}/ws?projectId=${encodeURIComponent(projectId)}`;

      try {
        socket = new WebSocket(url);
      } catch {
        setConnected(false);
        return;
      }

      socket.onopen = () => {
        if (disposed) return;
        attempt = 0;
        setConnected(true);
      };

      socket.onmessage = (msg) => {
        if (disposed || typeof msg.data !== "string") return;
        try {
          const parsed = JSON.parse(msg.data) as ProjectRealtimeEvent;
          if (parsed && typeof parsed.type === "string") {
            handlerRef.current(parsed);
          }
        } catch {}
      };

      socket.onerror = () => {
        if (disposed) return;
        setConnected(false);
      };

      socket.onclose = () => {
        if (disposed) return;
        setConnected(false);
        const delayMs = Math.min(10000, 750 * Math.pow(2, attempt));
        attempt += 1;
        reconnectTimer = setTimeout(connect, delayMs);
      };
    };

    connect();

    return () => {
      disposed = true;
      setConnected(false);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (socket) {
        try {
          socket.close();
        } catch {}
      }
    };
  }, [projectId, enabled]);

  return { connected };
}
