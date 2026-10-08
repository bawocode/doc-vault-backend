#!/usr/bin/env bash
# Cloudflare quick tunnels so a phone can reach the local stack (API :3000, SeaweedFS :58333).
# Writes .env.tunnel (PUBLIC_BASE_URL, S3_PUBLIC_ENDPOINT) for dev-stack.sh, then restarts the stack.
# Quick-tunnel URLs change every run: rebuild the phone APK with the printed API URL.
set -euo pipefail
cd "$(dirname "$0")/.."
LOGS="$HOME/.docvault-dev"; mkdir -p "$LOGS"
pkill -f "cloudflared tunnel" 2>/dev/null || true
for p in 3000 58333; do
  nohup "$HOME/.local/bin/cloudflared" tunnel --no-autoupdate --edge-ip-version 6 --url "http://localhost:$p" >"$LOGS/cf-$p.log" 2>&1 </dev/null &
done
url() { for _ in $(seq 1 30); do u=$(grep -aoE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOGS/cf-$1.log" | head -1); [[ -n "$u" ]] && { echo "$u"; return; }; sleep 1; done; }
API=$(url 3000); S3=$(url 58333)
printf 'PUBLIC_BASE_URL=%s\nS3_PUBLIC_ENDPOINT=%s\n' "$API" "$S3" > .env.tunnel
echo "API tunnel: $API"; echo "S3 tunnel:  $S3"
scripts/dev-stack.sh
