import type { Server } from "node:http";
import type { Duplex } from "node:stream";
import { ObjectId } from "mongodb";
import { WebSocketServer, WebSocket } from "ws";
import type { Redis } from "ioredis";
import { getDB } from "../config/db.js";
import { createRedisSubscriber } from "../config/redis.js";
import { sessionDigest } from "../routes/auth.routes.js";
import { projectEventsChannel } from "../queues/events.js";

interface SessionDoc {
  digest: string;
  owner: ObjectId;
  expires: Date;
}

interface ProjectDoc {
  _id: ObjectId;
  ownerId: string;
}

function rejectUpgrade(socket: Duplex, statusCode: 400 | 401 | 403 | 404, message: string): void {
  const statusText =
    statusCode === 400
      ? "Bad Request"
      : statusCode === 401
        ? "Unauthorized"
        : statusCode === 403
          ? "Forbidden"
          : "Not Found";
  try {
    socket.write(`HTTP/1.1 ${statusCode} ${statusText}\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${message}`);
  } catch {}
  socket.destroy();
}

export interface WebSocketServerHandle {
  close: () => Promise<void>;
  dispatchLocalMessage?: (projectId: string, payload: string) => void;
}

/**
 * Attaches an authenticated WebSocket server on `/ws?projectId=<id>` backed by Redis Pub/Sub.
 * Verifies the `agentcut_session` cookie and MongoDB project ownership prior to HTTP upgrade.
 */
export function attachWebSocketServer(
  httpServer: Server,
  options?: { subscriberFactory?: () => Redis }
): WebSocketServerHandle {
  const wss = new WebSocketServer({ noServer: true });
  const socketsByProject = new Map<string, Set<WebSocket>>();
  let subscriber: Redis | null = null;
  let subscriberConnecting = false;
  let closed = false;

  const deliverToProject = (projectId: string, payload: string) => {
    const clients = socketsByProject.get(projectId);
    if (!clients || clients.size === 0) return;
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(payload);
      }
    }
  };

  async function ensureSubscriber(): Promise<Redis | null> {
    if (closed) return null;
    if (subscriber) return subscriber;
    if (subscriberConnecting) {
      await new Promise((r) => setTimeout(r, 50));
      return subscriber;
    }
    subscriberConnecting = true;
    try {
      const sub = options?.subscriberFactory ? options.subscriberFactory() : createRedisSubscriber();
      sub.on("message", (channel: string, message: string) => {
        const prefix = "agentcut:events:";
        if (!channel.startsWith(prefix)) return;
        const projectId = channel.slice(prefix.length);
        deliverToProject(projectId, message);
      });
      sub.on("error", (err) => {
        console.error("[WebSocket:RedisSub] Error:", err.message);
      });
      subscriber = sub;
      return sub;
    } catch (err) {
      console.error("[WebSocket] Failed to initialize Redis subscriber:", err instanceof Error ? err.message : err);
      return null;
    } finally {
      subscriberConnecting = false;
    }
  }

  async function subscribeSocket(projectId: string, ws: WebSocket) {
    let clients = socketsByProject.get(projectId);
    const firstForProject = !clients || clients.size === 0;
    if (!clients) {
      clients = new Set<WebSocket>();
      socketsByProject.set(projectId, clients);
    }
    clients.add(ws);

    if (firstForProject) {
      const sub = await ensureSubscriber();
      if (sub) {
        await sub.subscribe(projectEventsChannel(projectId)).catch(() => {});
      }
    }

    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "ws:connected", projectId }));
    }
  }

  function unsubscribeSocket(projectId: string, ws: WebSocket) {
    const clients = socketsByProject.get(projectId);
    if (!clients) return;
    clients.delete(ws);
    if (clients.size === 0) {
      socketsByProject.delete(projectId);
      if (subscriber) {
        void subscriber.unsubscribe(projectEventsChannel(projectId)).catch(() => {});
      }
    }
  }

  const heartbeatInterval = setInterval(() => {
    for (const clients of socketsByProject.values()) {
      for (const client of clients) {
        if (client.readyState === WebSocket.OPEN) {
          client.ping();
        }
      }
    }
  }, 30000);

  const onUpgrade = async (req: import("node:http").IncomingMessage, socket: Duplex, head: Buffer) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      if (url.pathname !== "/ws") {
        rejectUpgrade(socket, 404, "WebSocket endpoint not found.");
        return;
      }

      const projectId = url.searchParams.get("projectId") || "";
      if (!ObjectId.isValid(projectId)) {
        rejectUpgrade(socket, 400, "Invalid or missing projectId query parameter.");
        return;
      }

      const key = sessionDigest(req.headers.cookie);
      if (!key) {
        rejectUpgrade(socket, 401, "Sign in required for realtime updates.");
        return;
      }

      const db = getDB();
      const session = await db.collection<SessionDoc>("sessions").findOne({
        digest: key,
        expires: { $gt: new Date() }
      });
      if (!session) {
        rejectUpgrade(socket, 401, "Session expired.");
        return;
      }

      const ownedProject = await db.collection<ProjectDoc>("projects").findOne(
        { _id: new ObjectId(projectId), ownerId: session.owner.toString() },
        { projection: { _id: 1 } }
      );
      if (!ownedProject) {
        rejectUpgrade(socket, 403, "Project access denied.");
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.on("close", () => unsubscribeSocket(projectId, ws));
        ws.on("error", () => unsubscribeSocket(projectId, ws));
        void subscribeSocket(projectId, ws);
      });
    } catch {
      rejectUpgrade(socket, 401, "WebSocket authentication failed.");
    }
  };

  httpServer.on("upgrade", (req, socket, head) => {
    void onUpgrade(req, socket, head);
  });

  return {
    dispatchLocalMessage: deliverToProject,
    close: async () => {
      closed = true;
      clearInterval(heartbeatInterval);
      for (const clients of socketsByProject.values()) {
        for (const ws of clients) {
          try {
            ws.close(1001, "Server shutting down");
          } catch {}
        }
      }
      socketsByProject.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      if (subscriber) {
        const sub = subscriber;
        subscriber = null;
        await sub.quit().catch(() => sub.disconnect());
      }
    }
  };
}
