import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  DeleteObjectsCommand,
  HeadBucketCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  ListPartsCommand
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export class ObjectStorageConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ObjectStorageConfigurationError";
  }
}

export interface S3Config {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle: boolean;
}

export function getS3Config(): S3Config {
  const bucket = process.env.S3_BUCKET?.trim();
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();
  const region = process.env.S3_REGION?.trim() || "us-east-1";
  const endpoint = process.env.S3_ENDPOINT?.trim() || undefined;
  const forcePathStyleEnv = process.env.S3_FORCE_PATH_STYLE?.trim().toLowerCase();
  const forcePathStyle =
    forcePathStyleEnv === "true" ||
    forcePathStyleEnv === "1" ||
    (forcePathStyleEnv === undefined && Boolean(endpoint));

  const role = process.env.S3_USE_AWS_CREDENTIAL_CHAIN === "1";
  if(role && (endpoint || accessKeyId || secretAccessKey)){
    throw new ObjectStorageConfigurationError("AWS credential chain mode requires the default S3 endpoint and no explicit S3 keys.");
  }
  if (!bucket || (!role && (!accessKeyId || !secretAccessKey))) {
    throw new ObjectStorageConfigurationError(
      "S3 Object Storage is not configured. Strict S3 mode requires S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY."
    );
  }

  return {
    bucket,
    region,
    endpoint,
    accessKeyId,
    secretAccessKey,
    forcePathStyle
  };
}

let s3Client: S3Client | null = null;

export function getS3Client(): S3Client {
  if (!s3Client) {
    const cfg = getS3Config();
    // Local S3rver stores AWS chunk headers as object bytes. Keep SDK
    // defaults on real buckets and avoid optional trailers on loopback.
    const loopback = cfg.endpoint && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(cfg.endpoint).hostname);
    s3Client = new S3Client({
      ...(loopback ? { requestChecksumCalculation: "WHEN_REQUIRED" as const } : {}),
      region: cfg.region,
      endpoint: cfg.endpoint,
      forcePathStyle: cfg.forcePathStyle,
      ...(cfg.accessKeyId && cfg.secretAccessKey ? { credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey
      }} : {})
    });
  }
  return s3Client;
}

export function resetS3ClientForTest(): void {
  s3Client = null;
}

export function setS3ClientForTest(client: S3Client | null): void {
  s3Client = client;
}

function assertSafeSegment(segment: string, label: string): string {
  if (!segment || /[/\\]|\.\./.test(segment)) {
    throw new Error(`Invalid ${label} for object storage key.`);
  }
  return segment;
}

export function mediaObjectKey(projectId: string, storedFileName: string): string {
  return `projects/${assertSafeSegment(projectId, "projectId")}/media/${assertSafeSegment(storedFileName, "storedFileName")}`;
}

export function exportObjectKey(projectId: string, fileName: string): string {
  return `projects/${assertSafeSegment(projectId, "projectId")}/exports/${assertSafeSegment(fileName, "fileName")}`;
}

export function analysisAudioObjectKey(projectId: string, assetId: string): string {
  return `projects/${assertSafeSegment(projectId, "projectId")}/analysis/${assertSafeSegment(assetId, "assetId")}/audio.wav`;
}

export function analysisTranscriptObjectKey(projectId: string, assetId: string): string {
  return `projects/${assertSafeSegment(projectId, "projectId")}/analysis/${assertSafeSegment(assetId, "assetId")}/transcript.json`;
}

export function sceneFrameObjectKey(
  projectId: string,
  assetId: string,
  analysisId: string,
  sceneId: string
): string {
  return `projects/${assertSafeSegment(projectId, "projectId")}/analysis/${assertSafeSegment(assetId, "assetId")}/scenes/${assertSafeSegment(analysisId, "analysisId")}/${assertSafeSegment(sceneId, "sceneId")}.jpg`;
}

export async function ensureBucketExists(): Promise<void> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

export async function createPresignedPutUrl(options: {
  key: string;
  contentType: string;
  expiresInSeconds?: number;
}): Promise<string> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: options.key,
    ContentType: options.contentType
  });
  return getSignedUrl(client, command, {
    expiresIn: options.expiresInSeconds ?? 900
  });
}

export async function createPresignedGetUrl(options: {
  key: string;
  expiresInSeconds?: number;
  downloadFileName?: string;
}): Promise<string> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: options.key,
    ...(options.downloadFileName
      ? { ResponseContentDisposition: `attachment; filename="${options.downloadFileName.replace(/"/g, "")}"` }
      : {})
  });
  return getSignedUrl(client, command, {
    expiresIn: options.expiresInSeconds ?? 3600
  });
}

export async function headObject(key: string): Promise<{
  contentLength: number;
  contentType?: string;
  eTag?: string;
} | null> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  try {
    const res = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return {
      contentLength: res.ContentLength ?? 0,
      contentType: res.ContentType,
      eTag: res.ETag
    };
  } catch (err: unknown) {
    const meta = err as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (meta?.name === "NotFound" || meta?.$metadata?.httpStatusCode === 404) {
      return null;
    }
    throw err;
  }
}

export async function putObjectFromFile(
  key: string,
  localPath: string,
  contentType: string
): Promise<void> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  const stat = await fs.promises.stat(localPath);
  const stream = fs.createReadStream(localPath);
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: stream,
      ContentLength: stat.size,
      ContentType: contentType
    })
  );
  if (contentType === "video/mp4") {
    const stored = await headObject(key);
    if (stored?.contentLength !== stat.size) {
      throw new Error("Stored video size differs from the verified render. Check object storage transfer encoding.");
    }
  }
}

export async function putObjectBuffer(
  key: string,
  body: Buffer | string,
  contentType: string
): Promise<void> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentType: contentType
    })
  );
}

export async function getObjectStream(
  key: string,
  range?: string
): Promise<{
  stream: Readable;
  contentLength: number;
  contentType: string;
  contentRange?: string;
}> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  const res = await client.send(
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ...(range ? { Range: range } : {})
    })
  );
  if (!res.Body) {
    throw new Error(`Object '${key}' returned an empty body.`);
  }
  return {
    stream: res.Body as Readable,
    contentLength: res.ContentLength ?? 0,
    contentType: res.ContentType || "application/octet-stream",
    contentRange: res.ContentRange
  };
}

export async function downloadObjectToFile(key: string, localPath: string): Promise<void> {
  const dir = path.dirname(localPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${localPath}.${process.pid}.${Date.now()}.s3tmp`;
  const { stream } = await getObjectStream(key);
  try {
    await pipeline(stream, fs.createWriteStream(tmpPath));
    fs.renameSync(tmpPath, localPath);
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {}
    }
    throw err;
  }
}

/**
 * Ensures an S3 object exists at localPath for FFmpeg/FFprobe/Whisper processing.
 * Reuses non-empty cached scratch files when already present on this worker.
 */
export async function ensureLocalObject(key: string, localPath: string): Promise<string> {
  getS3Config();
  if (fs.existsSync(localPath)) {
    try {
      const stat = fs.statSync(localPath);
      if (stat.size > 0) {
        return localPath;
      }
    } catch {}
  }
  await downloadObjectToFile(key, localPath);
  return localPath;
}

export async function deleteObject(key: string): Promise<void> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

export async function createMultipartUpload(options: {
  key: string;
  contentType: string;
}): Promise<string> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  const res = await client.send(
    new CreateMultipartUploadCommand({
      Bucket: bucket,
      Key: options.key,
      ContentType: options.contentType
    })
  );
  if (!res.UploadId) {
    throw new Error(`Failed to initiate multipart upload for '${options.key}'.`);
  }
  return res.UploadId;
}

export async function createPresignedUploadPartUrl(options: {
  key: string;
  uploadId: string;
  partNumber: number;
  expiresInSeconds?: number;
}): Promise<string> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  const command = new UploadPartCommand({
    Bucket: bucket,
    Key: options.key,
    UploadId: options.uploadId,
    PartNumber: options.partNumber
  });
  return getSignedUrl(client, command, {
    expiresIn: options.expiresInSeconds ?? 900
  });
}

export async function listMultipartParts(
  key: string,
  uploadId: string
): Promise<Array<{ partNumber: number; eTag: string; size: number }>> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  const collected: Array<{ partNumber: number; eTag: string; size: number }> = [];
  let marker: string | undefined;

  do {
    const res = await client.send(
      new ListPartsCommand({
        Bucket: bucket,
        Key: key,
        UploadId: uploadId,
        ...(marker ? { PartNumberMarker: marker } : {})
      })
    );
    for (const part of res.Parts ?? []) {
      if (part.PartNumber && part.ETag) {
        collected.push({
          partNumber: part.PartNumber,
          eTag: part.ETag,
          size: part.Size ?? 0
        });
      }
    }
    marker = res.IsTruncated ? res.NextPartNumberMarker : undefined;
  } while (marker);

  return collected.sort((a, b) => a.partNumber - b.partNumber);
}

export async function completeMultipartUpload(options: {
  key: string;
  uploadId: string;
  parts: Array<{ partNumber: number; eTag: string }>;
}): Promise<void> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  const sorted = [...options.parts].sort((a, b) => a.partNumber - b.partNumber);
  await client.send(
    new CompleteMultipartUploadCommand({
      Bucket: bucket,
      Key: options.key,
      UploadId: options.uploadId,
      MultipartUpload: {
        Parts: sorted.map((p) => ({ PartNumber: p.partNumber, ETag: p.eTag }))
      }
    })
  );
}

export async function abortMultipartUpload(key: string, uploadId: string): Promise<void> {
  const client = getS3Client();
  const { bucket } = getS3Config();
  await client.send(
    new AbortMultipartUploadCommand({
      Bucket: bucket,
      Key: key,
      UploadId: uploadId
    })
  );
}

export async function deleteProjectObjects(projectId: string): Promise<number> {
  const safeId = assertSafeSegment(projectId, "projectId");
  const client = getS3Client();
  const { bucket } = getS3Config();
  const prefix = `projects/${safeId}/`;
  let deleted = 0;
  let continuationToken: string | undefined;

  do {
    const listed = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken
      })
    );
    const keys = (listed.Contents || [])
      .map((item) => item.Key)
      .filter((k): k is string => Boolean(k));

    if (keys.length > 0) {
      await client.send(
        new DeleteObjectsCommand({
          Bucket: bucket,
          Delete: {
            Objects: keys.map((Key) => ({ Key })),
            Quiet: true
          }
        })
      );
      deleted += keys.length;
    }

    continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (continuationToken);

  return deleted;
}
