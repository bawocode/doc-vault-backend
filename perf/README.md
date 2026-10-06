# Load tests (Stage 11)

A local baseline on the dev machine (Intel Mac, everything in Docker plus the API on the host). Budgets are confirmed again on staging (Stage 12); numbers here are not production capacity.

## Run

1. Seed a 5,000-document library for `perf@example.com` (5,000 documents, 10,000 chunks, random embeddings):
   `docker exec -i docvault-postgres-1 psql <owner url> < perf/seed-perf.sql`
2. Start the API with `RATE_LIMIT_MULTIPLIER=100` (k6 is one user at 33 rps; per-user limits would stop it). Never set it in production.
3. Sign in as `perf@example.com` with an email code and pass the access token (15 min) as `TOKEN`:
   `docker run --rm -i --add-host host.docker.internal:host-gateway -e BASE=http://host.docker.internal:3000 -e TOKEN=… grafana/k6:1.3.0 run - < perf/k6/search.js`
4. Restart the API without the multiplier. Remove the data with `DELETE FROM users WHERE email = 'perf@example.com'`.

## Load

60 s at a constant arrival rate: keyword search 20 rps, semantic search 3 rps, sync page reads (`/v1/sync?limit=200`) 10 rps. Thresholds: p95 < 400 ms per scenario, < 1 % failures.

## Baseline (2026-10-06)

| Run | Keyword p95 | Semantic p95 | Sync p95 | Failures | Dropped iterations |
|---|---|---|---|---|---|
| Before | 4.5 s | 4.0 s | 3.9 s | 0 % | 142–253 |
| Per-config branches | 618 ms | 248 ms | 159 ms | 0 % | 0 |
| **Search functions (migration 0016)** | **78 ms** (median 46) | **103 ms** (median 62) | **42 ms** (median 27) | **0 %** (1,983 requests) | **0** |

## What we found

- **Keyword search scanned every chunk the user owns.** Postgres was at 500 % CPU while Node used 0.2 cores. Two causes:
  1. The tsquery came from a CTE join, so the planner couldn't use the `chunks_tsv` GIN index. Fixed by inlining one branch per text-search config.
  2. Under row-level security, the full-text match operator (`@@`) is not LEAKPROOF. Postgres must apply the RLS policy before the match, so it still couldn't use the index.
- **Fix for cause 2:** `search_chunk_hits` / `search_title_hits` (migration 0016). These are SECURITY DEFINER functions owned by `docvault_auth`, the same pattern as the 0001 auth lookups. Each function reads the user only from `app_user_id()`, the transaction's RLS context, never from a parameter. It returns nothing when no user is set. A different user gets nothing back. The search integration suite still passes, including its cross-user isolation tests.
- **Rate limits:** per-user limits now take `RATE_LIMIT_MULTIPLIER` (default 1), so a load test can run as a single account.
