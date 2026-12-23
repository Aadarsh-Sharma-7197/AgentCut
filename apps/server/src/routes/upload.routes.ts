import { Router } from "express";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { ObjectId } from "mongodb";
import { getDB } from "../config/db.js";
import { getMaxUploadSizeBytes, resolveStoredFilePath, SUPPORTED_EXTENSIONS } from "../config/storage.js";
import { inspectVideo } from "../utils/ffprobe.js";
import { prepareTimelineMedia } from "../services/picture-clip.js";
import { isMediaAssetRole, type MediaAssetRole } from "@agentcut/shared";
import * as mediaService from "../services/media.service.js";
import * as projectService from "../services/project.service.js";
import {
  ObjectStorageConfigurationError,
  abortMultipartUpload,
  completeMultipartUpload,
  createMultipartUpload,
  createPresignedPutUrl,
  createPresignedUploadPartUrl,
  deleteObject,
  downloadObjectToFile,
  headObject,
  listMultipartParts,
  mediaObjectKey,
  putObjectFromFile
} from "../services/object-storage.service.js";

export const MULTIPART_CHUNK_BYTES = 5 * 1024 * 1024; // 5 MiB S3 standard minimum non-final part size
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const expiresAt = () => new Date(Date.now() + UPLOAD_TTL_MS);
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

interface UploadPartRecord {
  partNumber: number;
  eTag?: string;
  size?: number;
}

interface ResumableUploadSession {
  _id: string;
  projectId: string;
  mode: "multipart" | "single";
  name: string;
  size: number;
  mime: string;
  storedFileName: string;
  s3Key: string;
  multipartUploadId?: string;
  partBytes: number;
  totalParts: number;
  parts: UploadPartRecord[];
  role?: MediaAssetRole;
  assetId?: string;
  completing?: boolean;
  createdAt: Date;
  expires: Date;
}

const uploads = () => getDB().collection<ResumableUploadSession>("media_uploads");

export async function initUploadIndexes() {
  await uploads().createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  await uploads().createIndex({ projectId: 1 });
}

export const uploadRouter = Router({ mergeParams: true });

type Scope = { projectId: string; id: string; partNumber: string };

function validateUploadInput(name: unknown, size: unknown): string | null {
  if (
    typeof name !== "string" ||
    name.trim().length === 0 ||
    name.length > 255 ||
    !SUPPORTED_EXTENSIONS.some((ext) => ext === path.extname(name).toLowerCase()) ||
    !Number.isSafeInteger(size) ||
    (size as number) <= 0 ||
    (size as number) > getMaxUploadSizeBytes()
  ) {
    return "Invalid recording name, unsupported format, or file size exceeds limit.";
  }
  return null;
}

/**
 * Resumable multipart upload init/resume endpoint.
 * Persists manifest in MongoDB across browser reloads & API restarts.
 */
uploadRouter.post<Scope>("/", async (req, res, next) => {
  try {
    const { projectId } = req.params;
    if (typeof projectId !== "string" || !ObjectId.isValid(projectId)) {
      res.status(400).json({ error: "Invalid project ID format." });
      return;
    }

    const project = await projectService.getProjectById(projectId);
    if (!project) {
      res.status(404).json({ error: "Project not found." });
      return;
    }

    const body = req.body ?? {};
    const name = body.name ?? body.fileName;
    const size = body.size;
    const rawMime = body.mimeType ?? body.mime;
    const role: MediaAssetRole | undefined = isMediaAssetRole(body.role) ? body.role : undefined;
    const fingerprint = typeof body.fingerprint === "string" ? body.fingerprint : "";
    const validationError = validateUploadInput(name, size);
    if (validationError) {
      res.status(400).json({ error: validationError });
      return;
    }

    const contentType =
      typeof rawMime === "string" && rawMime.trim().length > 0
        ? rawMime.trim().slice(0, 120)
        : "application/octet-stream";

    const partBytes = MULTIPART_CHUNK_BYTES;
    const totalParts = Math.max(1, Math.ceil((size as number) / partBytes));
    const deterministicId = fingerprint
      ? sha256(JSON.stringify([projectId, name, size, fingerprint]))
      : randomUUID();

    const existing = fingerprint
      ? await uploads().findOne({ _id: deterministicId, projectId, expires: { $gt: new Date() } })
      : null;

    if (existing) {
      if (existing.assetId) {
        const assetData = await mediaService.getMediaAssetById(projectId, existing.assetId);
        if (assetData) {
          res.status(200).json({
            data: {
              uploadId: existing._id,
              s3Key: existing.s3Key,
              partBytes: existing.partBytes,
              totalParts: existing.totalParts,
              uploadedParts: Array.from({ length: existing.totalParts }, (_, idx) => idx + 1),
              completed: true,
              asset: assetData.asset
            }
          });
          return;
        }
      }

      if (existing.mode === "multipart" && existing.multipartUploadId) {
        try {
          const s3Parts = await listMultipartParts(existing.s3Key, existing.multipartUploadId);
          await uploads().updateOne(
            { _id: existing._id },
            { $set: { parts: s3Parts, expires: expiresAt() } }
          );
          res.status(200).json({
            data: {
              uploadId: existing._id,
              s3Key: existing.s3Key,
              partBytes: existing.partBytes,
              totalParts: existing.totalParts,
              uploadedParts: s3Parts.map((p) => p.partNumber),
              completed: false
            }
          });
          return;
        } catch {
          // Multipart upload no longer valid in S3; replace cleanly below
          await uploads().deleteOne({ _id: existing._id }).catch(() => {});
        }
      }
    }

    const ext = path.extname(name as string).toLowerCase();
    const storedFileName = `${randomUUID()}${ext}`;
    const s3Key = mediaObjectKey(projectId, storedFileName);
    const multipartUploadId = await createMultipartUpload({ key: s3Key, contentType });

    const doc: ResumableUploadSession = {
      _id: deterministicId,
      projectId,
      mode: "multipart",
      name: name as string,
      size: size as number,
      mime: contentType,
      storedFileName,
      s3Key,
      multipartUploadId,
      partBytes,
      totalParts,
      parts: [],
      ...(role ? { role } : {}),
      createdAt: new Date(),
      expires: expiresAt()
    };

    await uploads().updateOne(
      { _id: deterministicId },
      { $set: doc },
      { upsert: true }
    );

    res.status(201).json({
      data: {
        uploadId: deterministicId,
        s3Key,
        partBytes,
        totalParts,
        uploadedParts: [],
        completed: false
      }
    });
  } catch (err) {
    if (err instanceof ObjectStorageConfigurationError) {
      res.status(503).json({ error: err.message });
      return;
    }
    next(err);
  }
});

/**
 * Issues short-lived project-scoped presigned PUT URL for one multipart part (1-based partNumber).
 */
uploadRouter.post<Scope>("/:id/parts/:partNumber/presign", async (req, res, next) => {
  try {
    const { projectId, id, partNumber: rawPart } = req.params;
    if (typeof projectId !== "string" || !ObjectId.isValid(projectId)) {
      res.status(400).json({ error: "Invalid project ID format." });
      return;
    }
    const partNumber = Number(rawPart);
    const upload = await uploads().findOne({ _id: id, projectId, expires: { $gt: new Date() } });
    if (!upload || upload.mode !== "multipart" || !upload.multipartUploadId) {
      res.status(404).json({ error: "Resumable upload session expired or not found." });
      return;
    }
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > upload.totalParts) {
      res.status(400).json({ error: `Part number must be an integer between 1 and ${upload.totalParts}.` });
      return;
    }

    const expiresIn = 900;
    const presignedUrl = await createPresignedUploadPartUrl({
      key: upload.s3Key,
      uploadId: upload.multipartUploadId,
      partNumber,
      expiresInSeconds: expiresIn
    });

    await uploads().updateOne({ _id: id }, { $set: { expires: expiresAt() } });

    res.status(200).json({
      data: {
        partNumber,
        presignedUrl,
        method: "PUT",
        headers: {},
        expiresIn
      }
    });
  } catch (err) {
    if (err instanceof ObjectStorageConfigurationError) {
      res.status(503).json({ error: err.message });
      return;
    }
    next(err);
  }
});

/**
 * Records client part completion notice (verified authoritatively against S3 ListParts on finalize).
 */
uploadRouter.post<Scope>("/:id/parts/:partNumber", async (req, res, next) => {
  try {
    const { projectId, id, partNumber: rawPart } = req.params;
    const partNumber = Number(rawPart);
    const upload = await uploads().findOne({ _id: id, projectId, expires: { $gt: new Date() } });
    if (!upload || upload.mode !== "multipart") {
      res.status(404).json({ error: "Upload session not found." });
      return;
    }
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > upload.totalParts) {
      res.status(400).json({ error: "Invalid part number." });
      return;
    }

    const eTag = typeof req.body?.eTag === "string" ? req.body.eTag : undefined;
    const size = typeof req.body?.size === "number" ? req.body.size : undefined;
    const nextParts = upload.parts.filter((p) => p.partNumber !== partNumber);
    nextParts.push({ partNumber, ...(eTag ? { eTag } : {}), ...(size ? { size } : {}) });
    nextParts.sort((a, b) => a.partNumber - b.partNumber);

    await uploads().updateOne(
      { _id: id, projectId },
      { $set: { parts: nextParts, expires: expiresAt() } }
    );
    res.status(200).json({ data: { partNumber, recordedParts: nextParts.map((p) => p.partNumber) } });
  } catch (err) {
    next(err);
  }
});

/**
 * Single-PUT presign endpoint preserved for simple clients & automated API checks.
 */
uploadRouter.post<Scope>("/presign", async (req, res, next) => {
  try {
    const { projectId } = req.params;
    if (typeof projectId !== "string" || !ObjectId.isValid(projectId)) {
      res.status(400).json({ error: "Invalid project ID format." });
      return;
    }

    const project = await projectService.getProjectById(projectId);
    if (!project) {
      res.status(404).json({ error: "Project not found." });
      return;
    }

    const body = req.body ?? {};
    const name = body.name ?? body.fileName;
    const size = body.size;
    const rawMime = body.mimeType ?? body.mime;
    const role: MediaAssetRole | undefined = isMediaAssetRole(body.role) ? body.role : undefined;
    const validationError = validateUploadInput(name, size);
    if (validationError) {
      res.status(400).json({ error: validationError });
      return;
    }

    const contentType =
      typeof rawMime === "string" && rawMime.trim().length > 0
        ? rawMime.trim().slice(0, 120)
        : "application/octet-stream";

    const uploadId = randomUUID();
    const ext = path.extname(name as string).toLowerCase();
    const storedFileName = `${randomUUID()}${ext}`;
    const s3Key = mediaObjectKey(projectId, storedFileName);
    const expiresIn = 900;

    const presignedUrl = await createPresignedPutUrl({
      key: s3Key,
      contentType,
      expiresInSeconds: expiresIn
    });

    await uploads().insertOne({
      _id: uploadId,
      projectId,
      mode: "single",
      name: name as string,
      size: size as number,
      mime: contentType,
      storedFileName,
      s3Key,
      partBytes: size as number,
      totalParts: 1,
      parts: [],
      ...(role ? { role } : {}),
      createdAt: new Date(),
      expires: expiresAt()
    });

    res.status(200).json({
      data: {
        uploadId,
        s3Key,
        storedFileName,
        presignedUrl,
        method: "PUT",
        headers: {
          "Content-Type": contentType
        },
        expiresIn
      }
    });
  } catch (err) {
    if (err instanceof ObjectStorageConfigurationError) {
      res.status(503).json({ error: err.message });
      return;
    }
    next(err);
  }
});

/**
 * Explicitly cancels and cleans up an in-progress resumable upload session + S3 multipart parts.
 */
uploadRouter.delete<Scope>("/:id", async (req, res, next) => {
  try {
    const { projectId, id } = req.params;
    if (typeof projectId !== "string" || !ObjectId.isValid(projectId)) {
      res.status(400).json({ error: "Invalid project ID format." });
      return;
    }

    const upload = await uploads().findOne({ _id: id, projectId });
    if (!upload) {
      res.sendStatus(204);
      return;
    }

    if (upload.mode === "multipart" && upload.multipartUploadId && !upload.assetId) {
      await abortMultipartUpload(upload.s3Key, upload.multipartUploadId).catch(() => {});
    }
    await uploads().deleteOne({ _id: id, projectId });
    res.sendStatus(204);
  } catch (err) {
    if (err instanceof ObjectStorageConfigurationError) {
      res.status(503).json({ error: err.message });
      return;
    }
    next(err);
  }
});

/**
 * Idempotently verifies S3 part/object completion, probes media metadata, and registers asset.
 */
uploadRouter.post<Scope>("/:id/complete", async (req, res, next) => {
  let scratchOriginal: string | undefined;
  let scratchPrepared: string | undefined;
  let acquiredLock = false;
  const { projectId, id } = req.params;
  try {
    if (typeof projectId !== "string" || !ObjectId.isValid(projectId)) {
      res.status(400).json({ error: "Invalid project ID format." });
      return;
    }

    const upload = await uploads().findOne({
      _id: id,
      projectId,
      expires: { $gt: new Date() }
    });
    if (!upload) {
      res.status(404).json({ error: "Upload session expired or not found. Reselect the recording." });
      return;
    }

    if (upload.assetId) {
      const existing = await mediaService.getMediaAssetById(projectId, upload.assetId);
      if (existing) {
        res.status(200).json({ data: existing.asset });
        return;
      }
    }

    const lock = await uploads().findOneAndUpdate(
      { _id: id, projectId, completing: { $ne: true } },
      { $set: { completing: true } },
      { returnDocument: "after" }
    );
    if (!lock) {
      const current = await uploads().findOne({ _id: id, projectId });
      if (current?.assetId) {
        const existing = await mediaService.getMediaAssetById(projectId, current.assetId);
        if (existing) {
          res.status(200).json({ data: existing.asset });
          return;
        }
      }
      res.status(409).json({ error: "Upload finalization already in progress." });
      return;
    }
    acquiredLock = true;

    if (upload.mode === "multipart" && upload.multipartUploadId) {
      const s3Parts = await listMultipartParts(upload.s3Key, upload.multipartUploadId);
      const uploadedNumbers = new Set(s3Parts.map((p) => p.partNumber));
      const missing: number[] = [];
      for (let pn = 1; pn <= upload.totalParts; pn++) {
        if (!uploadedNumbers.has(pn)) missing.push(pn);
      }
      if (missing.length > 0) {
        res.status(409).json({
          error: `Missing ${missing.length} upload part(s) (${missing.slice(0, 5).join(", ")}). Resume upload before finalizing.`,
          uploadedParts: s3Parts.map((p) => p.partNumber)
        });
        return;
      }

      const uploadedBytes = s3Parts.reduce((sum, p) => sum + p.size, 0);
      if (uploadedBytes > 0 && uploadedBytes !== upload.size) {
        res.status(409).json({
          error: `Uploaded byte size (${uploadedBytes}) does not match declared file size (${upload.size}).`
        });
        return;
      }

      await completeMultipartUpload({
        key: upload.s3Key,
        uploadId: upload.multipartUploadId,
        parts: s3Parts
      });
    }

    const head = await headObject(upload.s3Key);
    if (!head || head.contentLength <= 0) {
      res.status(409).json({ error: "Uploaded file was not found in S3 object storage." });
      return;
    }

    scratchOriginal = resolveStoredFilePath(projectId, upload.storedFileName);
    await downloadObjectToFile(upload.s3Key, scratchOriginal);

    let finalPath = scratchOriginal;
    let finalStoredFileName = upload.storedFileName;
    let finalS3Key = upload.s3Key;
    let finalMimeType = upload.mime;
    let info;

    try {
      finalPath = await prepareTimelineMedia(scratchOriginal);
      scratchPrepared = finalPath;
      finalStoredFileName = path.basename(finalPath);
      const isAudioOnly = /\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(upload.name);
      info = await inspectVideo(finalPath, isAudioOnly);
    } catch {
      res.status(400).json({ error: "Could not read or validate this uploaded media file." });
      return;
    }

    if (finalPath !== scratchOriginal) {
      finalS3Key = mediaObjectKey(projectId, finalStoredFileName);
      finalMimeType = "video/mp4";
      await putObjectFromFile(finalS3Key, finalPath, finalMimeType);
      await deleteObject(upload.s3Key).catch(() => {});
      await fs.rm(scratchOriginal, { force: true }).catch(() => {});
    }

    // Re-check idempotently in case asset was registered cleanly
    const postCheck = await uploads().findOne({ _id: id, projectId });
    if (postCheck?.assetId) {
      const existing = await mediaService.getMediaAssetById(projectId, postCheck.assetId);
      if (existing) {
        scratchPrepared = undefined;
        scratchOriginal = undefined;
        res.status(200).json({ data: existing.asset });
        return;
      }
    }

    const effectiveRole: MediaAssetRole =
      upload.role ??
      (/\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(upload.name) ? "soundtrack" : "main");
    const asset = await mediaService.createMediaAsset({
      projectId,
      originalName: upload.name,
      storedFileName: finalStoredFileName,
      s3Key: finalS3Key,
      fileSize: info.fileSize || head.contentLength || upload.size,
      mimeType: finalMimeType,
      duration: info.duration,
      width: info.width,
      height: info.height,
      frameRate: info.frameRate,
      videoCodec: info.videoCodec,
      audioCodec: info.audioCodec,
      format: info.format,
      role: effectiveRole,
      excludeFromExport: effectiveRole === "reference"
    });

    await uploads().updateOne(
      { _id: id, projectId },
      { $set: { assetId: asset.id, completing: false, expires: new Date(Date.now() + 3600_000) } }
    );
    acquiredLock = false;
    scratchPrepared = undefined;
    scratchOriginal = undefined;

    res.status(201).json({ data: asset });
  } catch (err) {
    if (err instanceof ObjectStorageConfigurationError) {
      res.status(503).json({ error: err.message });
      return;
    }
    next(err);
  } finally {
    if (acquiredLock) {
      await uploads().updateOne({ _id: id, projectId }, { $set: { completing: false } }).catch(() => {});
    }
    if (scratchPrepared) {
      await fs.rm(scratchPrepared, { force: true }).catch(() => {});
    }
    if (scratchOriginal && scratchOriginal !== scratchPrepared) {
      await fs.rm(scratchOriginal, { force: true }).catch(() => {});
    }
  }
});
