import { test } from "node:test";
import assert from "node:assert/strict";
import { composeCreativeDraft, reviseDraftVariantScoped, type CreativePlanInput } from "./creative-planner.service.js";

function fixture(): CreativePlanInput {
  const now = new Date().toISOString();
  const main = {
    id: "main", projectId: "p", originalName: "pitch.mp4", fileSize: 100000,
    mimeType: "video/mp4", width: 1920, height: 1080, duration: 20,
    frameRate: "30", videoCodec: "h264", audioCodec: "aac", format: "mp4",
    role: "main" as const, createdAt: now
  };
  return {
    projectId: "p", prompt: "Add dashboard B-roll and music",
    baseTimeline: {
      id: "t", projectId: "p", revision: 1, createdAt: now, updatedAt: now,
      settings: { frameRate: 30, width: 1920, height: 1080 },
      tracks: [{ id: "v", name: "Video", type: "video", index: 0, enabled: true,
        clips: [{ id: "c", trackId: "v", assetId: main.id, sourceStart: 0, sourceEnd: 20, timelineStart: 0 }] }]
    },
    assets: [main, { ...main, id: "music", role: "soundtrack", videoCodec: undefined },
      ...["a","b"].map(id => ({ ...main, id, role: "cutaway" as const, originalName: id + "_dashboard_demo.mp4" }))],
    transcripts: new Map(), scenes: new Map(), silences: new Map()
  };
}

test("reliable music moves a proposed cutaway, unreliable music preserves timing", () => {
  const input = fixture();
  const before = structuredClone(input.baseTimeline);
  const getOp = () => composeCreativeDraft(input).variants[0].operations.find(o => o.type === "add_broll_overlay");
  const start = getOp()?.timeRange?.timelineStart;
  assert.ok(start !== undefined);
  input.soundtrackBeats = { reliable: false, beats: [start + 0.2], reason: "weak" };
  assert.equal(getOp()?.timeRange?.timelineStart, start);
  input.soundtrackBeats.reliable = true;
  assert.equal(getOp()?.timeRange?.timelineStart, Number((start + 0.2).toFixed(3)));
  input.soundtrackBeats.beats = [start + 0.4];
  assert.equal(getOp()?.timeRange?.timelineStart, start);
  assert.deepEqual(input.baseTimeline, before);
});

test("overlap protects a second shot without locking earlier footage", () => {
  const input = fixture();
  const draft = composeCreativeDraft(input);
  const overlays = draft.variants[0].operations.filter(o => o.type === "add_broll_overlay");
  assert.equal(overlays.length, 2);
  const at = overlays[1].timeRange!.timelineStart!;
  draft.lockedRanges = [{ id: "middle", timelineStart: at + 0.1, timelineEnd: at + 0.5 }];
  const revise = (instruction: string) => reviseDraftVariantScoped({ ...input, draft, instruction })
    .draft.variants[0].operations.filter(o => o.type === "add_broll_overlay").map(o => o.id);
  assert.deepEqual(revise("remove second cutaway"), overlays.map(o => o.id));
  assert.deepEqual(revise("remove all cutaways"), [overlays[1].id]);
});

test("different main sources stay distinct and follow the proposed order", () => {
  const input = fixture();
  input.assets = [input.assets[0], ...["second", "third"].map(id => ({ ...input.assets[0], id, duration: 5 }))];
  input.transcripts.set("second", { assetId: "second", duration: 5, language: "en", text: "Results",
    segments: [{ id: 0, start: 0, end: 4, text: "We cut deployment latency by 42% across three live teams!", words: [] }] });
  const variant = composeCreativeDraft(input).variants[0];
  const clips = [...variant.timelinePreview.tracks[0].clips].sort((a,b) => a.timelineStart - b.timelineStart);
  assert.equal(variant.beats.length, 3);
  assert.equal(variant.beats[0].assetId, "second");
  assert.deepEqual(clips.map(c => c.assetId), variant.beats.map(b => b.assetId), variant.limitations.join(" "));
});

test("first-cut preferences override the prompt and caption changes respect middle locks", () => {
  const input = fixture();
  input.suggestBroll = false;
  input.createMotionGraphics = false;
  input.prompt = "Add captions, motion graphics and dashboard B-roll";
  input.transcripts.set("main", { assetId: "main", duration: 20, language: "en", text: "Results",
    segments: [{ id: 0, start: 0, end: 18, text: "Our dashboard cut deployment latency by 42% across three live teams!", words: [] }] });
  const draft = composeCreativeDraft(input);
  assert.ok(!draft.variants[0].operations.some(op => ["add_broll_overlay", "add_motion_item"].includes(op.type)));
  draft.lockedRanges = [{ id: "first", timelineStart: 5, timelineEnd: 9 }, { id: "overlap", timelineStart: 8, timelineEnd: 11 }];
  const revised = reviseDraftVariantScoped({ ...input, draft, instruction: "Make captions calmer" });
  const ranges = revised.draft.variants[0].timelinePreview.settings.captionStyleRanges!;
  assert.equal(ranges.length, 2);
  assert.equal(ranges[0].end, 5);
  assert.equal(ranges[1].start, 11);
});

test("disjoint locks retain original source frames, effects and audio across multiple clips", () => {
  const input = fixture();
  const track = input.baseTimeline.tracks[0];
  track.clips[0].sourceEnd = 7;
  track.clips.push({ ...track.clips[0], id: "c2", timelineStart: 7, sourceStart: 3, sourceEnd: 16 });
  input.baseTimeline.settings.protectedRanges = [{ id: "middle", timelineStart: 4, timelineEnd: 6 }];
  input.lockedRanges = [{ id: "tail", timelineStart: 11, timelineEnd: 14 }];
  input.explicitDuration = 12;
  input.prompt = "Energetic phonk edit with music, voice cleanup and dashboard B-roll";
  const before = structuredClone(input.baseTimeline);
  const variant = composeCreativeDraft(input).variants[0];
  const clips = variant.timelinePreview.tracks[0].clips;
  assert.deepEqual(clips.map(c => [c.timelineStart, c.sourceStart, c.sourceEnd]), [[0,0,7],[7,3,10]]);
  assert.ok(!variant.operations.some(op => ["set_audio_mix","add_music_bed","set_clip_effects","move_clip"].includes(op.type)));
  assert.deepEqual(input.baseTimeline, before);
});

test("near-full pitch keeps problem, number and reveal through the last complete sentence", () => {
  const input = fixture();
  input.prompt = "Create an 18-second pitch with a Nova reveal and a statistic";
  input.transcripts.set("main", { assetId: "main", language: "en", duration: 20, text: "Pitch",
    segments: [
      { id: 0, start: 0, end: 3, text: "A farmer lost an entire season of work.", words: [] },
      { id: 1, start: 4, end: 8, text: "Over 15 lakh plus students build projects.", words: [] },
      { id: 2, start: 12, end: 18, text: "We built Nova to connect them.", words: [{word:"Nova",start:14.2,end:14.6}] }
    ] });
  const result = composeCreativeDraft(input).variants[0];
  assert.equal(result.timelinePreview.tracks[0].clips[0].sourceEnd, 18.08);
  assert.equal(result.operations.find(o=>o.params.text==="Nova")?.timeRange?.timelineStart,14.2);
  assert.deepEqual(result.operations.filter(o => o.type === "add_motion_item").map(o => o.params.text), ["15 lakh+", "Nova"]);
});

test("automatic direction maps transcript time, snaps both edges and protects locked shots", () => {
  const input = fixture();
  const before = structuredClone(input.baseTimeline);
  input.directedShots = [
    {asset:input.assets[2],sourceId:"main",cueStart:1,cueEnd:5,inPoint:0.3,topic:"robotics"},
    {asset:input.assets[3],sourceId:"main",cueStart:10,cueEnd:14,inPoint:0,topic:"campus"}
  ];
  input.lockedRanges = [{ id:"keep",timelineStart:11,timelineEnd:12 }];
  input.soundtrackBeats = {reliable:true,beats:[1.5,4.5],reason:"synthetic music"};
  const variant=composeCreativeDraft(input).variants[0];
  const layer=variant.timelinePreview.tracks.find(t=>t.role==="broll");
  assert.equal(layer?.clips.length,1,variant.limitations.join(" "));
  const shot=layer!.clips[0];
  assert.equal(shot.timelineStart,1.5);
  assert.equal(shot.sourceEnd,3.3);
  assert.equal(shot.effects?.transition,"dissolve");
  assert.deepEqual(input.baseTimeline,before);
});

test("stock targets preserve the speaker during the product reveal", async () => {
  const { stockTargets } = await import("./auto-stock.js");
  const targets=stockTargets("source",{assetId:"source",language:"en",duration:18,text:"",segments:[
    {id:1,start:0,end:4,text:"Pests damaged our crops."},
    {id:2,start:9,end:15,text:"We built Nova to connect universities."}
  ]});
  assert.deepEqual(targets.map(t=>t.terms[0]),["caterpillar"]);
});

test("reject blank, frozen and misleading review results", async () => {
  const {rankWindows,parseVisualVerdict}=await import("./visual-direction.js");
  assert.deepEqual(rankWindows(Buffer.alloc(4096*12),3),[]);
  const data=Buffer.alloc(4096*12);
  for(let i=0;i<data.length;i++)data[i]=i%2?50:170;
  assert.equal(rankWindows(data,3).length,0);
  for(let i=0;i<data.length;i++)data[i]+=Math.floor(i/4096)*4;
  assert.equal(rankWindows(data,3)[0].duration,3);
  assert.equal(parseVisualVerdict(JSON.stringify({decision:"use",reason:"unrelated",confidence:99})),false);
  assert.equal(parseVisualVerdict(JSON.stringify({decision:"use",reason:"relevant",confidence:90})),true);
  assert.throws(()=>parseVisualVerdict("{}"));
});

test("product reveal reaches the full label and respects disabled animation", async()=>{
  const {motionPlateFrames,revealWidth,motionStepAt}=await import("@agentcut/shared");
  const item={preset:"product-reveal-v1",start:2,duration:2,animation:{enterMs:300}} as const;
  const steps=motionPlateFrames(item as any).length-1;
  assert.equal(revealWidth(200,motionStepAt(item as any,2,steps),steps),0);
  assert.equal(revealWidth(200,motionStepAt(item as any,3,steps),steps),200);
  assert.equal(motionPlateFrames({...item,animation:{enterMs:0}} as any).length,1);
});

test("portrait labels avoid a detailed foreground and prefer the lower band on a tie",async()=>{
  const {quietBand}=await import("./visual-direction.js");
  const frame=Buffer.alloc(4096,100);
  assert.equal(quietBand(frame),0.62);
  for(let i=36*64;i<45*64;i++)frame[i]=i%2?0:255;
  assert.equal(quietBand(frame),0.12);
});

test("engineering students favor a direct match over a generic robot",async()=>{
  const {candidateScore,stockTargets}=await import("./auto-stock.js");
  const [cue]=stockTargets("source",{assetId:"source",language:"en",duration:6,text:"",segments:[
    {id:1,start:0,end:4,text:"Over 15 lakh plus engineering students."}
  ]});
  assert.equal(cue.terms[0],"engineering students");
  assert.ok(candidateScore(0,0.8,"Engineering students",false)>candidateScore(2,1,"Robotics",false));
});

test("a busy lower caption strip cannot outweigh an empty central crop",async()=>{
  const {rankWindows}=await import("./visual-direction.js");
  const sample=(flat:boolean)=>Buffer.from(Array.from({length:12*4096},(_,i)=>
    (flat && i%4096<3072 ? 110 : i%2?40:180)+Math.floor(i/4096)*4));
  assert.ok(rankWindows(sample(false),3)[0].score>rankWindows(sample(true),3)[0].score);
});

test("an ordered pitch retains the closing line even without punctuation",()=>{
  const input=fixture();
  input.prompt="Make a 19-second pitch. Keep the story in order.";
  input.transcripts.set("main",{assetId:"main",duration:20,language:"en",text:"",segments:[
    {id:1,start:0,end:10,text:"Our first problem was slow production"},
    {id:2,start:10,end:19.8,text:"We built Nova to solve it"}
  ]});
  const draft=composeCreativeDraft(input);
  assert.equal(draft.variants.length,1);
  const clips=draft.variants[0].timelinePreview.tracks[0].clips;
  assert.equal(clips.length,1);
  assert.ok(clips[0].sourceStart<0.1 && clips[0].sourceEnd>=19.8);
});

test("explicit brand spelling covers demo narration without replacing unrelated nouns",async()=>{
  const {correctProductSpelling}=await import("./creative-planner.service.js");
  assert.equal(correctProductSpelling("See how the Yopthi works.","Yukti"),"See how the Yukti works.");
  assert.equal(correctProductSpelling("See how the Robot works.","Yukti"),"See how the Robot works.");
});

test("stock context rejects misleading titles and standalone machines",async()=>{
  const {topicFit}=await import("./auto-stock.js");
  assert.equal(topicFit("engineering students","Robot Senku - Robotics Creators Bolivia"),0);
  assert.equal(topicFit("engineering students","Engineering students testing prototype"),1);
  assert.equal(topicFit("engineering students","Student robotics lecture"),0);
  assert.equal(topicFit("caterpillar","Caterpillar excavator"),0);
  assert.equal(topicFit("caterpillar","Caterpillar ingesting leaf"),1);
});

test("motion geometry remains inside plates and staged text finishes intact",async()=>{
  const {motionAccents,motionPlateFrames,motionLabelAt}=await import("@agentcut/shared");
  const item={preset:"keyword-sequence-v1",text:"Design build test",start:1,duration:2,animation:{enterMs:240}} as const;
  assert.deepEqual(motionPlateFrames(item as any),["Design","Design build","Design build test"]);
  assert.equal(motionLabelAt(item as any,2),item.text);
  for(const preset of ["keyword-sequence-v1","number-reveal-v1","product-reveal-v1"] as const)
    for(let i=0;i<=12;i++)for(const b of motionAccents(preset,231,81,i,12)){
      assert.ok(b.x>=0 && b.y>=0 && b.x+b.w<=231 && b.y+b.h<=81);
    }
});
