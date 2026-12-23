import http from "node:http";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import type { Redis } from "ioredis";
import { setRedisPublisherForTest } from "./config/redis.js";
import { resetS3ClientForTest } from "./services/object-storage.service.js";
import {
  dispatchAgentJobForTest,
  dispatchFirstCutJobForTest,
  dispatchMediaAnalysisJobForTest,
  dispatchRenderJobForTest,
  setBullMQTestHooks,
  type AgentQueueJobData,
  type FirstCutQueueJobData,
  type MediaAnalysisQueueJobData,
  type RenderQueueJobData
} from "./queues/bullmq.service.js";

export interface MockS3Handle {
  endpoint: string;
  bucket: string;
  objects: Map<string, { body: Buffer; contentType: string; eTag: string }>;
  close: () => Promise<void>;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function decodeAwsChunkedIfNeeded(req: http.IncomingMessage, body: Buffer): Buffer {
  const sha = String(req.headers["x-amz-content-sha256"] || "");
  const enc = String(req.headers["content-encoding"] || "");
  if (!sha.startsWith("STREAMING-") && !enc.includes("aws-chunked")) {
    return body;
  }
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset < body.length) {
    const crlf = body.indexOf("\r\n", offset);
    if (crlf === -1) break;
    const headerLine = body.subarray(offset, crlf).toString("ascii");
    const sizeHex = headerLine.split(";")[0].trim();
    const chunkLen = parseInt(sizeHex, 16);
    if (!Number.isFinite(chunkLen) || chunkLen < 0) break;
    offset = crlf + 2;
    if (chunkLen === 0) break;
    parts.push(body.subarray(offset, offset + chunkLen));
    offset += chunkLen + 2;
  }
  return parts.length > 0 ? Buffer.concat(parts) : body;
}

/**
 * Starts a local HTTP S3-compatible server on 127.0.0.1 for tests so the real
 * AWS SDK v3 S3Client & request presigner exercise real HTTP requests without Docker.
 */
export async function startMockS3Server(bucket = "agentcut-test"): Promise<MockS3Handle> {
  const objects = new Map<string, { body: Buffer; contentType: string; eTag: string }>();
  const multipartUploads = new Map<
    string,
    { key: string; contentType: string; parts: Map<number, { body: Buffer; eTag: string }> }
  >();

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = decodeURIComponent(url.pathname).replace(/^\/+/, "");
    const parts = pathname.split("/");
    const reqBucket = parts[0];
    const key = parts.slice(1).join("/");

    if (!reqBucket || reqBucket !== bucket) {
      res.statusCode = 404;
      res.end("<Error><Code>NoSuchBucket</Code></Error>");
      return;
    }

    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);

      // Bucket-level operations
      if (!key) {
        if (req.method === "HEAD" || req.method === "PUT") {
          res.statusCode = 200;
          res.end();
          return;
        }
        if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
          const prefix = url.searchParams.get("prefix") || "";
          const matched = Array.from(objects.entries())
            .filter(([k]) => k.startsWith(prefix))
            .map(
              ([k, obj]) =>
                `<Contents><Key>${escapeXml(k)}</Key><Size>${obj.body.length}</Size><ETag>${escapeXml(obj.eTag)}</ETag></Contents>`
            )
            .join("");
          res.setHeader("Content-Type", "application/xml");
          res.statusCode = 200;
          res.end(
            `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${escapeXml(bucket)}</Name><IsTruncated>false</IsTruncated>${matched}</ListBucketResult>`
          );
          return;
        }
        if (req.method === "POST" && url.searchParams.has("delete")) {
          const xml = body.toString("utf8");
          const keys = Array.from(xml.matchAll(/<Key>([^<]+)<\/Key>/g)).map((m) => m[1]);
          for (const k of keys) {
            objects.delete(k);
          }
          res.setHeader("Content-Type", "application/xml");
          res.statusCode = 200;
          res.end(`<?xml version="1.0" encoding="UTF-8"?><DeleteResult></DeleteResult>`);
          return;
        }
      }

      // S3 Multipart Upload API endpoints on key
      if (key && req.method === "POST" && url.searchParams.has("uploads")) {
        const uploadId = crypto.randomUUID();
        const contentType = String(req.headers["content-type"] || "application/octet-stream");
        multipartUploads.set(uploadId, { key, contentType, parts: new Map() });
        res.setHeader("Content-Type", "application/xml");
        res.statusCode = 200;
        res.end(
          `<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult><Bucket>${escapeXml(bucket)}</Bucket><Key>${escapeXml(key)}</Key><UploadId>${escapeXml(uploadId)}</UploadId></InitiateMultipartUploadResult>`
        );
        return;
      }

      if (key && req.method === "PUT" && url.searchParams.has("uploadId") && url.searchParams.has("partNumber")) {
        const uploadId = url.searchParams.get("uploadId") || "";
        const partNumber = parseInt(url.searchParams.get("partNumber") || "0", 10);
        const session = multipartUploads.get(uploadId);
        if (!session || session.key !== key || partNumber < 1) {
          res.statusCode = 404;
          res.end("<Error><Code>NoSuchUpload</Code></Error>");
          return;
        }
        const payload = decodeAwsChunkedIfNeeded(req, body);
        const eTag = `"${crypto.createHash("md5").update(payload).digest("hex")}"`;
        session.parts.set(partNumber, { body: payload, eTag });
        res.setHeader("ETag", eTag);
        res.statusCode = 200;
        res.end();
        return;
      }

      if (key && req.method === "GET" && url.searchParams.has("uploadId")) {
        const uploadId = url.searchParams.get("uploadId") || "";
        const session = multipartUploads.get(uploadId);
        if (!session || session.key !== key) {
          res.statusCode = 404;
          res.end("<Error><Code>NoSuchUpload</Code></Error>");
          return;
        }
        const partsXml = Array.from(session.parts.entries())
          .sort((a, b) => a[0] - b[0])
          .map(
            ([partNumber, p]) =>
              `<Part><PartNumber>${partNumber}</PartNumber><ETag>${escapeXml(p.eTag)}</ETag><Size>${p.body.length}</Size></Part>`
          )
          .join("");
        res.setHeader("Content-Type", "application/xml");
        res.statusCode = 200;
        res.end(
          `<?xml version="1.0" encoding="UTF-8"?><ListPartsResult><Bucket>${escapeXml(bucket)}</Bucket><Key>${escapeXml(key)}</Key><UploadId>${escapeXml(uploadId)}</UploadId><IsTruncated>false</IsTruncated>${partsXml}</ListPartsResult>`
        );
        return;
      }

      if (key && req.method === "POST" && url.searchParams.has("uploadId")) {
        const uploadId = url.searchParams.get("uploadId") || "";
        const session = multipartUploads.get(uploadId);
        if (!session || session.key !== key) {
          res.statusCode = 404;
          res.end("<Error><Code>NoSuchUpload</Code></Error>");
          return;
        }
        const xml = body.toString("utf8");
        const requestedParts = Array.from(
          xml.matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)
        ).map((m) => parseInt(m[1], 10));
        const ordered = (requestedParts.length > 0 ? requestedParts : Array.from(session.parts.keys()).sort((a, b) => a - b))
          .map((pn) => {
            const p = session.parts.get(pn);
            if (!p) throw new Error("InvalidPart");
            return p.body;
          });
        const assembled = Buffer.concat(ordered);
        const eTag = `"${crypto.createHash("md5").update(assembled).digest("hex")}"`;
        objects.set(key, { body: assembled, contentType: session.contentType, eTag });
        multipartUploads.delete(uploadId);
        res.setHeader("Content-Type", "application/xml");
        res.statusCode = 200;
        res.end(
          `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUploadResult><Bucket>${escapeXml(bucket)}</Bucket><Key>${escapeXml(key)}</Key><ETag>${escapeXml(eTag)}</ETag></CompleteMultipartUploadResult>`
        );
        return;
      }

      if (key && req.method === "DELETE" && url.searchParams.has("uploadId")) {
        const uploadId = url.searchParams.get("uploadId") || "";
        multipartUploads.delete(uploadId);
        res.statusCode = 204;
        res.end();
        return;
      }

      if (req.method === "PUT") {
        const payload = decodeAwsChunkedIfNeeded(req, body);
        const contentType = String(req.headers["content-type"] || "application/octet-stream");
        const eTag = `"${crypto.createHash("md5").update(payload).digest("hex")}"`;
        objects.set(key, { body: payload, contentType, eTag });
        res.setHeader("ETag", eTag);
        res.statusCode = 200;
        res.end();
        return;
      }

      if (req.method === "DELETE") {
        objects.delete(key);
        res.statusCode = 204;
        res.end();
        return;
      }

      const item = objects.get(key);
      if (!item) {
        res.statusCode = 404;
        res.setHeader("Content-Type", "application/xml");
        res.end("<Error><Code>NoSuchKey</Code></Error>");
        return;
      }

      if (req.method === "HEAD") {
        res.setHeader("Content-Length", item.body.length);
        res.setHeader("Content-Type", item.contentType);
        res.setHeader("ETag", item.eTag);
        res.statusCode = 200;
        res.end();
        return;
      }

      if (req.method === "GET") {
        const range = req.headers.range;
        if (typeof range === "string" && range.startsWith("bytes=")) {
          const [rawStart, rawEnd] = range.slice(6).split("-");
          const start = parseInt(rawStart, 10);
          const end = rawEnd ? Math.min(item.body.length - 1, parseInt(rawEnd, 10)) : item.body.length - 1;
          if (!Number.isFinite(start) || start < 0 || start > end || start >= item.body.length) {
            res.statusCode = 416;
            res.setHeader("Content-Range", `bytes */${item.body.length}`);
            res.end();
            return;
          }
          const slice = item.body.subarray(start, end + 1);
          res.statusCode = 206;
          res.setHeader("Content-Range", `bytes ${start}-${end}/${item.body.length}`);
          res.setHeader("Content-Length", slice.length);
          res.setHeader("Content-Type", item.contentType);
          res.setHeader("ETag", item.eTag);
          res.end(slice);
          return;
        }
        res.statusCode = 200;
        res.setHeader("Content-Length", item.body.length);
        res.setHeader("Content-Type", item.contentType);
        res.setHeader("ETag", item.eTag);
        res.end(item.body);
        return;
      }

      res.statusCode = 405;
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const endpoint = `http://127.0.0.1:${port}`;

  process.env.S3_ENDPOINT = endpoint;
  process.env.S3_BUCKET = bucket;
  process.env.S3_REGION = "us-east-1";
  process.env.S3_ACCESS_KEY_ID = "testadmin";
  process.env.S3_SECRET_ACCESS_KEY = "testsecret";
  process.env.S3_FORCE_PATH_STYLE = "true";
  resetS3ClientForTest();

  return {
    endpoint,
    bucket,
    objects,
    close: async () => {
      resetS3ClientForTest();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

export interface MockRedisQueueHarness {
  bus: EventEmitter;
  publishedEvents: Array<{ channel: string; message: string }>;
  enqueuedRenderJobs: RenderQueueJobData[];
  enqueuedAnalysisJobs: MediaAnalysisQueueJobData[];
  enqueuedAgentJobs: AgentQueueJobData[];
  enqueuedFirstCutJobs: FirstCutQueueJobData[];
  createSubscriberMock: () => Redis;
  teardown: () => void;
}

export function installMockRedisAndBullMQHooks(): MockRedisQueueHarness {
  const bus = new EventEmitter();
  const publishedEvents: Array<{ channel: string; message: string }> = [];
  const enqueuedRenderJobs: RenderQueueJobData[] = [];
  const enqueuedAnalysisJobs: MediaAnalysisQueueJobData[] = [];
  const enqueuedAgentJobs: AgentQueueJobData[] = [];
  const enqueuedFirstCutJobs: FirstCutQueueJobData[] = [];

  if (!process.env.REDIS_URL) {
    process.env.REDIS_URL = "redis://127.0.0.1:6379";
  }

  setRedisPublisherForTest(async (channel, message) => {
    publishedEvents.push({ channel, message });
    bus.emit("pubsub", channel, message);
  });

  const scheduledTimers = new Set<ReturnType<typeof setTimeout>>();

  setBullMQTestHooks({
    enqueueRender: async (data) => {
      enqueuedRenderJobs.push(data);
      const t = setTimeout(() => {
        scheduledTimers.delete(t);
        void dispatchRenderJobForTest(data).catch(() => {});
      }, 150);
      scheduledTimers.add(t);
    },
    enqueueAnalysis: async (data) => {
      enqueuedAnalysisJobs.push(data);
      const t = setTimeout(() => {
        scheduledTimers.delete(t);
        void dispatchMediaAnalysisJobForTest(data).catch(() => {});
      }, 10);
      scheduledTimers.add(t);
    },
    enqueueAgent: async (data) => {
      enqueuedAgentJobs.push(data);
      queueMicrotask(() => {
        void dispatchAgentJobForTest(data).catch(() => {});
      });
    },
    enqueueFirstCut: async (data) => {
      enqueuedFirstCutJobs.push(data);
      const t = setTimeout(() => {
        scheduledTimers.delete(t);
        void dispatchFirstCutJobForTest(data).catch(() => {});
      }, 15);
      scheduledTimers.add(t);
    }
  });

  const createSubscriberMock = () => {
    const emitter = new EventEmitter();
    const subscribed = new Set<string>();
    const onPubsub = (channel: string, message: string) => {
      if (subscribed.has(channel)) {
        emitter.emit("message", channel, message);
      }
    };
    bus.on("pubsub", onPubsub);

    return Object.assign(emitter, {
      subscribe: async (ch: string) => {
        subscribed.add(ch);
        return subscribed.size;
      },
      unsubscribe: async (ch: string) => {
        subscribed.delete(ch);
        return subscribed.size;
      },
      quit: async () => {
        bus.off("pubsub", onPubsub);
        return "OK";
      },
      disconnect: () => {
        bus.off("pubsub", onPubsub);
      }
    }) as unknown as Redis;
  };

  return {
    bus,
    publishedEvents,
    enqueuedRenderJobs,
    enqueuedAnalysisJobs,
    enqueuedAgentJobs,
    enqueuedFirstCutJobs,
    createSubscriberMock,
    teardown: () => {
      for (const t of scheduledTimers) {
        clearTimeout(t);
      }
      scheduledTimers.clear();
      setRedisPublisherForTest(null);
      setBullMQTestHooks(null);
    }
  };
}
