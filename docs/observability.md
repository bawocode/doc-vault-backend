# Observability (Stage 11)

## What is measured
Prometheus metrics from the API and the Node worker (`apps/api/src/metrics/metrics.ts`), served on an internal port only (`METRICS_PORT`, bound to `METRICS_HOST`, default `127.0.0.1`), never on the public API:

| Metric | Labels | Use |
|---|---|---|
| `docvault_http_requests_total`, `docvault_http_request_duration_seconds` | method, route template, status class | error rate, latency budgets (PERF-1/2) |
| `docvault_queue_jobs` (gauge, read at scrape) | queue, state | backlog |
| `docvault_queue_jobs_total`, `docvault_queue_job_duration_seconds` | queue, outcome | failures, run time |
| `docvault_ai_calls_total`, `docvault_ai_call_duration_seconds`, `docvault_ai_cost_micro_usd_total` | purpose, provider, outcome | AI health and spend |
| `docvault_rate_limited_total` | bucket family | abuse, mis-tuned limits |
| `docvault_audit_events_total` | action | sign-in failures, refresh reuse, deletes |
| `docvault_*` process metrics | — | CPU, memory, event-loop lag |

Labels never carry ids, emails, hashes or document text (SEC-7). Unmatched routes (404 probes) collapse to `route="unmatched"`.

## Running it locally
```
METRICS_PORT=59464 ROLE=api node dist/main.js      # API
METRICS_PORT=59465 ROLE=worker node dist/main.js   # Node worker
docker compose -f infra/docker-compose.yml --profile observability up -d
```
- Prometheus: http://localhost:59090 (targets, alert rules)
- Grafana: http://localhost:53001, dashboard **DocVault — overview** (anonymous viewer, local only)
- Alertmanager: http://localhost:59093 (no receivers yet)

## Alerts (`infra/observability/alerts.yml`)
Availability (target down, more than 2 % 5xx, search p95 over 400 ms), background work (backlog, job failures, any purge failure), AI (more than 20 % errors, spend over $5 an hour), security (refresh-reuse spike, sign-in code failures, rate-limit spike). Thresholds are starting points, to be tuned on staging; receivers (email, PagerDuty, Slack) come with the hosting decision (Stage 12).

## Not yet covered
- The Python read worker has no metrics endpoint; its jobs show through the `jobs` table and the Node queue metrics.
- Ask first-token time is measured in the eval, not as a live metric.
- Tracing (OpenTelemetry spans) is not wired.
