#!/usr/bin/env bash
# Deploys the checked-out code on the test server (run by CI over SSH, or by hand on the server):
# builds the images, creates secrets and downloads models on the first run, migrates, restarts, and
# waits until the API is healthy. Idempotent.
set -euo pipefail
cd "$(dirname "$0")"
STATE=/opt/docvault
ENV_FILE=$STATE/.env
COMPOSE=(docker compose -f compose.yml --env-file "$ENV_FILE")

echo "== building images"
docker build -q -f ../../apps/api/Dockerfile -t docvault-api:test ../.. >/dev/null
docker build -q -t docvault-pyworker:test ../../apps/worker >/dev/null

if [[ ! -f $ENV_FILE ]]; then
  echo "== first run: generating secrets in $ENV_FILE (never leaves this server)"
  ./init-server.sh
fi

mkdir -p "$STATE/models"
fetch() { [[ -s $STATE/models/$1 ]] || { echo "== downloading $1"; curl -fL --retry 3 -o "$STATE/models/$1.part" "$2" && mv "$STATE/models/$1.part" "$STATE/models/$1"; }; }
fetch Qwen3-4B-Q4_K_M.gguf https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf
fetch Qwen3-Embedding-0.6B-Q8_0.gguf https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/main/Qwen3-Embedding-0.6B-Q8_0.gguf

echo "== migrating and restarting"
"${COMPOSE[@]}" up -d --remove-orphans
"${COMPOSE[@]}" up storage-init >/dev/null 2>&1 || true

echo "== waiting for the API"
source "$ENV_FILE"
for _ in $(seq 1 60); do
  if curl -fsS "https://$API_HOST/health/ready" >/dev/null 2>&1; then
    echo "ready: https://$API_HOST"
    docker image prune -f >/dev/null
    exit 0
  fi
  sleep 5
done
echo "API not ready after 5 minutes" >&2
"${COMPOSE[@]}" ps >&2
"${COMPOSE[@]}" logs --tail 50 api migrate >&2
exit 1
