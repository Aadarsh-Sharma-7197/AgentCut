# AgentCut

AgentCut is a video editor you can direct in plain English. Ask it to remove repeated takes or change the captions, inspect exactly what it proposes, and keep editing the resulting timeline by hand.

## A cut you can reproduce

1. Import a spoken recording into the studio and transcribe it in **Source analysis**.
2. In **Edit agent**, ask **“Remove the repeated copies. Keep the first complete take.”** Review the source ranges before approving.
3. Ask **“Use yellow word highlighting, Verdana, and a pop entrance across the sequence.”** The approval card shows the actual caption settings. Open **Caption studio** to fine-tune them against the footage.
4. Place an imported cutaway over the dialogue, save a version, and export an MP4. The source recording stays available for the next edit.

## Inside the studio

| Area | What you can do |
| --- | --- |
| Media and analysis | Resume interrupted uploads, transcribe dialogue with word timings, detect scenes and pauses, find repeated takes, and label split-channel interview cues by microphone. |
| Timeline | Split, trim, move, and layer clips. Apply transitions at cuts, adjust clip effects, mix dialogue and music, and restore a saved version. |
| Edit agent | Inspect a proposed edit before applying it. For mixed requests, review supported operations alongside missing assets or capabilities. |
| Captions | Style one cue, a time range, or a sequence. Adjust type, highlight color, outline, position, and entrance animation. |
| Cutaways and Shorts | Import images, GIFs, and video, extract a still or loop from footage, review spoken highlights, and export portrait excerpts. Hosted video generation is an optional paid integration in the B-roll panel. |
| Export | Queue FFmpeg renders, follow progress, and download finished MP4s. Independent workers can share the queue. |

Chat can place an existing cutaway. Original image generation and automatic portrait reframing are open items for the chat workflow. A portrait excerpt export uses a source range. Review it separately from the edited master.

## Run locally

Use Node.js 22, npm, MongoDB, and FFmpeg with FFprobe on your PATH. Local transcription also requires Python and the worker dependencies.

```sh
npm ci
```

Copy [the server environment example](apps/server/.env.example) to `apps/server/.env`. Set `MONGODB_URI` to a running MongoDB instance. For Gemini editing, set `GEMINI_API_KEY` and choose a model your key can access. Keep credentials on the server.

```sh
npm run build
npm run dev
```

Open **http://localhost:3000** and create an account. Vite proxies API requests to port 3001. To enable transcription, follow the [Python worker setup](apps/transcription-worker/README.md). A first transcription may need to download model weights.

| Setting | Purpose |
| --- | --- |
| `AGENTCUT_DATA_DIR` | Persistent directory for source media, analysis artifacts, and exports. Defaults to `~/.agentcut`. |
| `MAX_UPLOAD_SIZE_BYTES` | Per-file upload ceiling. Defaults to 2 GiB. |
| `GOOGLE_OAUTH_CLIENT_ID` | Google Identity Services web client ID. Register the exact browser origin in Google Cloud. |
| `APP_ORIGIN` | Exact public HTTPS origin for production write requests. |
| `FAL_KEY` | Enables paid hosted B-roll generation. Imported media and local frame/GIF creation work independently. |

## How an edit travels

```mermaid
flowchart LR
  Studio[React studio] --> API[Express API]
  API --> Planner[Gemini planner]
  Planner --> Review[Operations for review]
  Review --> Timeline[(Versioned timeline in MongoDB)]
  Timeline --> Worker[FFmpeg render worker]
  Media[(Source media and transcripts)] --> Worker
  Worker --> MP4[MP4 export]
```

The web editor and API share the same TypeScript timeline model in [packages/shared](packages/shared). Approvals bind to a plan hash and timeline revision. When another edit changes the revision, the stale plan must be reviewed again.

## Deployment

**Vercel** builds from the repository root. The [deployment configuration](vercel.json) serves the web bundle and routes same-origin API requests to a Node function. Set a production `MONGODB_URI`, a separate `MONGODB_DB_NAME`, and the deployment’s `APP_ORIGIN` to enable accounts, projects, and saved timelines. The API entry point reports its media-worker status at `/api/health`.

**Full media workflow.** The current media pipeline needs FFmpeg, Python, a long-running worker, and persistent media accessible by both API and worker. The Vercel function returns an explicit unavailable response for media-dependent routes until a durable media backend is connected. For a complete installation today, run the built server behind HTTPS with a persistent media mount and MongoDB backups.

```sh
npm run start -w @agentcut/server
```

The server starts one render dispatcher by default. For dedicated workers, set `AGENTCUT_EXTERNAL_RENDER_WORKERS=1` on the API and run `npm run render-worker -w @agentcut/server` on each worker with the same database and media directory. The authenticated project render timings endpoint reports p95 queue and processing times for up to 100 completed exports.

## Verification

```sh
npm run build
npm run typecheck
npm test -w @agentcut/shared
node --import tsx apps/web/src/test-agent-workflow.ts
npm run test:export -w @agentcut/server
```

The export acceptance suite starts a temporary MongoDB instance and two render workers. It exercises upload, approval, undo, image and GIF handling, caption and B-roll rendering, and downloaded MP4 streams. It requires `mongod`, `ffmpeg`, and `ffprobe` on PATH. The separate [live spoken-edit test](apps/server/tests/spoken-edit.mjs) also needs a configured Gemini account and local speech model.
