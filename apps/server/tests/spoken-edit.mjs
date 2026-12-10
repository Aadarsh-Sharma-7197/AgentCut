import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createEmptyTimeline, addTrack, addClip } from "@agentcut/shared";

// Opt-in integration check. Uses a local speech model and the configured Gemini API.
export async function checkSpokenEdit({data, directory, ffmpeg}) {
  const file = path.join(directory, "speech.mp4");
  ffmpeg("-f","lavfi","-i","color=blue:s=320x180:r=24:d=6","-f","lavfi","-i",
    "flite=text=The camera is rolling. Welcome to the video editing studio.:voice=slt",
    "-af","apad","-t","6","-c:v","libx264","-c:a","aac",file);
  const project = await data("/api/projects","POST",{name:"Spoken editing test"});
  const prefix = "/api/projects/" + project.id;
  const form = new FormData();
  form.append("file", new Blob([readFileSync(file)],{type:"video/mp4"}),"speech.mp4");
  const asset = await data(prefix+"/media","POST",form);
  const media = prefix+"/media/"+asset.id;
  let timeline = createEmptyTimeline({projectId:project.id});
  timeline = addTrack(timeline,{id:"video",type:"video",name:"Video"});
  timeline = addClip(timeline,{id:"intro",trackId:"video",assetId:asset.id,timelineStart:0,sourceStart:0,sourceEnd:6});
  timeline = await data(prefix+"/timeline","PUT",timeline);
  async function waitForArtifact(route) {
    for (let i=0;i<180;i++) {
      const item = await data(route);
      if (item.status==="completed") return item;
      assert(!["failed","canceled"].includes(item.status),item.error || item.status);
      await delay(1000);
    }
    throw Error("Timed out waiting for "+route);
  }
  async function recognize() {
    await data(media+"/audio/extract","POST",{});
    await waitForArtifact(media+"/audio");
    await data(media+"/transcription","POST",{modelName:"small",languageHint:"en",device:"cpu"});
    const {transcript} = await waitForArtifact(media+"/transcription");
    const segments = transcript.segments;
    const words = segments.flatMap(s=>s.words ?? []);
    const text = segments.map(s=>s.text).join(" ");
    assert.match(text,/camera/i);
    assert.match(text,/studio/i);
    assert(words.length>=6 && words.every(w=>Number.isFinite(w.start) && w.end>=w.start && w.end<=6.1));
    console.log("Passed local speech recognition:",text.trim(),"("+words.length+" timed words)");
  }
  async function edit() {
    const agent = await data(prefix+"/agent/requests?execute=sync","POST",{
      prompt:"Split the opening clip at two seconds. Keep both pieces in place."});
    assert.equal(agent.status,"awaiting_approval",agent.error || agent.result?.summary || agent.status);
    await data(prefix+"/agent/requests/"+agent.id+"/approve","POST",{
      planHash:agent.editingPlan.planHash,expectedTimelineRevision:timeline.revision});
    const saved = await data(prefix+"/timeline");
    assert.deepEqual(saved.tracks[0].clips.map(c=>[c.assetId,c.timelineStart,c.sourceStart,c.sourceEnd]),
      [[asset.id,0,0,2],[asset.id,2,2,6]]);
    console.log("Passed live Gemini planning, approval and persisted two-second split.");
  }
  const checks = await Promise.allSettled([recognize(),edit()]);
  const failures = checks.flatMap((c,i)=>c.status==="rejected"?[(i===0?"Speech recognition":"Live Gemini")+": "+c.reason.message]:[]);
  assert(!failures.length,failures.join("\n"));
}
