import { ObjectId } from "mongodb";
import type { MediaAsset, MediaAssetRole } from "@agentcut/shared";

export interface MediaAssetDocument {
  _id: ObjectId;
  projectId: string;
  originalName: string;
  storedFileName: string;
  s3Key?: string;
  fileSize: number;
  mimeType: string;
  duration: number;
  width: number;
  height: number;
  frameRate: string;
  videoCodec: string;
  audioCodec: string | null;
  format: string;
  role?: MediaAssetRole;
  stockSource?: {provider:string;license?:string;id:number;author:string;page:string};
  excludeFromExport?: boolean;
  createdAt: Date;
}

export function toMediaAssetDTO(doc: MediaAssetDocument): MediaAsset {
  const role = doc.role;
  const excludeFromExport = role === "reference" || doc.excludeFromExport === true;
  return {
    id: doc._id.toHexString(),
    projectId: doc.projectId,
    originalName: doc.originalName,
    fileSize: doc.fileSize,
    mimeType: doc.mimeType,
    duration: doc.duration,
    width: doc.width,
    height: doc.height,
    frameRate: doc.frameRate,
    videoCodec: doc.videoCodec,
    audioCodec: doc.audioCodec,
    format: doc.format,
    ...(doc.stockSource ? {rights:{license:doc.stockSource.license,sourceUrl:doc.stockSource.page}} : {}),
    ...(role ? { role } : {}),
    ...(excludeFromExport ? { excludeFromExport: true } : {}),
    createdAt: doc.createdAt.toISOString()
  };
}

