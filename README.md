# AgentCut

AgentCut is an AI-native video editing agent operating on a real, editable, non-destructive timeline.

## Workspace Architecture

This repository is structured as a Turborepo monorepo with npm workspaces:

```
AgentCut/
├── apps/
│   ├── server/       # Node.js + Express + TypeScript backend API
│   └── web/          # React + Vite + TypeScript frontend web app
├── packages/
│   └── shared/       # Shared TypeScript types, schemas, and utilities
├── project_context.md# Project context and architectural source of truth
├── turbo.json        # Turborepo task pipeline configuration
└── package.json      # Root npm workspaces configuration
```

## Prerequisites

- [Node.js](https://nodejs.org/) (v20+ recommended, v22+ tested)
- [npm](https://www.npmjs.com/) (v10+ recommended)

## Getting Started

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Build all workspaces:**
   ```bash
   npm run build
   ```

3. **Run typechecking across all workspaces:**
   ```bash
   npm run typecheck
   ```

4. **Start development mode:**
   ```bash
   npm run dev
   ```

## Development Roadmap

Refer to [project_context.md](./project_context.md) for full project principles, constraints, and the roadmap. Current status: **Phase 0 Foundation**.


## Accounts and hosting

Sign up at `/signup`, sign in at `/signin`, and open projects at `/studio`. Each new project belongs to its creator. Projects made before accounts were introduced stay in the database without an owner. An administrator can assign an individual legacy project by setting its MongoDB `ownerId` to the intended account’s hexadecimal ID **as a string**, after verifying ownership.

For a single-server installation, build from the repository root with `npm run build`. Start `npm run start -w @agentcut/server` behind HTTPS with `NODE_ENV=production`, `APP_ORIGIN` set to the exact public HTTPS origin without a trailing slash, and the existing MongoDB, media storage, FFmpeg and model settings configured. The server serves both the web app and API. Mount persistent media storage and back up both it and MongoDB. The production session cookie requires HTTPS. The sign-in attempt limit uses the connecting IP address, so requests behind a reverse proxy share its allowance unless client addresses are configured at the trusted network boundary.

### Continue with Google

Create a Web application OAuth client in Google Cloud and register the site's exact origin under Authorized JavaScript origins. For the local preview, register `http://127.0.0.1:3010`. Set `GOOGLE_OAUTH_CLIENT_ID` in `apps/server/.env` to the web client ID and restart the API. This flow uses Google Identity Services and needs only the client ID. The API verifies the signed credential, audience, nonce and verified email before issuing a studio session. Existing password accounts continue using their original sign-in method.
