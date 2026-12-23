import type { MediaAsset, MediaAssetRole, ApiResponse } from "@agentcut/shared";

export async function fetchMediaAssets(projectId: string): Promise<MediaAsset[]> {
  const res = await fetch(`/api/projects/${projectId}/media`);
  const json: ApiResponse<MediaAsset[]> = await res.json();

  if (!res.ok) {
    throw new Error(json.error || `Failed to fetch media assets (HTTP ${res.status})`);
  }

  return json.data || [];
}

interface MultipartInitResponseData {
  uploadId: string;
  s3Key: string;
  partBytes: number;
  totalParts: number;
  uploadedParts: number[];
  completed: boolean;
  asset?: MediaAsset;
}

interface PresignedPartData {
  partNumber: number;
  presignedUrl: string;
  method: "PUT";
  headers: Record<string, string>;
  expiresIn: number;
}

export interface PersistedUploadManifest {
  uploadId: string;
  projectId: string;
  name: string;
  size: number;
  lastModified: number;
  role?: MediaAssetRole;
  uploadedParts: number[];
  totalParts: number;
  updatedAt: string;
}

export interface UploadMediaOptions {
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
  role?: MediaAssetRole;
  onSessionStarted?: (session: { uploadId: string; cancelRemote: () => Promise<void> }) => void;
}

export async function updateMediaAssetRoleApi(
  projectId: string,
  assetId: string,
  role: MediaAssetRole
): Promise<MediaAsset> {
  const res = await fetch(`/api/projects/${projectId}/media/${assetId}/role`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role })
  });
  const json: ApiResponse<MediaAsset> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || `Failed to update media role (HTTP ${res.status}).`);
  }
  return json.data;
}

const STORAGE_KEY_PREFIX = "agentcut:resumable-upload:";

function manifestKey(projectId: string): string {
  return `${STORAGE_KEY_PREFIX}${projectId}`;
}

export function getSavedResumableUpload(projectId: string): PersistedUploadManifest | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(manifestKey(projectId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedUploadManifest;
    return parsed && parsed.projectId === projectId && parsed.uploadId ? parsed : null;
  } catch {
    return null;
  }
}

export function saveResumableUpload(manifest: PersistedUploadManifest | null, projectId: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (!manifest) {
      localStorage.removeItem(manifestKey(projectId));
    } else {
      localStorage.setItem(manifestKey(projectId), JSON.stringify(manifest));
    }
  } catch {}
}

export async function cancelRemoteUpload(projectId: string, uploadId: string): Promise<void> {
  saveResumableUpload(null, projectId);
  await fetch(`/api/projects/${projectId}/media/uploads/${encodeURIComponent(uploadId)}`, {
    method: "DELETE"
  }).catch(() => {});
}

async function putChunkToPresignedUrl(
  presignedUrl: string,
  chunk: Blob,
  headers: Record<string, string>,
  onBytes: (loaded: number) => void,
  signal?: AbortSignal
): Promise<string | undefined> {
  if (signal?.aborted) {
    throw new DOMException("Upload canceled", "AbortError");
  }

  if (typeof XMLHttpRequest === "undefined") {
    const putRes = await fetch(presignedUrl, {
      method: "PUT",
      headers,
      body: chunk,
      signal
    });
    if (!putRes.ok) {
      throw new Error(`S3 part upload failed (HTTP ${putRes.status}).`);
    }
    onBytes(chunk.size);
    return putRes.headers.get("etag") ?? undefined;
  }

  return await new Promise<string | undefined>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", presignedUrl);
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() !== "content-length") {
        xhr.setRequestHeader(k, v);
      }
    }

    const onAbort = () => {
      try {
        xhr.abort();
      } catch {}
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        onBytes(event.loaded);
      }
    };

    xhr.onload = () => {
      signal?.removeEventListener("abort", onAbort);
      if (xhr.status >= 200 && xhr.status < 300) {
        onBytes(chunk.size);
        resolve(xhr.getResponseHeader("ETag") ?? undefined);
      } else {
        reject(new Error(`Direct S3 upload part failed (HTTP ${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      signal?.removeEventListener("abort", onAbort);
      reject(new Error("Upload interrupted. Keep this file and click Retry or reselect to resume."));
    };

    xhr.onabort = () => {
      signal?.removeEventListener("abort", onAbort);
      reject(new DOMException("Upload canceled.", "AbortError"));
    };

    xhr.send(chunk);
  });
}

export async function uploadMediaAsset(
  projectId: string,
  file: File,
  progressOrOptions: ((message: string) => void) | UploadMediaOptions = () => {}
): Promise<MediaAsset> {
  const opts: UploadMediaOptions =
    typeof progressOrOptions === "function"
      ? { onProgress: progressOrOptions }
      : progressOrOptions;
  const report = opts.onProgress ?? (() => {});
  const signal = opts.signal;

  const root = `/api/projects/${projectId}/media/uploads`;
  const contentType = file.type || "application/octet-stream";
  const fingerprint = `${file.name}:${file.size}:${file.lastModified || 0}`;

  report("Checking resumable upload session…");
  const initRes = await fetch(root, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({
      name: file.name,
      size: file.size,
      mimeType: contentType,
      ...(opts.role ? { role: opts.role } : {}),
      fingerprint
    })
  });

  const initJson: ApiResponse<MultipartInitResponseData> = await initRes.json();
  if (!initRes.ok || !initJson.data) {
    throw new Error(initJson.error || `Failed to prepare S3 upload (HTTP ${initRes.status}).`);
  }

  const session = initJson.data;
  if (session.completed && session.asset) {
    saveResumableUpload(null, projectId);
    report("Upload verified · 100%");
    return session.asset;
  }

  opts.onSessionStarted?.({
    uploadId: session.uploadId,
    cancelRemote: () => cancelRemoteUpload(projectId, session.uploadId)
  });

  const completedParts = new Set<number>(session.uploadedParts || []);
  const persist = () => {
    saveResumableUpload(
      {
        uploadId: session.uploadId,
        projectId,
        name: file.name,
        size: file.size,
        lastModified: file.lastModified || 0,
        ...(opts.role ? { role: opts.role } : {}),
        uploadedParts: Array.from(completedParts).sort((a, b) => a - b),
        totalParts: session.totalParts,
        updatedAt: new Date().toISOString()
      },
      projectId
    );
  };
  persist();

  let confirmedBytes = 0;
  for (const pn of completedParts) {
    const start = (pn - 1) * session.partBytes;
    const end = Math.min(file.size, start + session.partBytes);
    confirmedBytes += end - start;
  }

  for (let partNumber = 1; partNumber <= session.totalParts; partNumber++) {
    if (signal?.aborted) {
      throw new DOMException("Upload canceled.", "AbortError");
    }
    if (completedParts.has(partNumber)) continue;

    const start = (partNumber - 1) * session.partBytes;
    const end = Math.min(file.size, start + session.partBytes);
    const chunk = file.slice(start, end);

    let lastPartErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const partPresignRes = await fetch(`${root}/${session.uploadId}/parts/${partNumber}/presign`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal,
          body: JSON.stringify({})
        });
        const partPresignJson: ApiResponse<PresignedPartData> = await partPresignRes.json();
        if (!partPresignRes.ok || !partPresignJson.data) {
          throw new Error(partPresignJson.error || `Failed to get upload URL for part ${partNumber}.`);
        }

        const eTag = await putChunkToPresignedUrl(
          partPresignJson.data.presignedUrl,
          chunk,
          partPresignJson.data.headers || {},
          (inFlightBytes) => {
            const pct = Math.min(
              100,
              Math.round(((confirmedBytes + inFlightBytes) / file.size) * 100)
            );
            report(
              session.totalParts > 1
                ? `Uploading part ${partNumber}/${session.totalParts} · ${pct}%`
                : `Uploading to S3 · ${pct}%`
            );
          },
          signal
        );

        await fetch(`${root}/${session.uploadId}/parts/${partNumber}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal,
          body: JSON.stringify({ eTag, size: chunk.size })
        }).catch(() => {});

        completedParts.add(partNumber);
        confirmedBytes += chunk.size;
        persist();
        lastPartErr = undefined;
        break;
      } catch (err) {
        if ((err as Error)?.name === "AbortError") throw err;
        lastPartErr = err;
      }
    }

    if (lastPartErr) {
      throw lastPartErr;
    }
  }

  report("Finalizing S3 upload & inspecting metadata…");
  const completeRes = await fetch(`${root}/${session.uploadId}/complete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({})
  });

  const completeJson: ApiResponse<MediaAsset> = await completeRes.json();
  if (!completeRes.ok || !completeJson.data) {
    throw new Error(completeJson.error || `Failed to finalize S3 upload (HTTP ${completeRes.status}).`);
  }

  saveResumableUpload(null, projectId);
  return completeJson.data;
}

export function getMediaStreamUrl(projectId: string, assetId: string): string {
  return `/api/projects/${projectId}/media/${assetId}/stream`;
}
