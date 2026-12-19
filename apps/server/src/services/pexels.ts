import { randomUUID } from "node:crypto";

interface File {width:number; height:number; link:string; file_type:string}
interface Hit {id:number;duration:number;url:string;user:{name:string};video_files:File[]}
export function safeVideo(link:string){
  try {
    const u=new URL(link);
    return u.protocol==="https:" && !u.port && !u.username && !u.password &&
      ["videos.pexels.com","player.vimeo.com"].includes(u.hostname) && u.pathname.endsWith(".mp4");
  } catch {return false;}
}
export function chooseShots(hits:Hit[],aspect:string){
  const target=aspect==="9:16"?9/16:aspect==="1:1"?1:16/9;
  const seen=new Set<number>();
  return hits.flatMap((hit,index)=>{
    if(!Number.isSafeInteger(hit.id)||seen.has(hit.id)||!Number.isFinite(hit.duration)||hit.duration<3||
      hit.duration>120||!/^https:\/\/www\.pexels\.com\/video\//.test(hit.url)||!hit.user?.name)return [];
    const files=(hit.video_files??[]).filter(f=>f.file_type==="video/mp4"&&safeVideo(f.link)&&
      Math.min(f.width,f.height)>=540&&Math.max(f.width,f.height)<=1920&&Math.abs(f.width/f.height/target-1)<.12);
    const file=files.sort((a,b)=>Math.abs(Math.min(a.width,a.height)-720)-Math.abs(Math.min(b.width,b.height)-720))[0];
    if(!file)return [];
    seen.add(hit.id);
    return [{id:hit.id,author:hit.user.name,page:hit.url,preview:file.link,width:file.width,height:file.height,
      duration:hit.duration,score:index+Math.abs(file.width/file.height/target-1)*30}];
  }).sort((a,b)=>a.score-b.score).slice(0,3);
}
type Shot=ReturnType<typeof chooseShots>[number];
const cache=new Map<string,{expires:number;shots:(Shot & {token:string})[]}>();
let cooldown=0;
export async function searchStock(project:string,query:string,aspect:string,key:string){
  const now=Date.now();
  for(const [id,value] of cache)if(value.expires<=now)cache.delete(id);
  const id=JSON.stringify([project,query.toLowerCase(),aspect]);
  const cached=cache.get(id);
  if(cached)return cached.shots;
  if(now<cooldown)throw new Error("limit");
  const url=new URL("https://api.pexels.com/videos/search");
  url.search=new URLSearchParams({query,per_page:"20",orientation:aspect==="9:16"?"portrait":aspect==="1:1"?"square":"landscape"}).toString();
  const res=await fetch(url,{headers:{Authorization:key},redirect:"error",signal:AbortSignal.timeout(10000)});
  if(res.status===429){cooldown=now+60000;throw new Error("limit");}
  if(!res.ok)throw new Error(res.status===401||res.status===403?"key":"provider");
  const shots=chooseShots((await res.json() as {videos:Hit[]}).videos,aspect).map(s=>({...s,token:randomUUID()}));
  if(cache.size>=128)cache.delete(cache.keys().next().value!);
  cache.set(id,{shots,expires:now+900000});
  return shots;
}
export function resolveStock(project:string,token:string){
  for(const [key,entry] of cache){
    if(entry.expires<=Date.now()||JSON.parse(key)[0]!==project)continue;
    const shot=entry.shots.find(s=>s.token===token);
    if(shot)return shot;
  }
}
