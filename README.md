# AgentCut

**AgentCut** is an AI-native, non-destructive video editor where you direct edits in plain English, inspect every proposed change on a diff card before it touches your sequence, and refine the resulting timeline by hand.

![AgentCut Landing Page](docs/screenshots/landing.png)

---

## Table of Contents

- [Screenshots](#screenshots)
- [Features](#features)
- [Architecture](#architecture)
- [Full Setup Guide](#full-setup-guide)
  - [1. Prerequisites](#1-prerequisites)
  - [2. Clone & Install Dependencies](#2-clone--install-dependencies)
  - [3. Configure Environment Variables](#3-configure-environment-variables)
  - [4. Set Up the Python Transcription Worker](#4-set-up-the-python-transcription-worker)
  - [5. Build & Run Locally](#5-build--run-locally)
- [Production & Deployment](#production--deployment)
  - [Single-Server Hosting (Full Media & Rendering)](#single-server-hosting-full-media--rendering)
  - [Vercel Multi-Service Deployment (Preview / Auth & Timelines)](#vercel-multi-service-deployment-preview--auth--timelines)
- [Verification & Tests](#verification--tests)
- [Repository Layout](#repository-layout)

---

## Screenshots

### Interactive Cut Demo
Try pause trimming, 16:9 / 9:16 framing, and caption timing right from the landing page.

![AgentCut Interactive Demo](docs/screenshots/demo.png)

### Studio Dashboard
Manage projects with search, sorting, creation, renaming, and cleanup under authenticated studio accounts.

![AgentCut Studio Dashboard](docs/screenshots/studio-dashboard.png)

### Editing Studio & Edit Agent
Synchronized program monitor, multi-track timeline, media bin, and the human-in-the-loop **Edit agent** panel.

![AgentCut Editing Workspace](docs/screenshots/editor-workspace.png)

---

## Features

### 1. Accounts & Project Workspace
- **Studio Authentication:** Email/password signup & sign-in (`/signup`, `/signin`) with `scrypt` password hashing, `httpOnly` session cookies (`SameSite=Lax`), IP-based rate limiting, and optional **Continue with Google** (Google Identity Services).
- **Project Library (`/studio`):** Create, open, rename, search, sort (`Recently edited` / `Project name`), and delete projects with full MongoDB and disk cleanup.

### 2. Media Ingestion & Source Intelligence
- **Resumable & Standard Uploads:** Upload video, audio, and image/GIF assets (`.mp4`, `.mov`, `.mkv`, `.webm`, `.avi`, `.m4v`, `.mp3`, `.wav`, `.m4a`, `.aac`, `.ogg`, `.flac`, `.png`, `.jpg`, `.jpeg`, `.gif`) with extension checks, path-traversal defense, FFprobe metadata inspection, and HTTP `206 Partial Content` streaming.
- **Speech Transcription:** Managed local Python worker running [`faster-whisper`](https://github.com/SYSTRAN/faster-whisper) (`CTranslate2`) for word-level timestamps and multilingual transcription (`small` / `base` models, CUDA or CPU).
- **Silence & Scene Detection:** FFmpeg/FFprobe-backed pause interval detection and scene cut indexing with frame previews.
- **Repeated Takes & Speaker Channels:** Detect repeated spoken takes (`Keep the first complete take`), label split-channel interview microphones, shortlist spoken highlights, and search across project transcripts, silences, and scenes.

### 3. Non-Destructive Multi-Track Timeline Editor
- **Program Monitor:** Synchronized video/audio preview with Play/Pause, scrubbing, frame stepping (`-1f` / `+1f`), and gap detection.
- **Multi-Track Editing:** Add, rename, reorder, enable/mute, and delete `Video`, `Audio`, and `Caption` tracks.
- **Clip Operations:** Split at playhead, left/right trim, drag/move across tracks, duplicate, and delete—all preserving original source media untouched.
- **Finishing Tools & Effects:**
  - **Sequence & Clip Effects:** `Black & white`, `Slow push-in`, `Dip to black`, and `Floating captions`.
  - **Cut Transitions & Cutaways:** Place imported images, GIFs, or video cutaways over dialogue, or extract stills and short loops directly from footage.
  - **Audio Mixer:** Balance dialogue and music bed levels, configure fade-in/fade-out, and auto-duck music under transcribed speech segments.
  - **Caption Studio:** Customize captions per cue, time range, or entire sequence (font, word-highlight color, outline, placement, and entrance animation).
  - **Shorts & B-Roll:** Review spoken highlight excerpts for portrait export, or optionally generate B-roll via hosted video generation (`FAL_KEY`).
- **History & Versioning:**
  - Full client-side **Undo / Redo** stack with redo-branch invalidation and a coalesced save queue (`TimelineSaveQueue`).
  - Explicit **Saved versions** snapshots with one-click revision restore.

### 4. Human-Controlled AI Edit Agent
- **Read-Only Planning Context:** Gemini gathers project context exclusively through read-only tools (`get_project_context`, `list_project_assets`, `get_timeline`, `search_speech`, `search_silence`, `search_scenes`). The LLM has **zero** direct mutation or shell execution tools.
- **11 Supported Timeline Operations:**
  - `split_clip`, `trim_clip`, `move_clip`, `delete_clip`, `remove_silence`
  - `add_music_bed`, `set_audio_mix`, `set_clip_effects`, `edit_caption`, `add_broll_overlay`, `add_floating_captions`
- **Plan Review & Execution Safety:**
  - Inspect structured operation diffs, warnings, assumptions, and source evidence before clicking **Approve** or **Reject**.
  - Plans are cryptographically bound on the server via **canonical SHA-256 plan hashing** (`planHash`) and **Compare-And-Swap (CAS)** `revision` checks—stale or tampered plans are rejected rather than corrupting edits.
  - Durable **execution receipts** and startup crash reconciliation prevent partial or duplicate execution.
  - Applied agent plans sync into editor history as a single undoable step.

### 5. FFmpeg Render Pipeline & MP4 Export
- Asynchronous render job queue with progress polling, job cancellation, and MP4 download.
- Supports burning in captions, sequence effects, transitions, audio mixes, cutaways, and portrait excerpts.
- Supports scaling to dedicated external render workers sharing MongoDB and persistent media storage.

---

## Architecture

```mermaid
flowchart LR
  Studio[React + Vite Studio] --> API[Express API]
  API --> Planner[Gemini Planner + Read-Only Tools]
  Planner --> Review[Plan Hash + Diff Review]
  Review -->|User Approves| Engine[Shared Pure Execution Engine]
  Engine -->|CAS Revision Commit| Timeline[(MongoDB Timeline & Receipts)]
  Timeline --> Worker[FFmpeg Render Worker]
  Media[(Source Media, Audio & Whisper Transcripts)] --> Worker
  Worker --> MP4[MP4 Export]
```

AgentCut is organized as an npm workspaces + Turborepo monorepo:

- `packages/shared` (`@agentcut/shared`) — Timeline data model, immutable operations, validation, deterministic `executeEditingPlan` engine, history stack, render plan builder, and shared TypeScript types.
- `apps/server` (`@agentcut/server`) — Express REST API, auth/sessions, Multer uploads, FFmpeg/FFprobe media pipelines, AI agent orchestrator & CAS execution, render queue, and standalone render worker.
- `apps/web` (`@agentcut/web`) — React 18 + Vite 6 frontend studio.
- `apps/transcription-worker` — Python `faster-whisper` IPC worker (and WSGI handler for Vercel).

---

## Full Setup Guide

### 1. Prerequisites

Install the following before setting up the repository:

| Dependency | Version / Notes |
| --- | --- |
| **Node.js** | v20+ recommended (v22.14+ tested) |
| **npm** | v10+ |
| **MongoDB** | Local `mongod` (v7+) or a [MongoDB Atlas](https://www.mongodb.com/atlas) cluster |
| **FFmpeg & FFprobe** | Must be installed and available on `PATH` (or configured via `FFPROBE_PATH` / `FFMPEG_PATH`) |
| **Python** *(optional, for local transcription)* | Python 3.10+ (3.10–3.12 tested) |
| **Google Gemini API Key** *(optional, for AI Edit Agent)* | From Google AI Studio |

Verify Node, npm, and FFmpeg are installed:

```powershell
node -v
npm -v
ffmpeg -version
ffprobe -version
```

---

### 2. Clone & Install Dependencies

```powershell
git clone https://github.com/Aadarsh-Sharma-7197/AgentCut.git
cd AgentCut
npm ci
```

*(You can also use `npm install` if modifying dependencies.)*

---

### 3. Configure Environment Variables

Copy the server environment template to `apps/server/.env`:

```powershell
Copy-Item apps/server/.env.example apps/server/.env
```

*(On macOS/Linux: `cp apps/server/.env.example apps/server/.env`)*

Edit `apps/server/.env`:

```env
PORT=3001
MONGODB_URI=mongodb://localhost:27017/agentcut
MONGODB_DB_NAME=agentcut

# Storage & Media Configuration
AGENTCUT_DATA_DIR=~/.agentcut
MAX_UPLOAD_SIZE_BYTES=2147483648
FFPROBE_PATH=ffprobe

# Google Gemini LLM Configuration
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash

# Optional: Google Identity Services (Continue with Google)
GOOGLE_OAUTH_CLIENT_ID=

# Optional: Paid B-roll generation (fal MiniMax H3 Max)
FAL_KEY=
```

#### Environment Variables Reference

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `PORT` | No | `3001` | Port for the Express API server. |
| `MONGODB_URI` | **Yes** | — | MongoDB connection string (local or MongoDB Atlas). |
| `MONGODB_DB_NAME` | No | `agentcut` | MongoDB database name. |
| `AGENTCUT_DATA_DIR` | No | `~/.agentcut` | Persistent directory for uploaded media, analysis artifacts, and MP4 exports. |
| `MAX_UPLOAD_SIZE_BYTES` | No | `2147483648` | Max file upload size in bytes (defaults to 2 GiB). |
| `FFPROBE_PATH` | No | `ffprobe` | Path to `ffprobe` executable (auto-checks Windows WinGet default or `PATH`). |
| `FFMPEG_PATH` | No | `ffmpeg` | Path to `ffmpeg` executable (auto-checks Windows WinGet default or `PATH`). |
| `GEMINI_API_KEY` | For AI Agent | — | API key for Google Gemini plan generation. Keep server-side only. |
| `GEMINI_MODEL` | No | `gemini-3.8-flash` | Gemini model ID (set e.g. `gemini-2.5-flash` depending on your key's model access). |
| `GEMINI_FALLBACK_MODEL` | No | — | Optional fallback Gemini model name. |
| `GOOGLE_OAUTH_CLIENT_ID` | No | — | Web Client ID for **Continue with Google**. Register exact browser origin in Google Cloud Console. |
| `FAL_KEY` | No | — | Enables paid hosted B-roll video generation via fal.ai (`minimax/h3-max/text-to-video`). |
| `APP_ORIGIN` | Prod only | — | Exact public HTTPS origin without a trailing slash (e.g. `https://agentcut.example.com`) for CSRF checks. |
| `AGENTCUT_EXTERNAL_RENDER_WORKERS` | No | unset | Set to `1` to disable the in-process render dispatcher when running dedicated `render-worker` processes. |

---

### 4. Set Up the Python Transcription Worker

Local speech-to-text uses `faster-whisper` inside a dedicated Python virtual environment (see [apps/transcription-worker/README.md](apps/transcription-worker/README.md) for GPU/CUDA tuning):

**Windows (PowerShell):**

```powershell
cd apps/transcription-worker
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
pip install -r requirements.txt
cd ..\..
```

**macOS / Linux:**

```sh
cd apps/transcription-worker
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
pip install -r requirements.txt
cd ../..
```

> **Note:** On the first transcription run, `faster-whisper` downloads the `small` or `base` Whisper weights locally. If you have an NVIDIA GPU with 4 GB+ VRAM (e.g. GTX 1650), the worker automatically uses `int8_float16` on CUDA when available.

---

### 5. Build & Run Locally

Build the shared TypeScript package (and verify all workspaces compile), then start both frontend and backend in development mode from the repository root:

```powershell
npm run build
npm run dev
```

Or run them in two separate terminals from the repository root:

```powershell
# Terminal 1 — Express Backend (port 3001)
npm run dev --workspace=@agentcut/server

# Terminal 2 — React/Vite Frontend (port 3000, proxies /api -> localhost:3001)
npm run dev --workspace=@agentcut/web
```

Open **http://localhost:3000** in your browser:
1. Click **Create account** (`/signup`) or **Sign in** (`/signin`).
2. Create a project in `/studio`.
3. Click **+ Import footage** to upload a video — AgentCut automatically inspects the media and assembles an initial timeline track.
4. Transcribe in **Source tools**, direct edits in **Edit agent**, fine-tune on the timeline, and click **Export MP4**.

> **Tip:** Whenever you modify files in `packages/shared/src`, run `npm run build --workspace=@agentcut/shared` so `packages/shared/dist` stays up to date for both the server and web app.

---

## Production & Deployment

### Single-Server Hosting (Full Media & Rendering)

For a full production deployment where **uploads, FFprobe/FFmpeg rendering, Python Whisper transcription, and AI agent execution** all run:

1. Host on a Linux VM or container (e.g. Docker / VPS / Railway / Render Paid Disk) with `ffmpeg`, `ffprobe`, Python, and a persistent disk mounted at `AGENTCUT_DATA_DIR`.
2. Build everything from the repository root:
   ```sh
   npm ci
   npm run build
   ```
3. Configure production environment variables:
   - `NODE_ENV=production` (enables `Secure` session cookies over HTTPS)
   - `APP_ORIGIN=https://your-domain.com` (exact HTTPS origin, no trailing slash)
   - `MONGODB_URI`, `MONGODB_DB_NAME`, `AGENTCUT_DATA_DIR`, `GEMINI_API_KEY`, etc.
4. Start the unified Express server (which serves both `/api/*` and the compiled `apps/web/dist` bundle):
   ```sh
   npm run start -w @agentcut/server
   ```
5. *(Optional)* Scale rendering horizontally by setting `AGENTCUT_EXTERNAL_RENDER_WORKERS=1` on the API server and running dedicated worker processes against the same MongoDB & media volume:
   ```sh
   npm run render-worker -w @agentcut/server
   ```

---

### Vercel Multi-Service Deployment (Preview / Auth & Timelines)

The repository includes a **Vercel Services** (Beta) configuration in [vercel.json](vercel.json) (`web`, `server` via [apps/server/src/vercel.ts](apps/server/src/vercel.ts), and private `transcription-worker` via [apps/transcription-worker/index.py](apps/transcription-worker/index.py)):

- **What runs on Vercel:** Landing page, signup/signin/Google OAuth, project CRUD, timeline save/load, and `/api/health`.
- **What is disabled on Vercel:** Because Vercel Functions do not have persistent local disk storage or desktop FFmpeg binaries, [apps/server/src/vercel.ts](apps/server/src/vercel.ts) returns `503 Media processing is unavailable on this deployment.` for `/media`, `/render`, `/generate-broll`, `/intelligence`, and `/agent` routes.
- **Required Vercel Env Vars:** `MONGODB_URI`, `MONGODB_DB_NAME`, `NODE_ENV=production`, `APP_ORIGIN=https://<your-vercel-domain>`, and optionally `GOOGLE_OAUTH_CLIENT_ID` (with your Vercel origin registered in Google Cloud Authorized JavaScript origins). Ensure MongoDB Atlas Network Access allows connections from Vercel.

---

## Verification & Tests

Run typechecks, unit tests, and end-to-end verification suites from the repository root:

```powershell
# Typecheck all workspaces
npm run typecheck

# Build all workspaces
npm run build

# Shared timeline model, validators, and pure execution engine tests
npm test --workspace=@agentcut/shared

# Server API, auth, media, render, and agent approval/CAS/recovery tests (requires MongoDB + FFprobe/FFmpeg)
npm test --workspace=@agentcut/server

# Web UI calculations, save queue, and approval workflow tests
npm test --workspace=@agentcut/web

# Full isolated export acceptance test (requires mongod, ffmpeg, ffprobe on PATH)
npm run test:export -w @agentcut/server
```

---

## Repository Layout

```text
AgentCut/
├── apps/
│   ├── server/                 # Express API, media pipelines, Gemini planner, CAS execution, render worker
│   ├── web/                    # React + Vite studio UI, timeline editor, monitor, agent review cards
│   └── transcription-worker/   # Python faster-whisper JSONL IPC & Vercel WSGI worker
├── packages/
│   └── shared/                 # Pure TypeScript timeline model, operations, execution engine, render & agent types
├── docs/
│   └── screenshots/            # Application screenshots used in documentation
├── project_context.md          # Architectural principles & product scope
├── turbo.json                  # Turborepo task pipeline
└── vercel.json                 # Vercel Services deployment configuration
```
