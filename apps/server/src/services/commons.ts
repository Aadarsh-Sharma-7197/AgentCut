import {randomUUID} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {rm} from "node:fs/promises";
import {getFFmpegPath} from "../utils/ffmpeg.js";

export const agentHeader={"User-Agent":"AgentCut/1.0 (local video editor; Wikimedia Commons search)"};
export function commonsVideo(url:string){
 try{
  const u=new URL(url);
  return u.origin==="https://upload.wikimedia.org"&&!u.username&&!u.password&&/^\/wikipedia\/commons\/[a-f0-9]\/[a-f0-9]{2}\/[^/]+\.(webm|ogv)$/i.test(u.pathname);
 }catch{return false}
}
type Info={url:string;descriptionurl:string;width:number;height:number;size:number;extmetadata?:{LicenseShortName?:{value:string}}};
type Page={title:string;index:number;imageinfo:Info[]};
export function commonsResults(pages:Page[],phrase:string,aspect:string){
 const terms=phrase.toLowerCase().split(/\s+/).filter(w=>w.length>2);
 const ratio=aspect==="9:16"?9/16:aspect==="1:1"?1:16/9;
 return pages.flatMap(p=>{
  const info=p.imageinfo?.[0],license=info?.extmetadata?.LicenseShortName?.value;
  const title=p.title.replace(/^File:/,"").replace(/\.(webm|ogv)$/i,"");
  const matches=terms.filter(w=>title.toLowerCase().includes(w)).length;
  if(!matches||!info||!commonsVideo(info.url)||!["Public domain","CC0"].includes(license??"")||
   !info.descriptionurl?.startsWith("https://commons.wikimedia.org/wiki/")||info.size>128*1024*1024||
   !(info.width>=320&&info.height>=320&&info.width<=4096&&info.height<=4096))return [];
  return [{token:randomUUID(),id:p.index,author:title,page:info.descriptionurl,preview:info.url,
   width:info.width,height:info.height,license:license!,aspect,score:matches*2-Math.abs(Math.log(info.width/info.height/ratio))-p.index/100}];
 }).sort((a,b)=>b.score-a.score).slice(0,3);
}
const cache=new Map<string,{project:string;expires:number;shots:ReturnType<typeof commonsResults>}>();
export function resolveCommons(project:string,token:string){
 for(const v of cache.values())if(v.project===project&&v.expires>Date.now()){
  const shot=v.shots.find(s=>s.token===token);if(shot)return shot;
 }
}
export async function searchCommons(project:string,query:string,aspect:string,signal?:AbortSignal){
 const key=JSON.stringify([project,query,aspect]);
 const cached=cache.get(key);
 if(cached&&cached.expires>Date.now())return cached.shots;
 const phrase=query.replace(/[^\p{L}\p{N} ]/gu," ").trim();
 if(!phrase)return [];
 const params=new URLSearchParams({action:"query",generator:"search",gsrnamespace:"6",gsrlimit:"40",gsrsearch:phrase+" filetype:video",prop:"imageinfo",iiprop:"url|size|extmetadata",iiextmetadatafilter:"LicenseShortName",format:"json"});
 for(let n=0;n<4;n++){
  signal?.throwIfAborted();
  const r=await fetch("https://commons.wikimedia.org/w/api.php?"+params,{headers:agentHeader,redirect:"error",signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000)});
  if(!r.ok)throw Error("Commons unavailable");
  const data=await r.json() as {error?:{code:string};query?:{pages:Record<string,Page>}};
  if(n<3&&data.error?.code==="cirrussearch-too-busy-error"){await new Promise(resolve=>setTimeout(resolve,800*(n+1)));continue}
  if(data.error)throw Error("Commons unavailable");
  const shots=commonsResults(Object.values(data.query?.pages??{}),phrase,aspect);
  if(cache.size>=64)cache.delete(cache.keys().next().value!);
  cache.set(key,{project,shots,expires:Date.now()+900000});
  return shots;
 }
 return [];
}
export async function convertCommons(file:string,aspect:string){
 const size=aspect==="9:16"?"1080:1920":aspect==="1:1"?"1080:1080":"1920:1080";
 const out=file+".mp4";
 try{
  await promisify(execFile)(getFFmpegPath(),["-nostdin","-v","error","-protocol_whitelist","file","-f",file.endsWith(".ogv")?"ogg":"matroska","-i",file,"-an","-t","8","-vf","scale="+size+":force_original_aspect_ratio=increase,crop="+size+",setsar=1,fps=30","-c:v","libx264","-pix_fmt","yuv420p",out],{timeout:60000,windowsHide:true});
  await rm(file);return out;
 }catch(e){await rm(out,{force:true});throw e}
}
