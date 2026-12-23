import type { ApiResponse, RenderJob, Timeline } from "@agentcut/shared";

export interface ProjectShort {
  id: string;
  projectId: string;
  index: number;
  title: string;
  reason: string;
  masterStart: number;
  masterEnd: number;
  masterRevision: number;
  timeline: Timeline;
  lastRenderJobId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectShortsResponse {
  shorts: ProjectShort[];
  requested: number;
  masterRevision?: number;
  limitationReason?: string;
}

export async function fetchProjectShortsApi(projectId: string): Promise<ProjectShortsResponse> {
  const res = await fetch(`/api/projects/${projectId}/shorts`);
  const json: ApiResponse<ProjectShortsResponse> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || `Failed to load Shorts (HTTP ${res.status}).`);
  }
  return json.data;
}

export async function generateShortsFromMasterApi(
  projectId: string,
  count = 3
): Promise<ProjectShortsResponse> {
  const res = await fetch(`/api/projects/${projectId}/shorts/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ count })
  });
  const json: ApiResponse<ProjectShortsResponse> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || `Failed to generate Shorts from master (HTTP ${res.status}).`);
  }
  return json.data;
}

export async function saveProjectShortApi(
  projectId: string,
  shortId: string,
  timeline: Timeline,
  title?: string
): Promise<ProjectShort> {
  const res = await fetch(`/api/projects/${projectId}/shorts/${shortId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ timeline, ...(title ? { title } : {}) })
  });
  const json: ApiResponse<ProjectShort> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || `Failed to save Short (HTTP ${res.status}).`);
  }
  return json.data;
}

export async function exportProjectShortApi(
  projectId: string,
  shortId: string
): Promise<{ short: ProjectShort; job: RenderJob }> {
  const res = await fetch(`/api/projects/${projectId}/shorts/${shortId}/export`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({})
  });
  const json: ApiResponse<{ short: ProjectShort; job: RenderJob }> = await res.json();
  if (!res.ok || !json.data) {
    throw new Error(json.error || `Failed to export Short (HTTP ${res.status}).`);
  }
  return json.data;
}
