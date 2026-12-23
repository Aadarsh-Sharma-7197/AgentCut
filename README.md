# AgentCut

**Describe a video edit in plain English, review the proposed changes, then fine-tune the cut on a multi-track timeline.** AgentCut keeps the original media intact. The project stays editable after export.

[Current editor source](https://github.com/Aadarsh-Sharma-7197/AgentCut/tree/codex/agentcut-first-cut) · [Run locally](#run-locally) · [Planner tests](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/apps/server/src/services/agent/creative-planner.test.ts) · [Deployment guide](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/deploy/README.md)

![AgentCut editor with the media library, video preview, AI sidebar and multi-track timeline](https://raw.githubusercontent.com/Aadarsh-Sharma-7197/AgentCut/382453f532a0b5e16bf22238e9b486c26e11b5d4/docs/screenshots/editor-workspace.png)

## From a recording to a first cut

> Tighten the opening of this startup pitch. Keep the speaker’s explanation of the problem, cut to the prototype while they describe the solution, and bring the speaker back for the reveal.

1. **Import** the recording and a prototype shot. Transcribe the dialogue and inspect the detected scenes.
2. **Review** the proposed cuts and B-roll placement in the AI sidebar. Check which source ranges would be used before approving the plan.
3. **Refine** the result. Trim the cutaway, change the caption style, or undo the edit. Lock the opening before asking for another revision.
4. **Export** an MP4 in the background. Reopen the project to make a different cut from the same source files.

The agent can combine operations supported by the editor. Shot selection depends on available footage, and proposed timing still needs editorial review.

<details>
<summary>Explore the project dashboard and interactive demo</summary>

![Project selection in AgentCut Studio](https://raw.githubusercontent.com/Aadarsh-Sharma-7197/AgentCut/382453f532a0b5e16bf22238e9b486c26e11b5d4/docs/screenshots/studio-dashboard.png)

![Interactive editing demo with framing and caption controls](https://raw.githubusercontent.com/Aadarsh-Sharma-7197/AgentCut/382453f532a0b5e16bf22238e9b486c26e11b5d4/docs/screenshots/demo.png)

</details>

## How an edit works

The timeline is the shared representation for manual edits, AI proposals and export. Gemini proposes structured operations. The server validates them before execution, and the editor records applied changes in the project history.

| Stage | Implementation | Where to look |
| --- | --- | --- |
| Ingest | The browser uploads media in resumable parts using signed URLs. Private object storage holds the original files. | [Upload client](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/apps/web/src/api/media.ts) · [S3 adapter](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/apps/server/src/services/object-storage.service.ts) |
| Analyze | FFmpeg and a Python worker extract audio, locate scenes and transcribe speech. Beat analysis can guide cutaway timing. | [Transcription](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/apps/transcription-worker/worker.py) · [Beat detection](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/apps/transcription-worker/beat_analysis.py) |
| Plan | The planner considers transcript timing, source footage and locked ranges. Unsupported operations are checked against the editor’s capabilities. | [Creative planner](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/apps/server/src/services/agent/creative-planner.service.ts) · [Validation](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/apps/server/src/services/agent/plan-validator.ts) |
| Edit | React displays clips, captions, motion graphics and audio layers. Shared TypeScript code applies operations and tracks undo and redo. | [Timeline UI](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/apps/web/src/components/timeline/TimelineEditor.tsx) · [Execution](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/packages/shared/src/timeline/execution.ts) · [History](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/packages/shared/src/timeline/history.ts) |
| Render | Express queues work with BullMQ and Redis. FFmpeg renders the timeline while the browser receives progress over WebSockets. | [Queues](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/apps/server/src/queues/bullmq.service.ts) · [Render pipeline](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/apps/server/src/services/render-pipeline.service.ts) |

**One design decision worth inspecting** is what happens when the music analysis is unreliable. The planner preserves the proposed shot timing instead of snapping clips to uncertain beats. The [planner tests](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/apps/server/src/services/agent/creative-planner.test.ts) also cover overlapping shots and preserving locked frames, effects and audio across revisions.

## Run locally

The full editor and deployment files are on `codex/agentcut-first-cut`. The default branch contains an earlier application build.

```bash
git clone --branch codex/agentcut-first-cut https://github.com/Aadarsh-Sharma-7197/AgentCut.git
cd AgentCut
```

### Quick verification with Docker

With Docker Compose and a Bash-compatible shell, run the isolated smoke test. No AWS account or Gemini key is required.

```bash
sh deploy/smoke.sh
```

This builds the Linux image, starts temporary MongoDB, Redis and S3Mock services, checks the Studio page and readiness endpoint, and verifies an object write, read and delete. It removes the temporary stack when finished. It does not leave an interactive editor running.

### Interactive development

Use Node.js 22, npm 10, MongoDB, Redis, an S3-compatible bucket, and FFmpeg with FFprobe on your PATH. Start MongoDB and Redis before running the API.

```bash
npm ci
cp apps/server/.env.example apps/server/.env
```

Edit the [server environment file](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/apps/server/.env.example) with your local database, queue and storage settings. Configure the bucket for browser uploads from `http://localhost:3000`. Clear the example Gemini key for manual editing or supply your own key for AI planning. Google sign-in is optional.

For transcription and beat analysis, create the worker environment with Python 3.11.

```bash
python3 -m venv apps/transcription-worker/.venv
apps/transcription-worker/.venv/bin/python -m pip install -r apps/transcription-worker/requirements.txt -r apps/transcription-worker/requirements-beats.txt
```

On Windows, use `py -3.11` for environment creation and `apps/transcription-worker/.venv/Scripts/python.exe` for installation.

```bash
npm run build -w @agentcut/shared
npm run dev
```

Open [Studio](http://localhost:3000/studio). The API listens on port 3001. Check [readiness](http://localhost:3001/ready) if storage or queue operations fail.

## Tests and deployment

Run the timeline suite and focused server tests from the repository root after building the shared package.

```bash
npm test -w @agentcut/shared
node --import tsx --test apps/server/src/services/agent/creative-planner.test.ts apps/server/src/services/readiness.test.ts
```

The [single-host deployment](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/deploy/compose.yaml) runs the app, MongoDB, Redis and Caddy on AWS EC2 with private S3 storage. The checked-in configuration restricts access to a reviewer IP and runs one render at a time. The [release checklist](https://github.com/Aadarsh-Sharma-7197/AgentCut/blob/382453f532a0b5e16bf22238e9b486c26e11b5d4/docs/release-checks.md) covers export fidelity, interrupted uploads, worker recovery and load testing.
