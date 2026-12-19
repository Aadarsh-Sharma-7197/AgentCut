# AgentCut — Prompt-First Implementation Plan & Progress Ledger

Generated: 2026-12-16
Branch baseline: `09d1476` + in-progress workspace work (preserved without reset/staging).

## 1. Baseline Capability Table

| Capability | Planner Support | Manual Control | Timeline Representation | Browser Preview | Export (FFmpeg) | Automated Tests |
| --- | --- | --- | --- | --- | --- | --- |
| Base cut ops (`split`, `trim`, `move`, `delete`) | `split_clip`, `trim_clip`, `move_clip`, `delete_clip` | Split, trim, drag, delete, duplicate, undo/redo | `Track(type:"video")` + `Clip` | `<TimelinePreview>` | Concat/scale/fps + AAC audio | `test-timeline`, `test-execution`, `test-verification` |
| Silence & repeated take cleanup | `remove_silence`, `delete_clip` | SourceMoments & RepeatedTakes | Split/deleted clips | Live monitor | Stream-aligned concat | `test-execution`, `export-acceptance` |
| B-roll / Picture / GIF cutaway overlay | `add_broll_overlay` (`playhead`/`absolute`) | Source placement / Drag / Generate B-roll | `Track(role:"broll")` + `Clip` | `<LayeredMonitor>` composites above video | Overlay filter preserving underlying audio | `test-timeline`, `test-verification`, `export-acceptance` |
| Color, vignette, fades & push/pull zoom | `set_clip_effects` (`zoom`, `warmth`, `contrast`, `vignette`, `monochrome`, `fadeIn`, `fadeOut`) | Clip Effects & Sequence Effects | `Clip.effects` | `clipPictureFilter` CSS filters + transform zoom | `hue`, `eq`, `vignette`, `zoompan`/scale, `fade` | `test-verification`, `export-acceptance` |
| Cut transitions | `set_clip_effects` (`transition`, `transitionSeconds`) | Cut inspector (`cut`/`dissolve`/`wipe`/`slide`/`dipBlack`/`dipWhite`) | `Clip.effects.transition` | Playhead transition | `xfade` / black-white dip with handle check | `test-execution`, `test-verification` |
| Floating & burned captions | `add_floating_captions`, `edit_caption` | `<CaptionEditor>` (cue/range/sequence) | `TimelineSettings.floatingCaptions/captionStyle/Ranges/Edits` | `<FloatingCaptionPreview>` word-timed / static fallback | ASS subtitles + SRT/VTT download | `test-timeline`, `test-verification`, `export-acceptance` |
| Soundtrack & audio mix | `add_music_bed`, `set_audio_mix` (`dialogue`, `music`, `duck`, `noiseReduction`, `normalizeLoudness`) | `<AudioMixer>` sliders, duck, NR, loudnorm | `Track(role:"music")` + `audioMix` | Volume preview | `amix` + duck + `afftdn` + `loudnorm` + `alimiter` | `test-verification` (Sec 48) |
| Master-derived editable Shorts | Post-approval Shorts generation (`deriveShortsFromEditedTimeline`) | Sequence switcher (`Master` / `Short #1..3`), `<ShortsReview>` pan & export | `ProjectShort` docs (`720x1280` portrait `Timeline`) | `<TimelinePreview>` portrait | `cropXOffset` portrait FFmpeg export | `test-verification` (Sec 48) |
| Background indexing (speech/silence/scenes/speakers) | `search_speech`, `search_silence`, `search_scenes`, `inspect_scene_frames` | `<SourceAnalysis>` & `<MicLabelReview>` | Mongo + S3/local artifacts (`queued`/`processing`/`completed`/`failed`/`canceled`) | Cue search, frame thumbnails | Used by captions, ducking, Shorts, planner | `test-verification`, `export-acceptance` |
| Resumable multipart S3 upload | **Added in Phase 1:** `role` (`main`/`cutaway`/`soundtrack`/`reference`) + provenance guard | **Added in Phase 1:** Dashboard `StudioComposer` "+ Attach" tray + drag/drop | `media_uploads` + `media_assets` | Real progress, retry, cancel, refresh recovery | Reference excluded from timeline & render plan | `test-verification`, `test-timeline-ui`, **Phase 1 acceptance** |
| **Phase 2–4** CreativeBrief, Beat Planner, A/B Openings, Locked Revisions, Owned Cutaway Ranker | Planned (Phases 2–4) | Planned (Phases 3–4) | `creative_drafts` isolated from persisted `timeline` | `DraftReviewStage` A/B monitor + overlay drawer | Matches selected approved variant | **Phases 2–4 acceptance** |

---

## 2. Implementation Phases & Acceptance Gates

### Phase 1 — Prompt-First Studio Composer & Multi-Role Resumable Ingestion
- **Changes:**
  - `packages/shared/src/index.ts`, `packages/shared/src/timeline/execution.ts`: add `MediaAssetRole = "main" | "cutaway" | "soundtrack" | "reference"`, optional `role` & `excludeFromExport` on `MediaAsset`, and execution guards blocking `reference` assets on any track and `soundtrack` assets on base/dialogue tracks.
  - `apps/server/src/models/media.model.ts`, `apps/server/src/services/media.service.ts`, `apps/server/src/routes/upload.routes.ts`, `apps/server/src/routes/media.routes.ts`, `apps/server/src/controllers/media.controller.ts`, `apps/server/src/services/render-plan.service.ts`, `apps/server/src/services/agent/plan-validator.ts`: persist & update `role`, enforce `reference` exclusion at plan validation, timeline execution, and render validation.
  - `apps/web/src/api/media.ts`, `apps/web/src/components/StudioComposer.tsx`, `apps/web/src/components/Dashboard.tsx`, `apps/web/src/App.tsx`: unified multiline brief composer with single `+ Attach` menu (Main footage, Cutaway/photo, Soundtrack, Style reference), drag/drop, attachment role pills, real multipart upload progress/retry/cancel, compact format/duration/policy row (inferring vertical for Reel/Short), idempotent `"Create first cut"`, and refresh recovery notice.
- **First Working Slice Acceptance:** Create project from single main recording + one sentence -> resumable upload -> auto-initialize timeline + trigger indexing -> request/fallback first-cut draft -> playable preview in workspace!

### Phase 2 — Creative Brief, Beat-Grounded Planner, Reference Transfer & Local Fallback
- **Changes:**
  - `packages/shared/src/agent/creative-brief.ts`, `packages/shared/src/agent/index.ts`: versioned `CreativeBrief` (`explicit` vs `inferred`), `StoryBeat`, `LockedRange`, `CreativeDraft`, and `CreativeDraftVariant`.
  - `apps/server/src/services/beat-analysis.ts`: local RMS/onset energy peak detector for supplied audio/soundtrack tracks (honest: returns measured peaks only when audio exists; never invents beats).
  - `apps/server/src/services/agent/creative-planner.service.ts`: parses prompt -> validated `CreativeBrief` (detecting material conflicts to ask 1 clarifying question), gathers cached speech/silence/scenes/reference-style/beat evidence, builds grounded story beats (payoff-first & problem-first where evidence permits), compiles to validated `ProposedOperation[]` + isolated timeline preview + SHA-256 `planHash`, with explicit labeled local fallback when Gemini is unavailable/times out.

### Phase 3 — Auditionable A/B Openings, Draft Monitor, Locked Scoped Revisions & Single-Apply
- **Changes:**
  - `apps/server/src/services/agent/draft.service.ts`, `apps/server/src/routes/agent.routes.ts`, `apps/server/src/controllers/agent.controller.ts`: draft persistence (bound to project/owner/baseRevision/sourceVersions), A/B opening comparison, range locking, scoped follow-up revision (`POST /drafts/:draftId/revise`) preserving locked ranges & manual caption corrections verbatim, cutaway swap, and atomic single-revision approval via `approveAgentRequest`.
  - `apps/web/src/components/agent/DraftReviewStage.tsx`, `apps/web/src/components/ProjectWorkspace.tsx`, `apps/web/src/api/drafts.ts`: video-first draft player with Opening A/B switcher, consistent volume, synchronized captions, range lock controls, follow-up refinement bar, slide-over Technical Details drawer with Escape/focus restore, and `"Approve & Open Full Editor"`.

### Phase 4 — Evidence-Ranked Owned Cutaways & Verification Gate
- **Changes:**
  - `apps/server/src/services/agent/cutaway-ranker.service.ts`: strict candidate filtering (`cutaway`/`main` only, never `reference` or `soundtrack`, resolution/duration/overlap checks), semantic + visual + continuity + novelty scoring calibrated against threshold, returning up to 3 candidates per beat + missing-shot suggestions instead of unrelated filler, protecting hooks/payoffs/dialogue audio.
  - Wire into `creative-planner.service.ts` + `DraftReviewStage.tsx` (thumbnail, reason, 1-click swap among top 3, duration/position edit, lock/remove, subtle photo push-in zoom where supported).

---

## 3. Phase Zero Audit Findings & Milestones 1–3 Plan (Updated 2026-12-17)

### Baseline Issues Discovered in Phase Zero
1. `packages/shared/src/timeline/history.ts`: `cloneTimeline` shallow-copies `settings` (`{ ...timeline.settings }`), sharing nested objects/arrays across undo snapshots, and `areTimelinesEquivalent` omits `cropXOffset` (and needs `motionItems`).
2. `packages/shared/src/render/plan.ts`, `types.ts`, `validation.ts`: no `motionItems` snapshot or validation in `RenderPlan` yet.
3. `apps/server/src/services/render-pipeline.service.ts`: B-roll overlays (`[layer*]`) feed `ass=` captions directly; no native transparent motion overlay stage exists yet between B-roll and captions.
4. `apps/web/src/components/timeline/TimelinePreview.tsx`: `.video-player-wrapper` wraps `LayeredMonitor` and `FloatingCaptionPreview` inside the video frame aspect box—needs `<MotionOverlay>` strictly between `LayeredMonitor` and `FloatingCaptionPreview`.
5. `apps/transcription-worker/.venv`: has `faster-whisper`, `ctranslate2`, `numpy`; `librosa` not yet installed.
6. `apps/server/src/services/beat-analysis.ts`: RMS onset detector works for basic pulse tests, needs Milestone 2 upgrade to optional local `librosa` worker + beat caching + `beat-projection.ts` + `TimelineRuler` markers + `BeatInspector`.

### Implementation Order
- **Milestone 1:** Shared `motion.ts` (`MotionItem` `key-idea-v1`, validation, `evaluateMotionItem`, immutable CRUD ops, deep history/equality fix, `shorts.ts` remapping) -> `MotionLane.tsx` + `MotionInspector.tsx` -> `<MotionOverlay>` preview -> `render-motion.ts` + `render-pipeline.service.ts` FFmpeg export -> Gemini `add_motion_item`/`update_motion_item`/`remove_motion_item` + approval/regression tests -> full synthetic timeline export frame verification.
- **Milestone 2:** Python `librosa` beat worker + cached `beat_maps` + shared `beat-projection.ts` + `TimelineRuler` markers + `BeatInspector` + `search_beats` + `beat-planner.service.ts` synced B-roll/cut suggestions -> regression & export tests.
- **Milestone 3:** Readable phrase caption segmentation (`render-captions` & preview) + polished caption presets -> context-aware B-roll with frame black/content sampling (`wikimedia` / owned) -> durable first-cut orchestration job (`waiting_for_uploads -> analyzing -> planning -> ready_for_review`).

## 4. Session Progress Log

- **Prompt-first Phases 1–4 (prior slice):** `StudioComposer`, `MediaAssetRole`, `reference` provenance exclusion, `CreativeDraft` A/B opening comparison & scoped locks verified (`@agentcut/shared`: 465 passed, `@agentcut/web` workflow: 19 passed, `@agentcut/server`: 1056 passed, 0 failed).
- **Phase Zero Complete:** Audited all shared, frontend, backend, and Python worker paths; FFmpeg verified with `drawtext`, `drawbox`, `ass`, `overlay`, `fade`.
- **Milestone 1 Complete & Verified (2026-12-17):**
  - `packages/shared`: Added `motion.ts` (`MotionItem`, `key-idea-v1`, `validateMotionItem`, deterministic `evaluateMotionItem`, `computeMotionPlateLayout`, immutable CRUD ops), deep-cloned `TimelineHistory` + `cropXOffset`/`motionItems` equivalence fixes, `shorts.ts` motion remapping, `RenderPlan` snapshot/validation, and agent ops (`add_motion_item`, `update_motion_item`, `remove_motion_item`). Verified `@agentcut/shared`: 491 passed, 0 failed.
  - `apps/web`: Implemented `MotionOverlay.tsx` (strictly between `LayeredMonitor` and `FloatingCaptionPreview`), `MotionLane.tsx` (independent Graphics lane with virtual visibility, snap, trim, drag, shortcuts), `MotionInspector.tsx` (anchors, text/colors, timing, replay, duplicate, remove, apply/discard), and readable `deriveOperationDiff` / `OperationDiffItem`. Verified `@agentcut/web` workflow tests: 21 passed, 0 failed; production `vite build` clean.
  - `apps/server`: Implemented `render-motion.ts` (SHA-256 cached RGBA PNG callout plates via `drawbox` + `drawtext=textfile=...`), `render-pipeline.service.ts` overlay compositing before `ass=` subtitles (unaffected by clip monochrome), `plan-validator.ts`, and Gemini schema/prompt integration. Verified `@agentcut/server` (`test-verification.ts` including Section 50 live FFmpeg landscape & portrait exports + raw RGBA pixel inspection): 1070 passed, 0 failed.
- **Milestone 2 Complete & Verified (2026-12-17):**
  - `apps/transcription-worker`: Installed isolated `librosa==0.11.0` & `soundfile==0.14.0` alongside `faster-whisper==1.1.1` / `numpy==2.2.6`; added `requirements-beats.txt` & `beat_analysis.py` (`librosa-beats-v1`) rejecting silent/constant/irregular tracks honestly without inventing 120 BPM.
  - `packages/shared` & `apps/server`: Added `beat-projection.ts` (`projectSourceBeatsToTimeline`, `snapTimeToVisibleBeats`), Mongo-cached `beat_maps` (`beat-map.service.ts`), `/beats` & `/beats/cancel` media endpoints, read-only `search_beats` agent tool, `beat-planner.service.ts` (`suggestBeatSyncedEdits` respecting locked ranges), and `POST /agent/beat-suggestions`.
  - `apps/web`: Added bounded visible beat markers on `TimelineRuler.tsx`, `BeatInspector.tsx` (Analyze/Reanalyze/Cancel/Show/Snap/Suggest Synced Cuts) inside the Audio panel, and snapping across clip & Graphics lane drags. Verified via `npm test -w @agentcut/shared` (502 passed) & `@agentcut/server` Section 51 (`1085 passed, 0 failed`).
- **Milestone 3 Complete & Verified (2026-12-17):**
  - `packages/shared`, `apps/web`, `apps/server`: Added `segmentCaptionPhrases` & 5 `CAPTION_PRESETS` (`Clean Documentary`, `Creator Short`, `Minimal Product`, `High Energy`, `Educational`) wired through `CaptionEditor.tsx`, `FloatingCaptionPreview.tsx`, and `render-captions.ts` (`\n` / `\N` balanced 1–2 line phrase sync preserving proper nouns, metrics, and exact word timestamps).
  - `apps/server/src/services/agent/`: Upgraded `cutaway-ranker.service.ts` scene-aware cutaway window selection (skipping blank `t=0` openings on multi-scene cutaways), grounded `add_motion_item` planning in `creative-planner.service.ts`, cached `beat_maps` wiring in `draft.service.ts`, and durable asynchronous `first_cut_jobs` orchestrator (`first-cut.service.ts` + `/agent/first-cut*` routes) verified in Section 52.
- **Second Major Phase (Milestones A–E) Implemented (2026-12-17):**
  - **Milestone A (P0 Reliability & Guards):** Consolidated duplicate `/agent/*` routes (`agent.routes.ts`), moved First-Cut orchestration onto durable BullMQ + Mongo worker claiming with heartbeats, retries, idempotent `clientRequestId`, cancellation barriers, restart reconciliation (`first-cut.service.ts`, `bullmq.service.ts`, `index.ts`), honest `stepStatuses` & `getDraftByIdApi`, strictly opt-in `syncBeatsWithMusic` (`false` default), signed `BeatProposalBatch` CAS execution (`beat-planner.service.ts`, `BeatInspector.tsx`), end-to-end `protectedRanges` locks, `selectedMotionItem` prompt targeting, and explicit review gates (`planRequiresExplicitReview`, `autoApproved` enforcement).
  - **Milestone B (Creative Intelligence):** Added `insert_source_range` (`packages/shared/src/timeline/execution.ts`, `plan-validator.ts`, `agentCalculations.ts`), sentence-preserving multi-beat narrative assembly with repeated-take deduplication and `DurationTargetMode` (`approximate`/`maximum`/`exact`) in `creative-planner.service.ts`, multi-slot non-redundant cutaway allocation in `cutaway-ranker.service.ts`, natural-language audio cleanup/loudness intent mapping, and output-mapped context-aware `motion-planner.service.ts`.
  - **Milestone C (Visual Quality & Frame Probing):** Preserved numeric-unit integrity (`"15 lakh"`, `"35 percent"`) and anti-orphan caption wrapping (`captions.ts`), added `motionOverlapsCaptionBand` / `resolveCollisionFreeMotionY` (`motion.ts`, `motion-planner.service.ts`), added `AssetRights` (`packages/shared/src/index.ts`), and added FFmpeg single-frame luma/variance inspection (`cutaway-frame-check.service.ts`) skipping black/blank fade-in B-roll openings in `draft.service.ts`.
  - **Milestone D & E (5-Preset Motion Graphics & Inspector Gallery):** Expanded `SUPPORTED_MOTION_PRESETS` (`key-idea-v1`, `number-reveal-v1`, `lower-third-v1`, `product-reveal-v1`, `keyword-sequence-v1`) end-to-end across `@agentcut/shared`, FFmpeg PNG plate renderer (`render-motion.ts`), SVG preview (`MotionOverlay.tsx`), visual preset gallery (`MotionInspector.tsx`), Gemini prompt, and `motion-planner.service.ts`.
