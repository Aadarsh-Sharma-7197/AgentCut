import React, { useState, useEffect, useRef, useCallback } from "react";
import type { Project, MediaAsset } from "@agentcut/shared";
import {
  cancelRemoteUpload,
  fetchMediaAssets,
  getSavedResumableUpload,
  saveResumableUpload,
  uploadMediaAsset,
  type PersistedUploadManifest
} from "../api/media";
import { TimelineEditor } from "./timeline/TimelineEditor";

interface ProjectWorkspaceProps {
  project: Project;
  onBack: () => void;
}

export const ProjectWorkspace: React.FC<ProjectWorkspaceProps> = ({
  project,
  onBack
}) => {
  const [mediaList, setMediaList] = useState<MediaAsset[]>([]);
  const [isLoadingMedia, setIsLoadingMedia] = useState<boolean>(true);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [uploadProgress,setUploadProgress] = useState("");
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [selectedAsset, setSelectedAsset] = useState<MediaAsset | null>(null);
  const [resumableHint, setResumableHint] = useState<PersistedUploadManifest | null>(() =>
    getSavedResumableUpload(project.id)
  );
  const lastFileRef = useRef<File | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const activeUploadCancelRef = useRef<(() => Promise<void>) | null>(null);

  const onGeneratedAsset=useCallback((asset:MediaAsset)=>setMediaList(list=>list.some(a=>a.id===asset.id)?list:[asset,...list]),[]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setResumableHint(getSavedResumableUpload(project.id));
  }, [project.id]);

  const loadMedia = useCallback(async () => {
    setIsLoadingMedia(true);
    setMediaError(null);
    try {
      const assets = await fetchMediaAssets(project.id);
      setMediaList(assets);
      setSelectedAsset(current => assets.find(asset => asset.id === current?.id) ?? assets[0] ?? null);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to load media assets.";
      setMediaError(msg);
    } finally {
      setIsLoadingMedia(false);
    }
  }, [project.id]);

  useEffect(() => {
    loadMedia();
  }, [loadMedia]);

  const startUploadFile = async (file: File) => {
    lastFileRef.current = file;
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    activeUploadCancelRef.current = null;

    setIsUploading(true);
    setUploadProgress("Checking resumable upload…");
    setUploadError(null);

    try {
      const uploaded = await uploadMediaAsset(project.id, file, {
        onProgress: setUploadProgress,
        signal: controller.signal,
        onSessionStarted: ({ cancelRemote }) => {
          activeUploadCancelRef.current = cancelRemote;
        }
      });
      setMediaList((prev) => [uploaded, ...prev.filter((asset) => asset.id !== uploaded.id)]);
      setSelectedAsset(uploaded);
      lastFileRef.current = null;
      setResumableHint(null);
    } catch (err: unknown) {
      if ((err as Error)?.name === "AbortError") {
        setUploadError("Upload canceled.");
        setResumableHint(getSavedResumableUpload(project.id));
      } else {
        const msg = err instanceof Error ? err.message : "Failed to upload video.";
        setUploadError(msg);
        setResumableHint(getSavedResumableUpload(project.id));
      }
    } finally {
      uploadAbortRef.current = null;
      setIsUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await startUploadFile(file);
  };

  const handleCancelUpload = async () => {
    uploadAbortRef.current?.abort();
    const cancelRemote = activeUploadCancelRef.current;
    activeUploadCancelRef.current = null;
    if (cancelRemote) {
      await cancelRemote();
    } else if (resumableHint) {
      await cancelRemoteUpload(project.id, resumableHint.uploadId);
    } else {
      saveResumableUpload(null, project.id);
    }
    lastFileRef.current = null;
    setResumableHint(null);
    setIsUploading(false);
  };

  return (
    <div className="workspace-container edit-room">
      <header className="project-strip"><button className="project-back" onClick={onBack}>Projects</button><span aria-hidden="true">/</span><h1>{project.name}</h1></header>
      <input ref={fileInputRef} type="file" accept=".mp4,.mov,.mkv,.webm,.avi,.m4v,.mp3,.wav,.m4a,.aac,.ogg,.flac,.png,.jpg,.jpeg,.gif" hidden onChange={handleFileSelect} />
      {isUploading && (
        <div className="upload-progress" role="status">
          <span>{uploadProgress}</span>
          <button className="btn btn-secondary" type="button" onClick={() => void handleCancelUpload()}>Cancel upload</button>
        </div>
      )}
      {!isUploading && resumableHint && (
        <div className="error-banner" role="status">
          <span>
            Resumable upload paused for {resumableHint.name} ({resumableHint.uploadedParts.length}/{resumableHint.totalParts} parts uploaded).
            {lastFileRef.current && lastFileRef.current.name === resumableHint.name
              ? " Click Resume to continue."
              : " Reselect the file to resume."}
          </span>
          {lastFileRef.current && lastFileRef.current.name === resumableHint.name ? (
            <button className="btn btn-primary" type="button" onClick={() => void startUploadFile(lastFileRef.current!)}>Resume</button>
          ) : (
            <button className="btn btn-primary" type="button" onClick={() => fileInputRef.current?.click()}>Reselect to resume</button>
          )}
          <button className="btn btn-secondary" type="button" onClick={() => void handleCancelUpload()}>Discard</button>
        </div>
      )}
      {uploadError && (
        <div className="error-banner" role="alert">
          <span>{uploadError}</span>
          {lastFileRef.current && (
            <button className="btn btn-primary" type="button" onClick={() => void startUploadFile(lastFileRef.current!)}>Retry</button>
          )}
          <button className="btn btn-secondary" type="button" onClick={() => setUploadError(null)}>Dismiss</button>
        </div>
      )}
      {mediaError && <div className="error-banner" role="alert">{mediaError}<button className="btn btn-secondary" onClick={loadMedia}>Retry</button></div>}
      <TimelineEditor projectId={project.id} mediaAssets={mediaList} selectedAssetId={selectedAsset?.id}
        onSelectAsset={setSelectedAsset} onGeneratedAsset={onGeneratedAsset} onImport={() => fileInputRef.current?.click()} isUploading={isUploading} isLoadingMedia={isLoadingMedia} />
    </div>
  );
};
