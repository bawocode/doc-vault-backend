#!/usr/bin/env bash
# Local dev stack: infra containers, model servers, API, Node worker and Python worker.
#   scripts/dev-stack.sh            start (or restart) everything
#   scripts/dev-stack.sh stop       stop the app processes (containers keep running)
# Env: .env, then .env.local-ai (self-hosted models; template: infra/local-ai.env.example), then .env.tunnel (phone tunnels) if present.
# Logs: ~/.docvault-dev/{api,worker,pyworker}.log
set -euo pipefail
cd "$(dirname "$0")/.."
LOGS="$HOME/.docvault-dev"; mkdir -p "$LOGS"

stop_apps() {
  pkill -f "node dist/main.js" 2>/dev/null || true
  pkill -f "docvault_worker.main" 2>/dev/null || true
}
if [[ "${1:-}" == "stop" ]]; then stop_apps; echo "stopped"; exit 0; fi

docker info >/dev/null 2>&1 || { open -a Docker; until docker info >/dev/null 2>&1; do sleep 2; done; }
docker compose -f infra/docker-compose.yml -p docvault up -d >/dev/null
docker start docvault-llm-1 docvault-embed-1 >/dev/null 2>&1 || echo "model containers not found (AI stays on .env settings)"

set -a; source .env; [[ -f .env.local-ai ]] && source .env.local-ai; [[ -f .env.tunnel ]] && source .env.tunnel; set +a
export PATH="$HOME/Library/Python/3.13/bin:$PATH"
source "$HOME/.nvm/nvm.sh" >/dev/null; nvm use 24 >/dev/null

stop_apps
(cd apps/api && pnpm run build >/dev/null && pnpm run migrate >/dev/null)
(cd apps/api && ROLE=api METRICS_PORT=59464 nohup node dist/main.js >"$LOGS/api.log" 2>&1 </dev/null &)
(cd apps/api && ROLE=worker METRICS_PORT=59465 nohup node dist/main.js >"$LOGS/worker.log" 2>&1 </dev/null &)
(cd apps/worker && TESSERACT_CMD="$PWD/scripts/tesseract-docker.sh" LOG_FORMAT=console nohup .venv/bin/python -m docvault_worker.main >"$LOGS/pyworker.log" 2>&1 </dev/null &)
for _ in $(seq 1 30); do curl -sf localhost:3000/health/ready >/dev/null && break; sleep 1; done
curl -s localhost:3000/health/ready; echo
