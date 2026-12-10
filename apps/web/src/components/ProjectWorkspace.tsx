import React, { useState, useEffect, useRef, useCallback } from "react";
import type { Project, MediaAsset } from "@agentcut/shared";
import { fetchMediaAssets, uploadMediaAsset } from "../api/media";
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

  const onGeneratedAsset=useCallback((asset:MediaAsset)=>setMediaList(list=>list.some(a=>a.id===asset.id)?list:[asset,...list]),[]);
  const fileInputRef = useRef<HTMLInputElement>(null);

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

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploading(true);
    setUploadProgress("Uploading…");
    setUploadError(null);

    try {
      const uploaded = await uploadMediaAsset(project.id, file,setUploadProgress);
      setMediaList((prev) => [uploaded, ...prev.filter(asset=>asset.id!==uploaded.id)]);
      setSelectedAsset(uploaded);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to upload video.";
      setUploadError(msg);
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  return (
    <div className="workspace-container edit-room">
      <header className="project-strip"><button className="project-back" onClick={onBack}>Projects</button><span aria-hidden="true">/</span><h1>{project.name}</h1></header>
      <input ref={fileInputRef} type="file" accept=".mp4,.mov,.mkv,.webm,.avi,.m4v,.mp3,.wav,.m4a,.aac,.ogg,.flac,.png,.jpg,.jpeg,.gif" hidden onChange={handleFileSelect} />
      {isUploading && <p className="upload-progress" role="status">{uploadProgress}</p>}
      {uploadError && <div className="error-banner" role="alert">{uploadError}<button className="btn btn-secondary" onClick={() => setUploadError(null)}>Dismiss</button></div>}
      {mediaError && <div className="error-banner" role="alert">{mediaError}<button className="btn btn-secondary" onClick={loadMedia}>Retry</button></div>}
      <TimelineEditor projectId={project.id} mediaAssets={mediaList} selectedAssetId={selectedAsset?.id}
        onSelectAsset={setSelectedAsset} onGeneratedAsset={onGeneratedAsset} onImport={() => fileInputRef.current?.click()} isUploading={isUploading} isLoadingMedia={isLoadingMedia} />
    </div>
  );
};
