// Disposable MongoDB, Vite proxy, mock S3 and in-process queue, real FFmpeg.
import { createServer as viteServer } from "vite";
import { createServer } from "node:net";
import { once } from "node:events";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEmptyTimeline, addTrack } from "@agentcut/shared";
import assert from "node:assert/strict";

const root=mkdtempSync(join(tmpdir(),"agentcut-ui-"));
const socket=createServer().listen(0,"127.0.0.1");
await once(socket,"listening");
const port=socket.address().port;
await new Promise(r=>socket.close(r));
Object.assign(process.env,{NODE_ENV:"test",AGENTCUT_DATA_DIR:root,MONGODB_URI:"mongodb://127.0.0.1:"+port,
  MONGODB_DB_NAME:"ui_fixture",S3_USE_AWS_CREDENTIAL_CHAIN:"0",GEMINI_API_KEY:"",FAL_KEY:"",APP_ORIGIN:""});
const mongo=spawn("mongod",["--port",String(port),"--bind_ip","127.0.0.1","--dbpath",root,"--logpath",join(root,"mongo.log")],{windowsHide:true});
const stopped=once(mongo,"exit");
let api,vite,storage,queues,db;
try{
  const app=(await import("../../server/src/index.ts")).default;
  const mocks=await import("../../server/src/test-infra-mocks.ts");
  db=await import("../../server/src/config/db.ts");
  storage=await mocks.startMockS3Server("ui-fixture");
  queues=mocks.installMockRedisAndBullMQHooks();
  await Promise.race([db.connectDB(),stopped.then(()=>{throw Error("MongoDB failed to start");})]);
  api=app.listen(0,"127.0.0.1");
  await once(api,"listening");
  const target="http://127.0.0.1:"+api.address().port;
  vite=await viteServer({server:{host:"127.0.0.1",port:0,open:false,proxy:{"/api":{target}}}});
  await vite.listen();
  const url="http://127.0.0.1:"+vite.httpServer.address().port;
  let cookie="";
  async function post(route,body,method="POST"){
    const res=await fetch(url+route,{method,headers:{cookie,"Content-Type":"application/json"},body:JSON.stringify(body)});
    if(res.headers.has("set-cookie"))cookie=res.headers.get("set-cookie").split(";")[0];
    assert.ok(res.ok,route+" "+res.status);
    return (await res.json()).data;
  }
  await post("/api/auth/signup",{email:"editor@example.test",name:"Editor",password:crypto.randomUUID()});
  const project=await post("/api/projects",{name:"UI verification"});
  const prefix="/api/projects/"+project.id;
  const file=join(root,"sample.mp4");
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","testsrc2=s=320x180:r=6:d=225","-f","lavfi","-i","sine=duration=225","-c:v","libx264","-preset","ultrafast","-c:a","aac",file],{windowsHide:true});
  const bytes=readFileSync(file);
  const put=await post(prefix+"/media/uploads/presign",{fileName:"sample.mp4",contentType:"video/mp4",size:bytes.length});
  assert.equal(new URL(put.presignedUrl).origin,storage.endpoint);
  assert.ok((await fetch(put.presignedUrl,{method:"PUT",headers:put.headers,body:bytes})).ok);
  const asset=await post(prefix+"/media/uploads/"+put.uploadId+"/complete",{});
  await post(prefix+"/timeline",addTrack(createEmptyTimeline({projectId:project.id,settings:{width:1920,height:1080,frameRate:60}}),{id:"v1",type:"video",name:"Picture"}),"PUT");
  const child=spawn(process.execPath,["--import","tsx","src/test-timeline-ui.ts"],{stdio:"inherit",windowsHide:true,
    env:{...process.env,UI_PROJECT:project.id,UI_ASSET:asset.id,UI_SIZE:String(bytes.length),UI_BASE:url,UI_COOKIE:cookie}});
  process.exitCode=(await once(child,"exit"))[0]??1;
}finally{
  await vite?.close();
  if(api)await new Promise(r=>api.close(r));
  queues?.teardown();
  await storage?.close();
  await db?.closeDB();
  if(mongo.pid && mongo.exitCode===null)mongo.kill();
  await stopped.catch(()=>{});
  rmSync(root,{force:true,recursive:true,maxRetries:3});
}
