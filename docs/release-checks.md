# AgentCut release checks

Run these from the repository root with the workspace dependencies installed, Node 22, FFmpeg, FFprobe, mongod and the transcription worker environment available.

    npm run build -w @agentcut/shared
    npm run build -w @agentcut/server
    npm run build -w @agentcut/web
    npm test -w @agentcut/shared
    npm test -w @agentcut/web
    node --import tsx --test apps/server/src/services/agent/creative-planner.test.ts apps/server/src/services/readiness.test.ts
    node --import tsx apps/server/tests/stock.mjs

The web runner starts its own MongoDB, Vite and API, with mock storage and queues. It uploads a generated 225-second source. Its edits and render use a disposable account. The backend suite needs a separate empty MongoDB database, an empty temporary AGENTCUT_DATA_DIR and port 3999. Set GEMINI_API_KEY and FAL_KEY to empty values to avoid live calls. Run npm test -w @agentcut/server. Never point the verification suites at production data.

## Local production smoke test

Build all three workspaces. Use disposable loopback services and a new temporary directory. Set NODE_ENV=production, APP_ORIGIN=https://studio.example.test, MONGODB_URI=mongodb://127.0.0.1:<port>, MONGODB_DB_NAME=agentcut_isolated_test, AGENTCUT_DATA_DIR=<temporary directory>, REDIS_URL=redis://127.0.0.1:<port>, S3_ENDPOINT=http://127.0.0.1:<port>, S3_BUCKET=<existing local bucket>, S3_FORCE_PATH_STYLE=true and the local emulator S3 keys. Unset TRANSCRIPTION_WORKER_URL. Run node apps/server/tests/release-smoke.mjs. Dispose of the test database and temporary directory after the run.

The script checks the compiled web app, session cookie attributes, cross-origin rejection, login and revocation, an object roundtrip, a uniquely named BullMQ job, readiness and the local Python worker. It uses loopback HTTP and checks the cookie header directly. Verify browser cookies over HTTPS separately in staging.

## Staging gates

- Set APP_ORIGIN to the exact HTTPS origin. Register the same Google origin if using Google sign-in. Verify sign-in, expiry, sign-out, two-account isolation and the WebSocket upgrade behind the proxy.
- For AWS task roles use S3_USE_AWS_CREDENTIAL_CHAIN=1 with S3_BUCKET and S3_REGION. Remove custom S3 endpoint and static S3 keys. Keep the bucket private. Validate HeadBucket, multipart upload, signed URL expiry, browser CORS, cache restoration and deletion using the intended role.
- Route liveness to /health. Route readiness to /ready with a timeout over four seconds. Readiness caches results for five seconds and checks MongoDB, Redis, bucket access, local storage permissions and media binaries. It does not prove queue throughput or transcription availability.
- Exercise two separate rendering workers, terminate one mid-job, and confirm retries, cancellation, cleanup and downloadable output. Benchmark long recordings, disk usage and queue and render p95 under expected load.
- Compare captions and graphics in preview and exported frames. Review stock licenses, preservation of protected edits and agent approval. Test the optional Gemini check with authorized usage before enabling it.
- Verify TLS, logs without secrets, budget alerts, backup restoration and rollback in the target environment. No cloud resources are provisioned by these local tests.
