# AgentCut

**[▶ Live demo](https://agentcut.duckdns.org/#demo)** · [Open Studio](https://agentcut.duckdns.org/studio)

Try the sample edit without an account, or sign in to work with your own footage.

**Describe a video edit in plain English, review the proposed changes, then fine-tune the cut on a multi-track timeline.** AgentCut keeps the original media intact. The project stays editable after export.

[Editing tools](#editing-tools) · [Architecture](#architecture) · [API](#api-map) · [Local setup](#run-locally) · [Configuration](#environment-variables) · [Tests](#verification) · [Deployment](#deployment) · [Troubleshooting](#troubleshooting)

![AgentCut editor with the media library, video preview, AI sidebar and multi-track timeline](docs/screenshots/editor-workspace.png)

## From a recording to a first cut

> Tighten the opening of this startup pitch. Keep the speaker’s explanation of the problem, cut to the prototype while they describe the solution, and bring the speaker back for the reveal.

1. **Import** the recording and a prototype shot. Transcribe the dialogue and inspect the detected scenes.
2. **Review** the proposed cuts and B-roll placement in the AI sidebar. Check which source ranges would be used before approving the plan.
3. **Refine** the result. Trim the cutaway, change the caption style, or undo the edit. Lock the opening before asking for another revision.
4. **Export** an MP4 in the background. Reopen the project to make a different cut from the same source files.

The agent can combine operations supported by the editor. Shot selection depends on available footage, and proposed timing still needs editorial review.

<details>
<summary>Explore the project dashboard and interactive demo</summary>

![Project selection in AgentCut Studio](docs/screenshots/studio-dashboard.png)

![Interactive editing demo with framing and caption controls](docs/screenshots/demo.png)

</details>

## Editing tools

| Workspace | What you can do |
| --- | --- |
| Studio | Create a project, rename it and reopen saved work. Sign in with email and password or an optional Google account. |
| Source analysis | Extract dialogue, transcribe speech, find pauses and inspect scene boundaries. Use source timestamps to locate the take you want. |
| Timeline | Arrange video, audio and caption tracks. Trim or split clips, place B-roll over dialogue, change framing and undo or redo a change. |
| Captions | Correct cue text and timing, adjust [caption styling](packages/shared/src/timeline/caption-style.ts), and export SRT or WebVTT for a separate subtitle track. |
| Motion | Use editable callouts for a key idea, a number, a lower third, a product reveal or a keyword sequence. The [preset definitions](packages/shared/src/timeline/motion.ts) and [FFmpeg renderer](apps/server/src/services/render-motion.ts) describe the available controls. |
| Transitions | Choose a hard cut, dissolve, wipe, slide, dip to black or dip to white. Review the cut in context before rendering. |
| Music | Add a music track, adjust the mix and run beat detection. Trim and reposition the track to see how the [beat markers](packages/shared/src/timeline/beat-projection.ts) follow it. |
| Shorts | Generate candidate excerpts, review each sequence, revise its timeline and export it separately from the main project. |

### Three editing requests to try

These examples work best with a transcribed recording and at least one relevant cutaway. The proposed operations vary with the footage and the configured provider.

| Request | What to check before approval |
| --- | --- |
| “Tighten the first 15 seconds. Remove the repeated take and keep the complete explanation.” | Compare the transcript with the proposed source ranges. Listen across each cut for clipped syllables. |
| “Show the prototype when I mention the circuit board. Keep the original narration.” | Check the candidate shot, its crop and where it lands on the B-roll track. Replace the shot if the subject is wrong. |
| “Keep the opening and give me three vertical highlights from the rest.” | Check that the highlights make sense independently and that the speaker stays in frame. Review the protected opening before accepting changes. |

### What the agent can inspect

The [agent tools](apps/server/src/services/agent/tools) expose project context, timeline state, available assets, speech, silence, scenes, selected frames and music beats. The planner uses these signals to choose source ranges and propose operations. A request can be rejected or require more media when the available tools cannot produce the requested result.

For example, asking for a shot of a prototype works best when the project contains the actual prototype. [Stock search](apps/server/src/services/agent/auto-stock.ts) can supply illustrative footage, but cannot establish that a stock clip shows the speaker’s product. Check the source and license before publishing.

## Architecture

```mermaid
flowchart TD
    UI["React + Vite editor"] -->|Session and project requests| API["Express API"]
    API -->|Signed part URLs| UI
    UI -->|Direct multipart upload| S3["Private S3-compatible storage"]
    API -->|Projects, revisions and jobs| DB[(MongoDB)]
    API -->|Queue jobs| Q["Redis + BullMQ"]
    Q --> Analysis["Media analysis"]
    Q --> Agent["Edit requests and first cuts"]
    Q --> Render["Render worker"]
    Analysis --> Python["Python / faster-whisper / librosa"]
    Agent --> Gemini["Gemini"]
    Agent --> Validation["Shared timeline validation"]
    Render --> FFmpeg["FFmpeg"]
    FFmpeg -->|Rendered media via worker| S3
    API -->|WebSocket progress| UI
```

The diagram shows responsibilities. In the [single-host configuration](deploy/compose.yaml), the Node process starts the queue consumers and invokes media tools locally. A separate machine for each box is unnecessary.

| Location | Responsibility |
| --- | --- |
| [apps/web](apps/web) | React and TypeScript interface, source monitor, agent sidebar, timeline and preview |
| [apps/server](apps/server) | Express endpoints, account sessions, storage access, job dispatch and rendering |
| [packages/shared](packages/shared) | Types, validation, editing operations, history and render planning shared by the browser and API |
| [apps/transcription-worker](apps/transcription-worker) | Python speech transcription and beat analysis |
| [deploy](deploy) | Container image, private beta configuration, Caddy reverse proxy and isolated smoke test |
| [docs](docs) | Screenshots, release checks and development notes |

### Why the original stays intact

A [clip](packages/shared/src/timeline/types.ts) is a reference to an asset and a time range. For example, this clip takes three seconds of footage from a longer recording and places it over the introduction.

```json
{
  "id": "clip-prototype",
  "assetId": "prototype-recording",
  "trackId": "video-broll",
  "sourceStart": 12,
  "sourceEnd": 15,
  "timelineStart": 4
}
```

At normal speed, the viewer sees source seconds 12–15 at timeline seconds 4–7. Moving the clip to second 6 changes only `timelineStart`. Shortening the shot by one second changes `sourceEnd` to 14. Neither edit rewrites the recording. The example shows one clip, not a complete API request.

### From a prompt to an approved change

```mermaid
sequenceDiagram
    actor Creator
    participant Editor
    participant API
    participant Planner
    Creator->>Editor: Describe the change
    Editor->>API: Submit project edit request
    API->>Planner: Queue request with project context
    Planner->>Planner: Inspect footage and validate proposed operations
    Planner-->>Editor: Return proposal through the API
    alt Creator approves
        Creator->>Editor: Approve proposal
        Editor->>API: Submit approval
        API-->>Editor: Updated timeline
        Creator->>Editor: Refine or undo
    else Creator rejects
        Creator->>Editor: Reject proposal
        Editor->>API: Record rejection
    end
```

Importing a file, requesting a first cut and rendering an export are distinct actions. To reproduce the approval flow, submit a change through the sidebar and inspect the proposed operations before accepting it.

### How an edit works

The timeline is the shared representation for manual edits, AI proposals and export. Gemini proposes structured operations. The server validates them before execution, and the editor records applied changes in the project history.

| Stage | Implementation | Where to look |
| --- | --- | --- |
| Ingest | The browser uploads media in resumable parts using signed URLs. Private object storage holds the original files. | [Upload client](apps/web/src/api/media.ts) · [S3 adapter](apps/server/src/services/object-storage.service.ts) |
| Analyze | FFmpeg and a Python worker extract audio, locate scenes and transcribe speech. Beat analysis can guide cutaway timing. | [Transcription](apps/transcription-worker/worker.py) · [Beat detection](apps/transcription-worker/beat_analysis.py) |
| Plan | The planner considers transcript timing, source footage and locked ranges. Unsupported operations are checked against the editor’s capabilities. | [Creative planner](apps/server/src/services/agent/creative-planner.service.ts) · [Validation](apps/server/src/services/agent/plan-validator.ts) |
| Edit | React displays clips, captions, motion graphics and audio layers. Shared TypeScript code applies operations and tracks undo and redo. | [Timeline UI](apps/web/src/components/timeline/TimelineEditor.tsx) · [Execution](packages/shared/src/timeline/execution.ts) · [History](packages/shared/src/timeline/history.ts) |
| Render | Express queues work with BullMQ and Redis. FFmpeg renders the timeline while the browser receives progress over WebSockets. | [Queues](apps/server/src/queues/bullmq.service.ts) · [Render pipeline](apps/server/src/services/render-pipeline.service.ts) |

**One design decision worth inspecting** is what happens when the music analysis is unreliable. The planner preserves the proposed shot timing instead of snapping clips to uncertain beats. The [planner tests](apps/server/src/services/agent/creative-planner.test.ts) also cover overlapping shots and preserving locked frames, effects and audio across revisions.

### Background jobs and progress

The [queue service](apps/server/src/queues/bullmq.service.ts) separates four kinds of work. A successful enqueue means the job was accepted. Check its status before assuming a result is available.

| Queue | Work |
| --- | --- |
| `agentcut-media-analysis` | Process media analysis tasks outside the upload request |
| `agentcut-first-cut` | Coordinate first-cut preparation for a project |
| `agentcut-agent` | Process an editing request and produce a result or proposal |
| `agentcut-render` | Render a timeline with FFmpeg and make the output available for download |

[WebSocket events](apps/server/src/services/websocket.service.ts) carry progress to the editor. The project endpoints also expose job state so a user can check an existing request after reopening a project.

## API map

Project routes below are relative to `/api/projects/:projectId`. Use an authenticated session for the account that owns the project. The links point to the route handlers for payload and error details.

| Method | Path | Purpose |
| --- | --- | --- |
| GET / PUT | [`/timeline`](apps/server/src/routes/timeline.routes.ts) | Load or save the editable sequence |
| GET | [`/timeline/versions`](apps/server/src/routes/version.routes.ts) | Inspect saved versions |
| POST | [`/agent/first-cut`](apps/server/src/routes/agent.routes.ts) | Request a first cut |
| GET | `/agent/first-cut/latest` | Retrieve the latest first-cut job |
| POST | `/agent/requests` | Submit a natural-language instruction |
| GET | `/agent/requests/:requestId` | Read status or inspect the proposed edit |
| POST | `/agent/requests/:requestId/approve` or `/reject` on the same request | Resolve an approval decision |
| POST | [`/shorts/generate`](apps/server/src/routes/short.routes.ts) | Generate short-form candidates |
| PUT | `/shorts/:shortId` | Save an edited short |
| POST | [`/render/jobs`](apps/server/src/routes/render.routes.ts) | Queue an export |
| GET | `/render/jobs/:jobId/download` | Download a completed render |
| POST | `/render/jobs/:jobId/cancel` | Request cancellation |
| GET | `/render/timings` | Inspect recorded render timings |

## Run locally

Choose **Docker verification** for an isolated infrastructure check or **interactive development** to edit media in a browser. Both paths start at the repository root.

```bash
git clone https://github.com/Aadarsh-Sharma-7197/AgentCut.git
cd AgentCut
```

### Docker verification

With Docker Compose and Bash installed, run the [smoke test](deploy/smoke.sh). No AWS account or Gemini key is required.

```bash
sh deploy/smoke.sh
```

The script builds the Linux image, validates Caddy and starts temporary MongoDB, Redis and S3Mock services. It checks `/studio`, `/health` and `/ready`, then writes, reads and deletes a test object. The temporary stack and volumes are removed on exit. This test does not exercise a real browser upload or leave a running editor.

### Interactive development

| Dependency | Recommended setup |
| --- | --- |
| Node.js and npm | Node 22 and npm 10. Install from the root to link all npm workspaces. |
| MongoDB | A dedicated local development database or an isolated Atlas database |
| Redis | Redis 7 for BullMQ jobs and progress events |
| Object storage | A private S3-compatible bucket reachable by the API and browser |
| FFmpeg and FFprobe | Available on PATH with H.264, AAC, subtitles, drawtext, overlay and tile support |
| Python | Python 3.11 for local speech and beat analysis |
| Gemini | Optional for manual editing. A provider key and an available model are needed for Gemini requests. |

#### 1. Install the workspaces

```bash
npm ci
npm run build -w @agentcut/shared
cp apps/server/.env.example apps/server/.env
```

On Windows PowerShell, use `Copy-Item apps/server/.env.example apps/server/.env` for the copy step. Keep existing credentials if you already have a configured file.

#### 2. Start the data services

If MongoDB and Redis are already available, point the server at them. Otherwise these Docker commands start disposable development services bound to loopback with named data volumes.

```bash
docker run -d --name agentcut-dev-mongo -p 127.0.0.1:27017:27017 -v agentcut-dev-db:/data/db mongo:7
docker run -d --name agentcut-dev-redis -p 127.0.0.1:6379:6379 -v agentcut-dev-queue:/data redis:7-alpine redis-server --appendonly yes
```

On later runs use `docker start agentcut-dev-mongo agentcut-dev-redis`. Stop them with `docker stop agentcut-dev-mongo agentcut-dev-redis`.

The root [development Compose file](docker-compose.yml) offers Redis and MinIO if the referenced images are available. It does not start MongoDB. Avoid starting both Redis configurations on port 6379. For a provider-independent local check, use the Docker verification path above.

#### 3. Configure browser uploads

Create a dedicated development bucket. For a local S3 emulator, set its browser-reachable endpoint and matching credentials. For AWS, use the credential chain settings below. The server checks bucket access during readiness.

The following S3 console CORS example allows the local Vite origin. Replace it with the exact HTTPS origin for a production bucket. Keep public access blocked.

```json
[
  {
    "AllowedOrigins": ["http://localhost:3000"],
    "AllowedMethods": ["GET", "PUT", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag", "Content-Length", "Content-Range", "Accept-Ranges"],
    "MaxAgeSeconds": 3600
  }
]
```

The browser reads the ETag returned for each uploaded part. A successful API health check alone cannot verify that the browser can read this header. If Vite chooses another port, update the allowed origin to match.

#### 4. Set up speech and beat analysis

Run from the repository root on Linux or macOS.

```bash
python3 -m venv apps/transcription-worker/.venv
apps/transcription-worker/.venv/bin/python -m pip install -r apps/transcription-worker/requirements.txt -r apps/transcription-worker/requirements-beats.txt
```

On Windows PowerShell use the following commands.

```powershell
py -3.11 -m venv apps/transcription-worker/.venv
.\apps\transcription-worker\.venv\Scripts\python.exe -m pip install -r apps/transcription-worker/requirements.txt -r apps/transcription-worker/requirements-beats.txt
```

The Node server starts the [Python worker](apps/transcription-worker/README.md) and exchanges JSON messages over standard input and output. Allow time and disk space for speech model downloads on first use.

#### 5. Start the editor

After configuring [environment variables](#environment-variables), start the workspaces.

```bash
npm run dev
```

Open [Studio](http://localhost:3000/studio), create a development account and import a short recording. Vite proxies `/api` and `/ws` to port 3001. Check [API readiness](http://localhost:3001/ready) if imports fail. Rebuild the shared workspace after changing its exported types or runtime code.

## Environment variables

Edit [apps/server/.env](apps/server/.env.example) locally. The checked-in file is a template. Replace the placeholder Gemini key or clear it when working without AI. Keep private keys out of browser environment variables, screenshots and commits.

| Variable | Purpose |
| --- | --- |
| `PORT` | API port. The Vite proxy expects 3001. |
| `MONGODB_URI`, `MONGODB_DB_NAME` | MongoDB connection and database name. Use a separate database for automated tests. |
| `REDIS_URL` | Redis connection for background queues and events |
| `AGENTCUT_DATA_DIR` | Writable local workspace for processing media. The example uses `~/.agentcut`. |
| `MAX_UPLOAD_SIZE_BYTES` | Per-file ceiling. The local example sets 2 GiB and the beta Compose file sets 512 MiB. |
| `S3_BUCKET`, `S3_REGION` | Existing bucket and its region |
| `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE` | Custom endpoint and addressing mode for local S3-compatible services |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Explicit credentials for the development storage service |
| `S3_USE_AWS_CREDENTIAL_CHAIN` | Set to `1` for AWS role credentials. Remove the endpoint and both explicit key variables and set path style to `false`. |
| `RENDER_WORKER_CONCURRENCY` | Simultaneous render jobs per worker. Start with one and measure memory use. |
| `GEMINI_API_KEY` | Server-side Gemini access. Required for model-backed planning. |
| `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` | Primary and fallback model IDs available to the configured project |
| `GEMINI_TIMEOUT_MS`, `GEMINI_MAX_OUTPUT_TOKENS` | Model request timeout and response size limits. See [provider configuration](apps/server/src/config/gemini.config.ts). |
| `GOOGLE_OAUTH_CLIENT_ID` | Web client ID for optional Google sign-in |
| `PEXELS_API_KEY` | Optional Pexels video search. The [Commons connector](apps/server/src/services/commons.ts) provides another source. |
| `FAL_KEY` | Optional hosted media generation. Provider charges may apply. |
| `APP_ORIGIN` | Production HTTPS origin without a path or trailing slash |

### Authentication and external services

- **Email and password.** The [authentication routes](apps/server/src/routes/auth.routes.ts) issue session cookies. Project routes check account ownership.
- **Google sign-in.** Register the exact website origin in the web client’s authorized JavaScript origins. The [browser component](apps/web/src/components/GoogleSignIn.tsx) receives a credential through a callback. The server verifies the token audience, nonce and email. This flow uses the client ID only.
- **Gemini.** Verify model availability with a small request before testing real footage. The [provider](apps/server/src/services/agent/gemini/gemini-provider.ts) splits the available time between distinct models and retries the fallback on timeout or HTTP 503. Identical model IDs use the full budget for one attempt. A quota error needs separate handling.
- **Media privacy.** Local transcription runs in Python. Model requests may include project text or selected frames. Use footage you have permission to process and review provider terms before working with confidential recordings.

## Verification

### Run the core checks

With dependencies installed, build the three workspaces and run the shared timeline and focused server tests.

```bash
npm run build -w @agentcut/shared -w @agentcut/server -w @agentcut/web
npm test -w @agentcut/shared
node --import tsx --test apps/server/src/services/agent/creative-planner.test.ts apps/server/src/services/readiness.test.ts
```

| Additional check | What it exercises |
| --- | --- |
| `npm run typecheck` | TypeScript project checks through Turborepo |
| `npm test -w @agentcut/web` | Browser-facing timeline fixture and agent workflow with disposable services |
| `node --import tsx apps/server/tests/stock.mjs` | Stock search and import behavior |
| `npm test -w @agentcut/server` | Backend workflows. Requires isolated MongoDB, a temporary data directory and port 3999. Clear provider keys before running. |
| `npm run test:export -w @agentcut/server` | [Export acceptance checks](apps/server/tests/export-acceptance.mjs) |

Read the [release checklist](docs/release-checks.md) before integration tests. Never point verification suites at production accounts, media or databases.

### Reproduce a complete editing session

1. Use a short recording with one repeated sentence and a separate five-second cutaway. Keep a copy of the original for comparison.
2. Import both files. Verify the recording plays and the transcript contains the repeated phrase.
3. Ask the agent to remove one repetition. Reject the first proposal and confirm the sequence is unchanged.
4. Request the edit again, approve it, and manually place the cutaway over the remaining sentence.
5. Add a caption and a number reveal. Undo and redo the last change, save a version and reload the project.
6. Export the timeline. Compare the first frame, cutaway boundaries, caption timing, audio continuity and final frame against the preview.
7. Reopen the same project and move the cutaway. Confirm the original media is still available and the exported file remains a separate result.

## Deployment

The [private beta guide](deploy/README.md) describes a single Linux host with Docker Compose, Caddy, MongoDB, Redis and private S3 storage. The [Dockerfile](deploy/Dockerfile) builds the workspaces and packages Node.js, FFmpeg and the Python worker. Caddy terminates HTTPS and forwards requests to the app. The data services have no published host ports.

### Deploy from source

Prepare a DNS hostname, a private bucket, a compatible instance role and an allowed reviewer IP. Follow the guide for bucket CORS, permissions and network settings. From a fresh checkout, create the deployment configuration once.

```bash
cp deploy/beta.env.example deploy/beta.env
chmod 600 deploy/beta.env
```

Set `DOMAIN` to the bare hostname, `REVIEWER_IP` to the reviewer’s public IP, and `S3_BUCKET` and `S3_REGION` to the target storage location. The default [Caddyfile](deploy/Caddyfile) returns HTTP 403 to other addresses. Use a dedicated test account for the first upload.

The supplied Compose file forwards `GEMINI_API_KEY`. To configure custom model IDs or Google sign-in, also forward these values under `services.app.environment` in your deployment configuration and set them in `deploy/beta.env`.

```yaml
      GEMINI_MODEL: ${GEMINI_MODEL:?Set GEMINI_MODEL}
      GEMINI_FALLBACK_MODEL: ${GEMINI_FALLBACK_MODEL:?Set GEMINI_FALLBACK_MODEL}
      GOOGLE_OAUTH_CLIENT_ID: ${GOOGLE_OAUTH_CLIENT_ID:-}
```

Omit the model lines if you want the server defaults. Run the startup script after configuring the host.

```bash
sh deploy/start.sh
```

### Deploy a prebuilt image on a small host

Build on a development machine matching the target architecture. For an x86-64 EC2 instance, run the following from the repository root.

```bash
docker build --platform linux/amd64 -f deploy/Dockerfile -t agentcut:local .
docker save -o agentcut-image.tar agentcut:local
```

Transfer the archive and tracked `deploy/` files to the server over SSH. Keep local secrets and media out of the transfer. Prepare `deploy/beta.env` on the server as above. Run these commands from the directory containing the archive and `deploy/`.

```bash
docker load -i agentcut-image.tar
cd deploy
docker compose --env-file beta.env -f compose.yaml config -q
docker compose --env-file beta.env -f compose.yaml up -d --no-build --wait --wait-timeout 180
docker compose --env-file beta.env -f compose.yaml ps
```

The `--no-build` flag uses the loaded image. The source startup script would rebuild it. Back up MongoDB and local media before replacing the host. Keep the image archive out of Git.

## Troubleshooting

| Symptom | First check |
| --- | --- |
| The homepage opens but uploads fail | Check `/ready`, then inspect the browser’s S3 OPTIONS and PUT responses. Confirm the bucket region, allowed origin and exposed ETag. |
| `/health` works but `/ready` returns 503 | Check MongoDB, Redis, bucket access, writable storage and FFmpeg capabilities. See the [readiness probe](apps/server/src/services/readiness.ts). |
| Google sign-in is unavailable | Confirm the client ID reaches the app container, the registered origin matches the site and the browser accepts session cookies. |
| AI requests time out | Check model access, response latency and the configured budget. A successful model listing does not prove generation quota. |
| Speech or beat analysis fails | Verify the worker virtual environment, Python dependencies, model cache permissions and available memory. |
| Export appears stuck | Inspect the render job status, worker logs, available disk and memory. Check that an external render worker is running if embedded rendering is disabled. |
| The site returns 403 from a second device | Check the reviewer IP in the Caddy configuration before changing firewall or application settings. |

### Current limits

The single-host deployment is intended for controlled testing. One simultaneous render limits CPU pressure but also creates a queue during bursts. Measure queue delay, render duration and memory on representative footage before increasing concurrency. Multi-hour indexing, horizontal scaling and sustained public traffic need separate benchmarks. Review signup controls, per-account quotas, backup recovery and media retention before opening the service to unrestricted use.
