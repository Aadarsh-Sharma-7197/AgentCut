// Run with npm run test:export -w @agentcut/server. Requires mongod, ffmpeg and ffprobe on PATH.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { MongoClient } from "mongodb";
import { addBrollOverlay, addClip, addTrack, createEmptyTimeline, removeSourceTake, TimelineHistory } from "@agentcut/shared";

const directory = mkdtempSync(path.join(tmpdir(), "agentcut-export-test-"));
const dbPath = path.join(directory, "database");
mkdirSync(dbPath);
const reservation = createServer().listen(0, "127.0.0.1");
await once(reservation, "listening");
const port = reservation.address().port;
await new Promise(resolve => reservation.close(resolve));
Object.assign(process.env, {
  NODE_ENV: "test", PORT: "0", MONGODB_URI: "mongodb://127.0.0.1:" + port,
  MONGODB_DB_NAME: "export_test", AGENTCUT_DATA_DIR: directory, FAL_KEY: "", AGENTCUT_EXTERNAL_RENDER_WORKERS:"1"
});
const live = process.argv.includes("--live");
const long = process.argv.includes("--long");
if (!live) process.env.GEMINI_API_KEY = "";
if (live || long) {
  process.env.WHISPER_MODELS_DIR ??= process.env.AGENTCUT_MODELS_DIR || path.join(homedir(), ".agentcut", "models", "whisper");
  process.env.HF_HUB_OFFLINE = "1";
}
const mongo = spawn("mongod", ["--dbpath", dbPath, "--bind_ip", "127.0.0.1", "--port", String(port),
  "--logpath", path.join(directory, "mongo.log")], { windowsHide: true, stdio: "ignore" });
const mongoExit = once(mongo, "exit");
mongoExit.catch(() => {});
const client = new MongoClient(process.env.MONGODB_URI, {serverSelectionTimeoutMS: 20000});
let server, closeDB;
const workers=[];
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-nostdin", "-v", "error", ...args], {windowsHide:true});
try {
  await Promise.race([client.connect(), mongoExit.then(() => { throw Error("Test database exited during startup."); })]);
  const {startServer} = await import("../dist/index.js");
  ({closeDB} = await import("../dist/config/db.js"));
  server = await startServer();
  for(let i=0;i<2;i++) {
    const child=spawn(process.execPath,[fileURLToPath(new URL("../dist/render-worker.js",import.meta.url))],{windowsHide:true,stdio:"inherit"});
    workers.push({child,exited:once(child,"exit")});
  }
  if (!server.listening) await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  let cookie = "";
  async function request(route, method = "GET", body) {
    const multipart = body instanceof FormData;
    const binary=Buffer.isBuffer(body);
    const response = await fetch(origin + route, {method,
      headers: {cookie, ...(!multipart && body ? {"Content-Type":binary?"application/octet-stream":"application/json"} : {})},
      body: multipart || binary ? body : JSON.stringify(body)});
    assert(response.ok, method + " " + route + " failed: " + (response.ok ? "" : await response.text()));
    if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
    return response;
  }
  async function data(...args) { return (await (await request(...args)).json()).data; }
  await data("/api/auth/signup", "POST", {name:"Test Editor", email:"editor@example.test", password:crypto.randomUUID()});
  const project = await data("/api/projects", "POST", {name:"Export acceptance"});
  const prefix = "/api/projects/" + project.id;
  async function footage(name, color, frequency) {
    const file = path.join(directory, name);
    ffmpeg("-f","lavfi","-i",`color=${color}:s=320x180:r=24:d=3`,"-f","lavfi","-i",
      `sine=frequency=${frequency}:duration=3`,"-c:v","libx264","-c:a","aac","-shortest", file);
    const form = new FormData();
    form.append("file", new Blob([readFileSync(file)], {type:"video/mp4"}), name);
    return data(prefix + "/media", "POST", form);
  }
  const source = await footage("base.mp4", "red", 440);
  const cutaway = await footage("cutaway.mp4", "blue", 880);
  let timeline = createEmptyTimeline({projectId:project.id, settings:{width:320,height:180,frameRate:24}});
  timeline = addTrack(timeline, {id:"v1",type:"video",name:"Picture"});
  timeline = addClip(timeline, {id:"base",trackId:"v1",assetId:source.id,timelineStart:0,sourceStart:0,sourceEnd:3});
  timeline = await data(prefix + "/timeline", "PUT", timeline);
  const history = new TimelineHistory({initialTimeline:timeline});
  const {setCustomPlanProvider} = await import("../dist/services/agent/agent-request.service.js");
  setCustomPlanProvider({async generateStep({requestId,projectId}) {
    const params = {clipId:"base",splitTime:1};
    const description = "Split the shot at one second";
    return {type:"ask_approval",plan:{description, proposedActions:[{toolName:"split_clip",description,params}],
      estimatedImpact:"Two editable clips", editingPlan:{id:"split-test",projectId,requestId,summary:description,
        operations:[{id:"split",type:"split_clip",clipId:"base",trackId:"v1",description,params}],status:"proposed",warnings:[]}}};
  }});
  const agent = await data(prefix + "/agent/requests?execute=sync","POST",{prompt:"Split the shot at one second"});
  assert.equal(agent.status,"awaiting_approval",agent.error);
  await data(prefix + "/agent/requests/" + agent.id + "/approve","POST",{
    planHash:agent.editingPlan.planHash, expectedTimelineRevision:timeline.revision});
  const edited = await data(prefix + "/timeline");
  assert.equal(edited.tracks[0].clips.length,2);
  history.push(edited);
  timeline = await data(prefix + "/timeline","PUT",history.undo());
  assert.equal(timeline.tracks[0].clips.length,1);
  console.log("Passed upload, agent split, approval, undo and save.");

  // Seed a known transcript to isolate placement and rendering from speech recognition.
  const {resolveAssetTranscriptPath} = await import("../dist/config/storage.js");
  const transcript = {segments:[{id:0,start:1,end:2,text:"TEST CAPTION"}]};
  writeFileSync(resolveAssetTranscriptPath(project.id,source.id), JSON.stringify(transcript));
  const now = new Date();
  await client.db("export_test").collection("transcriptions").insertOne({
    projectId:project.id,assetId:source.id,status:"completed",createdAt:now,updatedAt:now,parameters:{}});
  timeline = addBrollOverlay(timeline,{assetId:cutaway.id,timelineStart:1,sourceStart:0,sourceEnd:1});
  timeline.settings = {...timeline.settings, floatingCaptions:true,captionStyle:{look:"clean",position:75,size:9,color:"#FFFF00"}};
  await data(prefix + "/timeline","PUT",timeline);
  const job = await data(prefix + "/render/jobs","POST",{outputConfig:{includeCaptions:true}});
  let latest;
  for (let attempt=0; attempt<120; attempt++) {
    latest = await data(prefix + "/render/jobs/" + job.id);
    if (["completed","failed","canceled"].includes(latest.status)) break;
    await delay(500);
  }
  assert.equal(latest.status,"completed",latest.error);
  assert.equal((await data(prefix + "/render/jobs?limit=8"))[0].id, job.id);
  const file = path.join(directory,"final.mp4");
  writeFileSync(file,Buffer.from(await (await request(prefix + "/render/jobs/" + job.id + "/download")).arrayBuffer()));
  const metadata = JSON.parse(execFileSync("ffprobe",["-v","error","-show_streams","-show_format","-of","json",file]));
  assert(Math.abs(Number(metadata.format.duration)-3)<0.08);
  assert.deepEqual(metadata.streams.map(s=>s.codec_name).sort(),["aac","h264","mov_text"]);
  for (const [time,blue] of [[0.5,false],[1.5,true],[2.5,false]]) {
    const rgb = ffmpeg("-ss",String(time),"-i",file,"-frames:v","1","-f","rawvideo","-pix_fmt","rgb24","pipe:1");
    assert.equal(rgb.length,320*180*3);
    assert(blue ? rgb[2]>200 && rgb[0]<30 : rgb[0]>200 && rgb[2]<30);
    const yellowRows = [];
    for(let i=0;i<rgb.length;i+=3) if(rgb[i]>175 && rgb[i+1]>175 && rgb[i+2]<85) yellowRows.push(Math.floor(i/3/320));
    if (blue) {
      assert(yellowRows.length>40,"Caption should be visible over B-roll");
      assert(Math.min(...yellowRows)>108 && Math.max(...yellowRows)<=137,"Caption should sit at the 75% baseline");
    } else assert.equal(yellowRows.length,0,"Caption should be absent outside its cue");
    const pcm = ffmpeg("-ss",String(time),"-i",file,"-t","0.25","-vn","-ac","1","-ar","16000","-f","s16le","pipe:1");
    let crossings=0;
    for(let i=2;i<pcm.length;i+=2) if(pcm.readInt16LE(i-2)<=0 && pcm.readInt16LE(i)>0) crossings++;
    assert(Math.abs(crossings-110)<4,"Original 440 Hz audio should continue across the cutaway");
  }
  console.log("Passed real MP4 download, H.264/AAC/subtitle streams, duration, B-roll boundaries, caption position and continuous source audio.");
  for (const extension of ["png","gif"]) {
    const graphic = path.join(directory,"graphic."+extension);
    ffmpeg("-f","lavfi","-i","testsrc2=s=96x64:r=5:d=1",...(extension==="png"?["-frames:v","1"]:[]),graphic);
    const form = new FormData();
    form.append("file",new Blob([readFileSync(graphic)]),"graphic."+extension);
    const asset = await data(prefix+"/media","POST",form);
    assert.equal(asset.mimeType,"video/mp4");
    assert.equal(asset.audioCodec,null);
    assert(Math.abs(asset.duration-8)<0.05);
    const clip = path.join(directory,"graphic-"+extension+".mp4");
    writeFileSync(clip,Buffer.from(await (await request(prefix+"/media/"+asset.id+"/stream")).arrayBuffer()));
    const frame = t=>ffmpeg("-ss",t,"-i",clip,"-frames:v","1","-vf","scale=16:12","-f","rawvideo","-pix_fmt","rgb24","pipe:1");
    const first=frame("0.05"), later=frame("6.65");
    assert.equal(later.length,16*12*3);
    const difference=first.reduce((sum,v,i)=>sum+Math.abs(v-later[i]),0)/first.length;
    assert(extension==="gif"?difference>2:difference<2,"Check motion in "+extension);
    const visual=await request(prefix+"/media/"+asset.id+"/visual","POST",{format:extension,start:0.2,end:0.95});
    const extracted=Buffer.from(await visual.arrayBuffer());
    assert.equal(visual.headers.get("content-type")?.split(";")[0],extension==="gif"?"image/gif":"image/png");
    const extractedPath=path.join(directory,"extracted."+extension);
    writeFileSync(extractedPath,extracted);
    const visualMeta=JSON.parse(execFileSync("ffprobe",["-v","error","-count_frames","-show_streams","-of","json",extractedPath]));
    assert(extension==="gif"?Number(visualMeta.streams[0].nb_read_frames)>1:Number(visualMeta.streams[0].nb_read_frames)===1);
    const reuse=new FormData();
    reuse.append("file",new Blob([extracted]),"extracted."+extension);
    assert.equal((await data(prefix+"/media","POST",reuse)).videoCodec,"h264");
  }
  const savedBefore = await data(prefix+"/timeline");
  transcript.segments = [{id:0,start:0.5,end:2.75,text:"How does this cut work?"}];
  writeFileSync(resolveAssetTranscriptPath(project.id,source.id),JSON.stringify(transcript));
  const highlights = await data(prefix+"/media/"+source.id+"/highlights");
  assert.equal(highlights.matches.length,1);
  const {start,end} = highlights.matches[0];
  const short = await data(prefix+"/render/jobs","POST",{sourceExcerpt:{assetId:source.id,start,end}});
  const secondShort = await data(prefix+"/render/jobs","POST",{sourceExcerpt:{assetId:source.id,start,end}});
  for (let i=0;i<120;i++) {
    latest=await data(prefix+"/render/jobs/"+short.id);
    if (["completed","failed","canceled"].includes(latest.status)) break;
    await delay(500);
  }
  assert.equal(latest.status,"completed",latest.error);
  const vertical = path.join(directory,"short.mp4");
  writeFileSync(vertical,Buffer.from(await (await request(prefix+"/render/jobs/"+short.id+"/download")).arrayBuffer()));
  const probe = JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0","-show_streams","-of","json",vertical]));
  assert.deepEqual([probe.streams[0].width,probe.streams[0].height],[1080,1920]);
  assert(Math.abs(Number(probe.streams[0].duration)-(end-start))<0.08);
  assert.deepEqual(await data(prefix+"/timeline"),savedBefore);
  for(let i=0;i<120;i++) {
    const other=await data(prefix+"/render/jobs/"+secondShort.id);
    if(other.status==="completed")break;
    assert(!["failed","canceled"].includes(other.status),other.error);
    await delay(500);
  }
  const rendered=await client.db("export_test").collection("render_jobs").find({jobId:{$in:[short.id,secondShort.id]},status:"completed"}).toArray();
  assert.equal(new Set(rendered.map(j=>j.workerId)).size,2,"Two external workers should claim separate exports");
  const metrics=await data(prefix+"/render/timings");
  assert(metrics.samples>=3 && metrics.queueP95Ms>=0 && metrics.processingP95Ms>0);
  console.log("Two external render workers verified. Local sample:",metrics);
  console.log("Passed still and animated picture imports, highlight discovery and independent portrait MP4 export.");
  transcript.segments=[{id:1,start:0,end:1,text:"Welcome back to our editing studio."},
    {id:2,start:1.5,end:2.5,text:"Welcome back to our editing studio!"}];
  writeFileSync(resolveAssetTranscriptPath(project.id,source.id),JSON.stringify(transcript));
  const pairs=await data(prefix+"/media/"+source.id+"/repeated-takes");
  assert.equal((await data(prefix+"/media/"+source.id+"/chapters")).matches[0].start,0);
  assert.equal(pairs.length,1);
  const rough={...timeline,tracks:timeline.tracks.filter(t=>!t.role)};
  const takeHistory=new TimelineHistory({initialTimeline:rough});
  const cut=removeSourceTake(rough,source.id,pairs[0][1].start,pairs[0][1].end);
  assert.deepEqual(cut.tracks[0].clips.map(c=>[c.sourceStart,c.sourceEnd,c.timelineStart]),[[0,1.5,0],[2.5,3,1.5]]);
  takeHistory.push(cut);
  assert.deepEqual(takeHistory.undo().tracks,rough.tracks);
  console.log("Passed frame extraction, looping GIF creation, timeline-ready reimport, repeated-take detection, ripple and undo.");
  const mono=await data(prefix+"/media/"+source.id+"/mic-labels","POST",{});
  assert.deepEqual(mono,{stereo:false,labels:[]});
  const stereoFile=path.join(directory,"two-mics.wav");
  ffmpeg("-f","lavfi","-i","aevalsrc=exprs='if(lt(t,1)+between(t,2,3),0.3*sin(440*2*PI*t),0)|if(between(t,1,3),0.3*sin(550*2*PI*t),0)':s=16000:d=4",stereoFile);
  const stereoForm=new FormData();
  stereoForm.append("file",new Blob([readFileSync(stereoFile)],{type:"audio/wav"}),"two-mics.wav");
  const stereoAsset=await data(prefix+"/media","POST",stereoForm);
  writeFileSync(resolveAssetTranscriptPath(project.id,stereoAsset.id),JSON.stringify({
    segments:[0,1,2,3].map(id=>({id,start:id,end:id+1,text:"Test cue"}))
  }));
  await client.db("export_test").collection("transcriptions").insertOne({
    projectId:project.id,assetId:stereoAsset.id,status:"completed",createdAt:now,updatedAt:now,parameters:{}});
  const stereo=await data(prefix+"/media/"+stereoAsset.id+"/mic-labels","POST",{});
  assert.deepEqual(stereo,{stereo:true,labels:[{segmentId:0,speaker:"Left mic"},{segmentId:1,speaker:"Right mic"}]});
  console.log("Passed left/right microphone labeling, mixed and silent cue exclusion, and mono handling.");
  if (live) {
    setCustomPlanProvider(null);
    const { checkSpokenEdit } = await import("./spoken-edit.mjs");
    await checkSpokenEdit({data, directory, ffmpeg});
  }
  if(long) {
    const {checkLongSource}=await import("./long-source.mjs");
    await checkLongSource({request,data,projectId:project.id,directory,ffmpeg});
  }
} finally {
  for(const {child} of workers) if(child.exitCode===null)child.kill();
  await Promise.all(workers.map(w=>w.exited));
  if ((live || long) && server) await (await import("../dist/services/transcription-worker.service.js")).stopWorker();
  if (server) await new Promise(resolve => server.close(resolve));
  if (closeDB) await closeDB();
  await client.close();
  if (mongo.pid && mongo.exitCode === null) mongo.kill();
  await mongoExit.catch(()=>{});
  rmSync(directory,{recursive:true,force:true,maxRetries:3});
}
