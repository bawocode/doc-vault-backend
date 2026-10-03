# DocVault — System Architecture

Status: **Phase 2, for approval** · Decisions: `docs/decisions/` · Flows: `data-flows.md`

## 1. Context

```mermaid
flowchart LR
  user((User)) --> app["DocVault mobile<br/>Android · iOS (KMP + Compose MP)"]
  app -- HTTPS REST + SSE --> api["API service<br/>NestJS · Node 24"]
  app -- presigned PUT/GET --> s3[("Object storage<br/>S3-compatible")]
  api --> pg[("PostgreSQL 16<br/>pgvector · FTS · RLS")]
  api --> redis[("Redis 7<br/>BullMQ · pub/sub · rate limits · cache")]
  api --> s3
  nodew["Node workers<br/>(API image, ROLE=worker)"] --> pg & redis & s3
  pyw["Python worker<br/>parse · OCR · DOCX→PDF · chunk · thumbs"] --> pg & redis & s3
  nodew --> llm["Anthropic API<br/>Haiku-class · Sonnet-class"]
  nodew --> emb["Embedding API<br/>1024-d"]
  api --> llm & emb
  api --> mail["Email provider<br/>(Mailpit locally)"]
  nodew --> push["APNs / FCM"]
  public((Share-link recipient)) -- GET /s/:token --> api
```

## 2. Components and responsibilities

| Component | Responsibilities | Does **not** |
|---|---|---|
| **Mobile app** (`apps/mobile`) | UI per the design system; local SQLite mirror + FTS5; delta sync; upload queue (hash, local thumbnail, resumable multipart); viewer (native page bitmaps + shared highlight overlay); SSE consumers (events, Ask); secure token storage; biometric lock; share import; camera scan | Parse documents (except a page-1 thumbnail and page count); call AI providers directly; hold long-lived storage credentials |
| **API** (`apps/api`, `ROLE=api`) | Auth and sessions; request validation; ownership plus RLS-scoped data access; upload sessions and presigned URLs; document, category and tag CRUD; sync; search (lexical, semantic, hybrid); answer service (Ask SSE); research start/status; export and share links; per-user SSE event stream; OpenAPI; health checks | Proxy file bytes; do CPU-heavy parsing |
| **Node workers** (`apps/api`, `ROLE=worker`) | Queues: `ingest-summarise`, `ingest-embed`, `notify`, `document-purge`, `account-purge`, `export`, `research`, `reprocess`, `maintenance` (reaper, expiry, pruning) | Parse files |
| **Python worker** (`apps/worker`) | Queue `ingest-read`: validate, convert, extract text and boxes, OCR, language detection, layout artefact, pages, chunks, thumbnails | Call LLM or embedding APIs |
| **PostgreSQL 16** | System of record: metadata, page text, chunks with tsvector (GIN) and halfvec (HNSW), conversations, notes, jobs, audit. RLS on every user table. | Store file bytes |
| **Redis 7** | BullMQ queues; pub/sub fan-out of user events to API instances; rate-limit counters; email-code store; query-embedding cache. `maxmemory-policy noeviction` (BullMQ requirement). | Hold data that can't be lost: everything there is reconstructable or transient |
| **Object storage** | Originals, DOCX renditions, layout artefacts, thumbnails, exports, research PDFs. Private bucket, SSE at rest, lifecycle rules. Keys `u/{userId}/…`. | Serve public URLs (only short-lived signed URLs) |
| **AI providers** | Summaries, answers, research (Anthropic); embeddings (embedding API) | Receive whole files or user identifiers |
| **Email / push** | Sign-in codes, export-ready, deletion receipt; batch "documents ready" and research-done pushes | — |

## 3. API internal structure (NestJS modules)

```
src/
  main.ts                 bootstrap: ROLE=api|worker|migrate
  config/                 zod-validated env → typed ConfigService
  common/                 error envelope filter, request-id, logging (pino), CLS tx, guards, pagination, idempotency
  db/                     drizzle schema, migrations, withUserTx(), roles
  health/                 /health/live, /health/ready
  auth/                   email-code, tokens, refresh, reauth, (passkey, apple, google)
  users/                  /me, quota, settings, devices
  storage/                S3 client, key scheme, presign, multipart, lifecycle
  uploads/                upload sessions, dedupe, complete → enqueue
  documents/              CRUD, state machine, suggestions, retry, delete
  categories/  tags/
  sync/                   /sync, tombstones
  events/                 per-user SSE, Redis pub/sub bridge
  search/                 LexicalIndex, VectorIndex, RetrievalService (modes A/B), snippets
  ai/                     ChatModel, Embedder, Reranker, adapters, fakes, metering, prompts/
  answers/                conversations, messages, Ask SSE, CitationMarkerParser, feedback
  research/               runs, notes, PDF rendering
  privacy/                exports, share links, account deletion
  jobs/                   queue registry, producers, Node processors, reaper
  observability/          OTel setup, metrics
```

Layering inside each module:
- **controller:** HTTP, DTOs, OpenAPI.
- **service:** use cases, authorisation, transactions.
- **repository:** Drizzle queries.
- **ports:** interfaces to infrastructure (S3, queues, AI).

Domain rules live in services and plain domain functions, for example the document state transitions in `documents/domain/state-machine.ts`, which is unit-tested exhaustively.

## 4. Python worker structure

```
apps/worker/src/docvault_worker/
  main.py            bullmq Worker(s), signals, health file
  config.py          pydantic-settings
  contracts/         generated pydantic models from packages/contracts
  pipeline/read.py   orchestrates the read stage (idempotent, checks doc status under lock)
  pdf/               PdfBackend (pypdfium2 default — ADR-0010), headings, words
  docx/convert.py    zip checks + LibreOffice subprocess (sandboxed)
  ocr/               tesseract via pytesseract, page rasterisation
  chunking/          structure-aware splitter (tokens via embedding tokenizer)
  layout/            artefact writer
  thumbs/            3 sizes WebP
  lang/              language detection → regconfig mapping
  db.py  storage.py  events.py (Redis pub/sub)
```

File processing runs in a **child process per document** with `RLIMIT_AS`, a CPU-time limit and a wall timeout. A crash or bomb kills only the child, and the job fails with a classified error.

## 5. Mobile architecture

```mermaid
flowchart TB
  subgraph ui["shared · ui packages (Compose)"]
    ds[Design system: tokens, components, adaptive nav/sheets]
    scr[Screens + navigation graph]
  end
  subgraph core["shared · core packages"]
    vm[ViewModels: UiState + intents + effects]
    uc[Use cases: SearchMerge, Citation→Viewer, UploadQueue, SuggestionFlow]
    repo[Repositories]
    net[Ktor API client + SSE]
    db[(SQLDelight: cards, FTS5, outbox, uploads, cache index)]
    sync[SyncEngine + Outbox replayer]
    plat[expect: PdfPageRenderer, FilePicker, BackgroundUploader,<br/>SecureStore, Biometrics, Connectivity, Scanner, Push]
  end
  scr --> vm --> uc --> repo --> net & db
  sync --> net & db
  repo --> plat
```

**Key rules**
- **Offline-first rendering:** screens observe SQLDelight queries. Network results write to the DB, never directly to UI state. The exceptions are transient search results and streaming answers.
- **Shared navigation state** for "Back restores origin" (VIEW-4): the origin screen's state (query, results, answer scroll offset) is kept in its ViewModel, scoped to the back-stack entry.
- **Upload queue** is persisted in SQLDelight. The platform `BackgroundUploader` performs part PUTs:
  - Android: WorkManager, unique work per upload, network constraint honouring Wi-Fi-only.
  - iOS: background `URLSession` with file-based upload tasks per part.
- **Local file cache:** `files/{docId}/view.pdf` and `layout.json.gz`, LRU by `last_opened_at`, evicted after 30 days. Size is shown in Profile.

## 6. Cross-cutting conventions

| Area | Convention |
|---|---|
| IDs | UUIDv7 (time-ordered). Client-generated for documents; server-generated elsewhere. |
| Time | UTC everywhere, ISO-8601 in the API. Client formats per locale with tabular numerals. |
| API | `/v1` prefix, JSON, camelCase, cursor pagination, `Idempotency-Key` on unsafe POSTs, error envelope (see `api-contract.md`) |
| Logging | Structured JSON (pino / structlog), `requestId` and `traceId` on every line, **no document text, prompts, tokens, codes or emails** |
| Tracing | OpenTelemetry across API → queue (trace context in job data) → workers → providers |
| Config | Environment variables, zod- or pydantic-validated at boot. `.env.example` lists every variable. |
| Feature flags | Env-backed booleans for v1 (`RERANK_ENABLED`, `NATIVE_CITATIONS`, `STRICT_MODE`) |

## 7. Environments

| Env | Purpose | Infrastructure | AI |
|---|---|---|---|
| local | Development | `infra/docker-compose.yml`: Postgres+pgvector, Redis, SeaweedFS (S3), Mailpit | Fake by default; real with your keys |
| ci | Automated checks | Testcontainers | Fake only |
| staging | Pre-release, dogfood | See `deployment-strategy.md` | Real, capped |
| production | Users | See `deployment-strategy.md` | Real, ZDR terms |
