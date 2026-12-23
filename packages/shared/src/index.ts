export const AGENTCUT_VERSION = "0.0.1";

export interface HealthStatus {
  status: "ok" | "error";
  timestamp: string;
}

export interface Project {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectDTO {
  name: string;
}

export type MediaAssetRole = "main" | "cutaway" | "soundtrack" | "reference";

export const MEDIA_ASSET_ROLES: readonly MediaAssetRole[] = [
  "main",
  "cutaway",
  "soundtrack",
  "reference"
] as const;

export function isMediaAssetRole(value: unknown): value is MediaAssetRole {
  return typeof value === "string" && (MEDIA_ASSET_ROLES as readonly string[]).includes(value);
}

export interface AssetRights {
  rightsHolder?: string;
  license?: string;
  attributionRequired?: boolean;
  sourceUrl?: string;
}

export interface MediaAsset {
  id: string;
  projectId: string;
  originalName: string;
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
  excludeFromExport?: boolean;
  rights?: AssetRights;
  notes?: string;
  createdAt: string;
}

export interface ApiResponse<T> {
  data?: T;
  error?: string;
  message?: string;
}

export * from "./timeline/index.js";
export * from "./render/index.js";
export * from "./analysis/index.js";
export * from "./agent/index.js";
