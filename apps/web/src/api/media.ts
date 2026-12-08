import type { MediaAsset, ApiResponse } from "@agentcut/shared";

export async function fetchMediaAssets(projectId: string): Promise<MediaAsset[]> {
  const res = await fetch(`/api/projects/${projectId}/media`);
  const json: ApiResponse<MediaAsset[]> = await res.json();

  if (!res.ok) {
    throw new Error(json.error || `Failed to fetch media assets (HTTP ${res.status})`);
  }

  return json.data || [];
}

const chunkBytes = 4 * 1024 * 1024;

async function uploadRecording(projectId:string,file:File,report:(message:string)=>void):Promise<MediaAsset>{
  const root = `/api/projects/${projectId}/media/uploads`;
  const hashes:string[]=[];
  const count=Math.ceil(file.size/chunkBytes);
  for(let i=0;i<count;i++){
    report(`Checking recording · ${Math.round(100*i/count)}%`);
    const buffer=await file.slice(i*chunkBytes,(i+1)*chunkBytes).arrayBuffer();
    const digest=await crypto.subtle.digest("SHA-256",buffer);
    hashes.push(Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join(""));
  }
  const session=await fetch(root,{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({name:file.name,size:file.size,mime:file.type,hashes})});
  const state=await session.json();
  if(!session.ok)throw Error(state.error || "Could not start upload.");
  if(state.asset)return state.asset;
  const received=new Set<number>(state.received);
  for(let i=0;i<count;i++){
    if(received.has(i))continue;
    report(`Uploading · ${Math.floor(100*received.size/count)}%`);
    const response=await fetch(`${root}/${state.id}/${i}`,{method:"PUT",headers:{"Content-Type":"application/octet-stream"},body:file.slice(i*chunkBytes,(i+1)*chunkBytes)});
    if(!response.ok)throw Error("Upload interrupted. Reselect this file to resume.");
    received.add(i);
  }
  report("Checking video…");
  const response=await fetch(`${root}/${state.id}/finish`,{method:"POST"});
  const result=await response.json();
  if(!response.ok)throw Error(result.error || "Reselect this recording to finish the upload.");
  return result.data;
}

export async function uploadMediaAsset(projectId:string,file:File,report:(message:string)=>void=()=>{}):Promise<MediaAsset>{
  if(file.size>chunkBytes){
    try{return await uploadRecording(projectId,file,report);}
    catch(error){if(error instanceof TypeError)throw Error("Upload interrupted. Reselect this file to resume.");throw error;}
  }
  const formData = new FormData();
  formData.append("file", file);

  const res = await fetch(`/api/projects/${projectId}/media`, {
    method: "POST",
    body: formData
  });

  const json: ApiResponse<MediaAsset> = await res.json();

  if (!res.ok) {
    throw new Error(json.error || `Failed to upload video (HTTP ${res.status})`);
  }

  if (!json.data) {
    throw new Error("Upload succeeded but no media asset was returned.");
  }

  return json.data;
}

export function getMediaStreamUrl(projectId: string, assetId: string): string {
  return `/api/projects/${projectId}/media/${assetId}/stream`;
}

