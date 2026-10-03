# DocVault — backend

A private, searchable document library for Android and iOS. This repository holds the API, the workers, local infrastructure and all project documentation. The app lives in **[doc-vault-mobile](https://github.com/bawocode/doc-vault-mobile)**.

DocVault:
- Upload PDFs and Word files.
- Each one becomes a card with a summary and key points.
- Find documents by keyword or meaning.
- Ask questions and get answers with citations that open the exact page and passage.

**Status:** Stage 2 (upload → processed document) verified locally. See [docs/BUILD_STATUS.md](docs/BUILD_STATUS.md) for what is built and verified.

## Repository

| Path | What | Stack |
|---|---|---|
| `apps/api` | REST + SSE API and Node queue workers (`ROLE=api\|worker\|migrate`) | NestJS 12 (ESM), TypeScript 6, Drizzle, BullMQ, Vitest |
| `apps/worker` | Document processing: parse, OCR, DOCX→PDF, chunk, thumbnails (queue `ingest-read`) | Python 3.12, uv, bullmq, pydantic, pypdfium2, Tesseract; DOCX→PDF via Gotenberg sidecar |
| `packages/contracts` | JSON Schemas for queue payloads and SSE streams; generated TypeScript and pydantic types; OpenAPI spec and fixtures (vendored into the mobile repo with its `scripts/sync-contracts.sh`) | — |
| `infra` | Local infrastructure (docker compose) | Postgres 16 + pgvector, Redis 7, SeaweedFS (S3), Mailpit, Gotenberg |
| `docs` | Requirements, architecture, ADRs, plan, build status | — |

## Prerequisites

- **Docker Desktop.**
- **Node 24** (`nvm install 24`, then `nvm use`) and **pnpm** via corepack (`corepack enable`).
- **uv** (`pipx install uv`, or `python3 -m pip install --user uv`).

## Quick start

```bash
make up
```
Starts Postgres, Redis, S3 (SeaweedFS), Mailpit and Gotenberg (DOCX → PDF) on non-default ports, and creates the bucket.

```bash
cp .env.example .env
```
Local-only placeholder values.

**API:**
```bash
pnpm install
```
Apply database migrations (schema-owner role from `.env`):
```bash
cd apps/api && pnpm build && set -a && source ../../.env && set +a && ROLE=migrate node dist/main.js
```
```bash
cd apps/api && pnpm build && set -a && source ../../.env && set +a && node dist/main.js
```
```bash
curl localhost:3000/health/ready
```
The last command should return `{"status":"ready",...}`.

Sign-in codes arrive in Mailpit at <http://localhost:58025>. Locally the API signs tokens with an ephemeral key (sessions end on restart). To keep sessions across restarts, generate a key once with `node apps/api/dist/auth/keys.cli.js` and put its two lines in `.env`.

**Python worker:**
```bash
cd apps/worker && uv sync && set -a && source ../../.env && set +a && .venv/bin/python -m docvault_worker.main
```
Run the venv interpreter directly, not `uv run`. uv forks Python as a child process, so signals would go to uv (ADR-0005).

The worker OCRs scanned pages with Tesseract. If you have no native `tesseract`, set `TESSERACT_CMD` in `.env` to the absolute path of `apps/worker/scripts/tesseract-docker.sh`, which runs it in Docker.

The Node worker (`ROLE=worker node dist/main.js`) must also run: it moves read documents on to Ready.

**Mobile app:** see [doc-vault-mobile](https://github.com/bawocode/doc-vault-mobile). For the Android emulator, set `S3_PUBLIC_ENDPOINT=http://10.0.2.2:58333` in `.env` so upload URLs are reachable from it.

## Tests

| What | Command |
|---|---|
| API unit / lint / types | `cd apps/api && pnpm test && pnpm lint && pnpm typecheck` |
| API integration (Testcontainers; includes the Python interop spike and the end-to-end read stage, which needs `uv` on PATH) | `cd apps/api && pnpm test:int` |
| Worker (OCR/DOCX tests skip without Tesseract or Docker, and without Gotenberg on :53000) | `cd apps/worker && uv run ruff check . && uv run mypy && uv run pytest` |
| Contracts: generated-code drift and fixtures | `pnpm contracts:check` (regenerate with `pnpm contracts:gen`) |
| OpenAPI spec is current | `cd apps/api && pnpm openapi:check` (regenerate with `pnpm openapi`) |
| Migrations | `cd apps/api && pnpm migrate:status` · new table changes: `pnpm db:generate` |
| Draft database schema assertions | `make validate-schema` |

## Troubleshooting

- **`docker build` can't reach package mirrors on the same network.** Docker Desktop containers get IPv4 only. Enable IPv6 for containers in Docker Desktop, or rely on CI (`worker.yml` builds the image).
- **Host ports.** Postgres `55432`, Redis `56379`, S3 `58333`, Mailpit SMTP `51025` / UI `58025`, Gotenberg `53000`.

## Documentation

- [Implementation plan](docs/implementation-plan.md)
- [System architecture](docs/system-architecture.md)
- [Data flows](docs/data-flows.md)
- [Database design](docs/database-design.md)
- [API contract](docs/api-contract.md)
- [Background processing](docs/background-processing.md)
- [Security](docs/security-architecture.md)
- [Testing](docs/testing-strategy.md)
- [Deployment](docs/deployment-strategy.md)
- [ADRs](docs/decisions/README.md)
- [Requirements](docs/requirements.md)
- [Acceptance criteria](docs/acceptance-criteria.md)
- [Open questions](docs/open-questions.md)
- [Risks](docs/risk-register.md)
- [Sources of truth](docs/source/README.md)
