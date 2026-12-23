#!/bin/sh
set -eu
cd "$(dirname "$0")"
test -f beta.env || { echo 'Create deploy/beta.env from beta.env.example first.' >&2; exit 1; }
chmod 600 beta.env
compose() {
  docker compose --env-file beta.env -f compose.yaml "$@"
}
compose config -q
compose config --format json | python3 -c '
import json, sys, ipaddress, re
s=json.load(sys.stdin)["services"]
env=s["proxy"]["environment"]
domain=env["DOMAIN"]
if not re.fullmatch(r"(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}",domain) or domain.endswith(".test"):
    sys.exit("Provide a real DNS hostname in DOMAIN")
ip=ipaddress.ip_address(env["REVIEWER_IP"])
if not ip.is_global or ip.is_multicast:
    sys.exit("Use your single public reviewer IP")
if s["app"]["environment"]["S3_BUCKET"]=="replace-me":
    sys.exit("Specify the pre-created private bucket")
'
compose build app
compose run --rm --no-deps proxy caddy validate --config /etc/caddy/Caddyfile
compose up -d --wait --wait-timeout 180
compose ps
