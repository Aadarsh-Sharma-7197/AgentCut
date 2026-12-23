import { HeadBucketCommand } from "@aws-sdk/client-s3";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, mkdir, constants } from "node:fs/promises";
import { getDB } from "../config/db.js";
import { getRedisClient } from "../config/redis.js";
import { getDataDir } from "../config/storage.js";
import { getS3Client, getS3Config } from "./object-storage.service.js";
import { getFFmpegPath } from "../utils/ffmpeg.js";
import { getFFprobePath } from "../utils/ffprobe.js";

export function validateProductionOrigin(origin = process.env.APP_ORIGIN) {
  if (!origin || !URL.canParse(origin) || !origin.startsWith("https://") || new URL(origin).origin !== origin)
    throw new Error("APP_ORIGIN must be an HTTPS origin without a path or trailing slash in production.");
}

const run=promisify(execFile);
let mediaReady=false;
async function checkMedia() {
  if(mediaReady)return;
  const opts={timeout:3000,windowsHide:true};
  const [filters,encoders]=await Promise.all([
    run(getFFmpegPath(),["-hide_banner","-filters"],opts),
    run(getFFmpegPath(),["-hide_banner","-encoders"],opts),
    run(getFFprobePath(),["-version"],opts)
  ]);
  if(!["drawtext","subtitles","overlay","tile"].every(f=>filters.stdout.includes(" "+f+" ")) ||
    !["libx264","aac"].every(c=>encoders.stdout.includes(" "+c+" ")))throw Error("Missing media capabilities");
  mediaReady=true;
}

async function probe(signal:AbortSignal) {
  const redis=getRedisClient();
  if(!["ready","connecting","connect"].includes(redis.status))throw Error("Queue unavailable");
  await Promise.all([
    getDB().command({ping:1},{timeoutMS:3000}),
    redis.ping().then(reply=>{if(reply!=="PONG")throw Error("Redis unavailable");}),
    getS3Client().send(new HeadBucketCommand({Bucket:getS3Config().bucket}),{abortSignal:signal}),
    mkdir(getDataDir(),{recursive:true}).then(()=>access(getDataDir(),constants.W_OK)),
    checkMedia()
  ]);
}

// Share simultaneous load balancer requests. Never return infrastructure details.
export function readinessCheck(check=probe,ttl=5000,deadline=4000){
  let cached:Promise<boolean>|undefined;
  let until=0;
  return ()=>{
    if(cached && Date.now()<until)return cached;
    until=Date.now()+ttl;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    const timeout=new Promise<boolean>(resolve=>{
      timer=setTimeout(()=>{controller.abort();resolve(false);},deadline);
    });
    cached=Promise.race([Promise.resolve().then(()=>check(controller.signal)).then(()=>true,()=>false),timeout])
      .finally(()=>clearTimeout(timer));
    return cached;
  };
}
