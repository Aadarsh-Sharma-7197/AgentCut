# AgentCut private beta

Run on a single Linux x86-64 host with Docker Engine, Compose v2+, Python 3 and a DNS hostname. This is a single-user staging setup. One host failure can take down every service. Keep the separate development Compose stack out of this deployment.

## Local verification

From the repository root run `sh deploy/smoke.sh`. This builds the image, validates Caddy, starts isolated MongoDB, Redis and S3Mock, checks the app and removes its disposable project volumes. It needs Docker image and package downloads. It does not use AWS credentials or expose ports. The mock endpoint is for server tests only.

## Before launch

1. Verify AWS access, remaining credits and regional pricing. Set billing alerts. Budget alerts do not cap spending. Skip managed databases, load balancers and NAT gateways for the pilot. Measure memory during transcription and export before choosing a permanent size. If the instance is too small to build, build locally for linux/amd64 and transfer the image using Docker save/load over SSH.
2. Use a dedicated encrypted persistent disk for Docker data. Back up MongoDB, local media, configuration and queue state before replacements. Test restoring a project. Never run Compose down with volume removal against the beta.
3. Create a dedicated private bucket in the same region. Block public access. Allow browser CORS for just https://YOUR_HOST with GET, PUT, HEAD and POST, allowed headers * and exposed ETag, Content-Range, Accept-Ranges and Content-Length. Abort incomplete multipart uploads after 7 days. Do not expire originals automatically.
4. Attach an EC2 role limited to s3:ListBucket on that bucket and s3:GetObject, s3:PutObject, s3:DeleteObject, s3:AbortMultipartUpload and s3:ListMultipartUploadParts on its objects. Require IMDSv2 and verify container role access with the bridge network. Keep untrusted containers off this host. Never copy workstation credentials or local databases.
5. Point a DNS A record directly to the host. Allow TCP 80 and 443 for Caddy certificate issuance. Restrict administration to your IP. Caddy gates the app by a single public reviewer IP. Do not put a CDN in front of this rule. MongoDB and Redis rely on network isolation and have no published ports.

## Launch on the host

Copy the checkout without local secrets. From its root run the following commands after editing the example values.

    cp deploy/beta.env.example deploy/beta.env
    chmod 600 deploy/beta.env
    nano deploy/beta.env
    sh deploy/start.sh

Leave Gemini blank to avoid external AI usage. For each update rerun the start script. For a preloaded image replace the build step with image verification before running Compose. Only one render worker runs, with a 512 MiB upload ceiling. Check the actual memory footprint and free disk during the first export.

From the allowed address check HTTPS /ready, /studio, sign-in, direct multipart upload, queue progress, transcription, preview, export and reload. Verify a second IP receives 403. Follow [release checks](../docs/release-checks.md) before broader access. Keep the IP restriction until signup controls, per-account quotas and abuse protections are tested.

To pause after jobs finish, run `docker compose --env-file deploy/beta.env -f deploy/compose.yaml stop` and stop the EC2 instance. Check storage, IP and backup costs separately. Verify DNS and the allowed IP on restart.
