#!/bin/sh
set -eu
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")"
export DOMAIN=studio.example.test REVIEWER_IP=192.0.2.1 S3_BUCKET=agentcut-test S3_REGION=ap-south-1
compose() {
  docker compose -p "agentcut-smoke-$$" -f compose.yaml -f smoke.yaml "$@"
}
trap 'compose down -v' EXIT
compose run --rm --no-deps proxy caddy validate --config /etc/caddy/Caddyfile
compose up -d --build app
compose exec -T app node --input-type=module <<'JS'
import {ensureBucketExists} from "./apps/server/dist/services/object-storage.service.js";
if (process.env.S3_ENDPOINT !== "http://storage:9090") throw Error("Expected isolated storage");
for (let i=0; i<10; i++) {
  try { await ensureBucketExists(); break; }
  catch (error) {
    if (i===9) throw error;
    await new Promise(resolve=>setTimeout(resolve,2000));
  }
}
JS
compose up -d --no-build --wait --wait-timeout 180 app
compose exec -T app node --input-type=module <<'JS'
import {getS3Client} from "./apps/server/dist/services/object-storage.service.js";
import {PutObjectCommand,GetObjectCommand,DeleteObjectCommand} from "@aws-sdk/client-s3";
for (const path of ["/ready","/studio","/health"]) {
  const res=await fetch("http://localhost:3001"+path);
  if (!res.ok || (path==="/studio" && !(await res.text()).includes("/assets/"))) throw Error(path);
  console.log(path,res.status);
}
const client=getS3Client();
const test={Bucket:"agentcut-test",Key:"smoke.txt"};
await client.send(new PutObjectCommand({...test,Body:"agentcut"}));
const result=await client.send(new GetObjectCommand(test));
if (await result.Body.transformToString()!=="agentcut") throw Error("Storage mismatch");
await client.send(new DeleteObjectCommand(test));
console.log("Object round trip passed");
JS
