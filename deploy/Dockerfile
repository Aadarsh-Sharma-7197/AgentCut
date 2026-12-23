FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build -w @agentcut/shared -w @agentcut/server -w @agentcut/web && npm prune --omit=dev --no-audit

FROM node:22-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3-venv ffmpeg fonts-dejavu-core fonts-liberation libsndfile1 libgomp1 && rm -rf /var/lib/apt/lists/* && install -d -o node -g node /data /home/node/.cache
COPY apps/transcription-worker/ apps/transcription-worker/
RUN cd apps/transcription-worker && python3 -m venv .venv && .venv/bin/pip install --no-cache-dir -r requirements.txt -r requirements-beats.txt && .venv/bin/python -c "import faster_whisper, librosa, soundfile"
COPY --from=build /app/node_modules node_modules/
COPY --from=build /app/packages/shared packages/shared/
COPY --from=build /app/apps/server apps/server/
COPY --from=build /app/apps/web/dist apps/web/dist/
ENV NODE_ENV=production AGENTCUT_DATA_DIR=/data OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1
USER node
CMD ["node","apps/server/dist/index.js"]
