# DocVault — Architecture Review

Status: **Phase 1 analysis.** Recommendations were accepted on 2026-10-03 and are recorded as ADRs in `docs/decisions/`. Where this review and an ADR differ, the ADR wins. The PDF library is a new proposal (ADR-0010), and §4 is superseded by `database-design.md`.
Inputs: ARCH (13 pp), Product Design (55 pp incl. handoff HO-1…5), design brief, local environment inventory.

This review does four things:
1. Restates the documented architecture.
2. Lists contradictions and gaps between the sources.
3. Lists what the documented data model is missing.
4. Proposes how to resolve each item.

Each proposal is labelled, and the ones that need a decision are mirrored in `open-questions.md`.

---

## 1. The documented architecture, in one page

```mermaid
flowchart TB
  subgraph Client["Mobile app — KMP (Android + iOS)"]
    UI[Library · Categories · Ask · Profile · Add · Viewer]
    DB[(SQLite mirror + FTS5)]
    Q[Upload queue]
  end
  API["NestJS API<br/>REST + SSE · auth · per-user scope"]
  SS["Search service<br/>lexical + vector · filters first · RRF · re-rank top 30"]
  AS["Answer service (RAG)<br/>quick answer · research · verified citations · streamed"]
  W["Ingestion workers<br/>BullMQ + Python: parse · OCR · chunk · summarise"]
  S3[("Object storage (S3-compatible)<br/>originals · thumbnails · signed URLs")]
  PG[("PostgreSQL 16 + pgvector<br/>metadata · chunks · tsvector · HNSW · RLS")]
  MG["Model gateway<br/>LLM · embeddings · re-ranker"]
  UI --> API
  API --> SS & AS & W
  AS -- retrieves chunks --> SS
  W --> S3 & PG
  SS --> PG
  AS --> MG
  W -- summarise + embed --> MG
```

**Key properties the sources commit to:**
- One API.
- One database for metadata, the lexical index and vectors, so filters, ranking and joins happen in one SQL statement.
- One hybrid search service shared by the card feed and the answer service.
- Asynchronous, per-stage idempotent ingestion.
- The mobile client renders from a local mirror first.
- Citations are verified before display and stored, not recomputed.

Stack named in ARCH p.11–12:

| Layer | Choice |
|---|---|
| Mobile | KMP |
| API | NestJS with REST + SSE |
| Jobs | BullMQ on Redis |
| Parsing | Python worker (PyMuPDF, python-docx, Tesseract) |
| Database | PostgreSQL 16 + pgvector + tsvector/GIN |
| Storage | S3 or R2 |
| Models | Haiku-class at ingest, Sonnet-class for Ask |
| Embeddings | bge-m3 or text-embedding-3-small, 1024-d |
| Re-ranker | bge-reranker-v2 or Cohere Rerank |
| Auth | Email + passkeys + Apple/Google |
| Observability | OpenTelemetry |

**Overall verdict:** the architecture is sound and conventional for a production RAG product. Its main risks are not structural. They are in five specific places:
1. Citation geometry: page numbers and highlight boxes, especially for DOCX.
2. A "fused list" versus "never reorder" UX conflict.
3. Auth scope.
4. The Python–Node queue boundary.
5. Under-specified privacy mechanics: backups, per-tenant keys, cross-user caching.

None of these requires changing the information architecture or the product scope.

---

## 2. Contradictions between sources

| # | Conflict | Where | Options | Recommendation |
|---|---|---|---|---|
| C-1 | **Mobile framework.** The diagram says "Mobile app (React Native or Flutter)". The stack table says KMP but justifies it with "native PDF viewer via react-native-pdf / pdfx", which are React Native and Flutter libraries. The design handoff assumes KMP with native viewers. | ARCH p.2, p.11; HO-2 | (a) KMP + Compose Multiplatform UI; (b) KMP shared logic + Compose on Android + SwiftUI on iOS; (c) RN or Flutter | **KMP.** The stack table, the handoff and your brief all say KMP; the diagram label is stale. UI choice is OQ-1 (recommend **a**). |
| C-2 | **Password vs passkeys.** ARCH auth is "Email + passkeys, Apple/Google". SignIn-Error shows email + **password** + "Forgot password?" | ARCH p.12; SCR-p8 | (a) Passwordless: email one-time code plus passkeys; (b) password plus passkeys | OQ-4. Recommend **(a) email one-time code + passkeys + Apple/Google**. It matches ARCH, avoids storing passwords, and makes the SCR-p7 "we'll check whether you have an account" flow non-enumerating. The SCR-p8 error copy needs one small change. |
| C-3 | **"BM25".** ARCH says BM25 over chunks via "PostgreSQL FTS or Meilisearch". Native Postgres FTS ranks with `ts_rank`/`ts_rank_cd`, which is not BM25. | ARCH p.3–4, p.12 | (a) native FTS + `ts_rank_cd` with title and phrase boosts; (b) a BM25 extension (ParadeDB `pg_search`, VectorChord-bm25), which has licensing and managed-host availability concerns; (c) Meilisearch, an extra store to sync | **(a) for v1**, behind the search-service interface ARCH already asks for. The eval set (OPS-3) decides whether BM25 is worth (b) or (c). Docs will say "lexical", not "BM25". |
| C-4 | **Fused ranking vs non-moving list.** ARCH search returns one RRF-fused, re-ranked list. The design forbids reordering rows already shown: semantic results append under "Related by meaning". | ARCH p.4; HO-2 §5, HO-3 | — | **Both, by mode.** The **Search screen** uses two calls: `lexical` (immediate, rank order) and `semantic` (the client appends only documents not already shown). **Ask, Research and "Similar documents"** use the full hybrid pipeline (filters → lexical ∥ vector → RRF → re-rank). ADR proposed. |
| C-5 | **Where keyword search runs.** ARCH implies server lexical search. The design annotation says keyword results come from the "cached SQLite index" in under 150 ms, but the cache only holds cards plus the text of documents opened in the last 30 days. | ARCH p.4, p.7; SCR-p13 | — | **Local first, server second.** On each keystroke, query local FTS5 (cards' title, summary, key points and tags, plus cached full text) and render it. In parallel, call the server lexical endpoint and merge new documents in below, without reordering. Offline uses local only. |
| C-6 | **DOCX parser.** The pipeline table says Mammoth. The stack table says python-docx. | ARCH p.3, p.12 | — | Moot if C-7 is decided as recommended. |
| C-7 | **DOCX "pages".** The design says DOCX citations and viewer "open at the cited page". DOCX has no intrinsic pagination: pages exist only after a layout engine renders the file, and each renderer differs. | HO-2, HO-5 C | (a) Convert DOCX to PDF at ingest (LibreOffice headless). Pages, boxes, viewer and highlights then work like PDF; "Open in another app" opens the original. (b) Use section or paragraph locations for DOCX citations ("§3.2"). | OQ-2. Recommend **(a)**. One code path for viewer, highlight and citation; page numbers match what the user sees. Cost: about 0.5 GB larger worker image, a few seconds per file, and layout fidelity that can differ from Word. |
| C-8 | **Readiness vs stage order.** The pipeline runs Summarise (4) before Index (5). The card's stepper ends "Summarising → Ready". A summary failure must not block the document (DS-4). | ARCH p.3; DS-4 | — | After chunking, **summarise and embed run in parallel**. **Ready = text extracted + embeddings indexed.** Summary has its own status. The "Summarising…" stepper label covers both. A document is keyword-searchable as soon as Reading completes. See §5. |
| C-9 | **"Summarise once per unique file hash"** (cost control) vs "private by default" and "delete is real". | ARCH p.11 | (a) per user; (b) global cache by hash | **(a) per user only.** A global cache leaks whether another user has a file (instant-ready side channel) and keeps derived data after the owner deletes. OQ-10. |
| C-10 | **"Nothing is kept on our servers"** (deletion-complete screen) vs database and object-store backups and point-in-time recovery. | SCR-p41; ARCH p.11 | — | The copy must say backups expire within N days, or we use crypto-shredding (per-user data key destroyed on delete). OQ-9. |
| C-11 | **Notify transport:** "WebSocket / push". ARCH elsewhere standardises on SSE. | ARCH p.3, p.12 | (a) WebSocket; (b) per-user SSE event stream + APNs/FCM; (c) polling the delta endpoint | **(b).** SSE while the app is in the foreground (one transport, same infrastructure as Ask), APNs/FCM for the batch-ready notification, delta sync as the source of truth. Push lands in P3; until then, foreground SSE plus sync on resume. |
| C-12 | **Per-tenant encryption keys.** "Server-side keys per tenant." One KMS key per user is costly on AWS, and R2 has no per-object KMS. | ARCH p.11 | (a) Bucket-default SSE (S3/KMS single key, R2 default) + TLS; (b) envelope encryption with per-user data keys (enables crypto-shredding, C-10); (c) one KMS key per user | OQ-12. Recommend **(a) for MVP, design for (b)**: store a `key_ref` per user, and adopt (b) before public launch if C-10 is resolved by crypto-shredding. |

## 3. Gaps: things the sources need but don't specify

| # | Gap | Proposal (P) |
|---|---|---|
| GAP-1 | **Highlight geometry.** The viewer contract wants `pageBounds[]`. Parse yields "page text with bounding boxes", but the `chunk` entity has no geometry. Android's `PdfRenderer` before API 35 has no text layer, so client-side text search can't produce highlight boxes there. | Parse persists per-page **word boxes** (normalised 0–1 coordinates) in a compact per-document layout artefact. Chunks store char offsets into page text. Highlight rects and find-in-document are computed in **shared Kotlin**, drawn as overlays on natively rendered page bitmaps (Android `PdfRenderer`, iOS PDFKit). The artefact is cached offline with the file. Same behaviour on both platforms. ADR proposed. |
| GAP-2 | **Key-point page links** ("Excess … p.3", SCR-p23). PROC-4 summarises the first 8k tokens and returns no page refs. | Ask the summary call for supporting chunk ordinals per key point. Validate each against real chunks; drop the link if it fails validation. |
| GAP-3 | **Example questions** on Ask home "based on recent uploads". | Generate 2 questions per document in the summarise call. Ask home samples them from the latest Ready documents. |
| GAP-4 | **Citation verification depth.** "Verified before display" is undefined. | Tier 1, on the hot path: `[n]` must be in the provided set, and the chip snapshots that chunk's quote, page and heading. Tier 2, offline: an eval harness scores whether the cited passage supports the sentence (LLM judge plus human-labelled golden set), measured against the P2 exit criterion of 80%. Option: Claude's native citations feature returns exact cited spans from document blocks, which would tighten quote accuracy; spike in Stage 6 (see §6). |
| GAP-5 | **Delta sync mechanics.** | Every syncable row carries `change_seq bigint` from one global Postgres sequence, bumped by trigger. Deletes write a `tombstone(user_id, entity, id, change_seq)`. `GET /sync?since=<seq>` returns upserts and tombstones in order. Opaque cursor. |
| GAP-6 | **Offline-created records.** The user can rename or categorise while still uploading or offline (OFF-7). | The client generates a **UUIDv7 document ID** at pick time. The server accepts the client ID at upload initiation (idempotent). Edits go to a local outbox keyed by that ID. Conflicts resolve last-writer-wins **per field**, with server timestamps. |
| GAP-7 | **Upload sessions.** | `upload_session` table (S3 multipart upload ID, part size 5 MiB, parts done, expiry). Presigned part URLs; the API never proxies bytes. Abandoned uploads are cleaned up by an S3 lifecycle rule plus a reaper. |
| GAP-8 | **Server file-size and page ceilings.** The design forbids showing invented limits, but the server still needs safety limits. | Configurable hard ceilings (proposal: 200 MB, 2,000 pages). They surface only as a specific failure message, never as UI copy. OQ-11. |
| GAP-9 | **Language and FTS configuration.** Multilingual embeddings are planned, but tsvector needs a text-search config per language. | Store the detected `language` per document. Generate tsvector with the matching config when one exists, else `simple` (plus `unaccent`). Query both configs. |
| GAP-10 | **Share links** require a public, unauthenticated download endpoint. | `GET /s/{token}`: rate-limited, token has 128+ bits of entropy and is stored hashed, expiry and revocation enforced, then a 302 to a 5-minute signed URL. P3. |
| GAP-11 | **Plan and quota.** A `plan` field exists but there are no tiers. | v1: `plan='free'`, configurable per-user storage quota enforced at upload initiation. No billing. OQ-6. |
| GAP-12 | **Minimum OS versions.** | Android minSdk 28 (Credential Manager passkeys), target 36. iOS 16+ (passkeys, Compose Multiplatform support). OQ-7. |
| GAP-13 | **Research execution model.** Runs take 20–60 s and the user can leave ("Continue in background"). | A `research` BullMQ job with checkpointed stage outputs (sub-questions → passages → sections → synthesis). SSE progress. Retry resumes from the failed stage. |
| GAP-14 | **Push infrastructure** (APNs/FCM). | P3. Needs an Apple Developer account and a Firebase project (OQ-16). |
| GAP-15 | **Email** (receipts, codes or resets, export-ready). | A transactional provider behind an interface (SES, Postmark or Resend). A console or MailHog-style catcher locally. OQ-5. |

## 4. Data model review (ARCH p.6–7)

**Kept as documented:**
- `user`
- `category` (one level of nesting)
- `document`
- `document_category`
- `tag` and `document_tag` (source ai/user)
- `chunk` (with tsvector and GIN, HNSW, `embedding_version`)
- `conversation` and `message` (citations as jsonb)
- `research_note`
- `job`

**Changes and additions (proposals; full DDL comes in Phase 2 `database-design.md`):**

| Entity | Change | Why |
|---|---|---|
| `document` | Add `stage`, `failure_stage`, `failure_code`, `summary_status`, `index_status`, `title_source`, `user_edited` (field bitmask or json), `suggested_category_id`, `suggestion_state` (pending/accepted/skipped), `doc_type` (from summarise), `thumb_keys`, `blob_key`, `client_id`, `change_seq`, `deleted_at` | State machine (§5); CARD-5 edits survive re-processing; CAT-7 once-only prompt; sync |
| `document_page` *(new)* | `document_id, page_no, width, height, text, layout_ref` | Viewer text, find-in-document, highlight geometry (GAP-1), offline text cache |
| `chunk` | Add `user_id` (denormalised, for RLS and to filter inside the HNSW query), `char_start`/`char_end` per page, `token_count`; `embedding halfvec(1024)` or `vector(1024)` | Filters must apply **inside** the index (ARCH p.4). Storage (PERF-7). |
| `document_tag` | Add `confirmed bool` | HO-3 tag model |
| `conversation` / `message` | Split as two tables (ARCH lists them together). `message.retrieved` jsonb stores all passages shown in the passages sheet, cited or not. `message.status` (streaming/complete/partial/error). | ASK-5, ASK-8 |
| `citation` | Keep as jsonb on `message`, **with a quote snapshot**. `chunk_id` may dangle after delete; the client renders "source deleted". | ASK-14: text kept, source gone |
| `research_note` | Add `sections` jsonb, `status`, `checkpoint` jsonb, a search vector | RES-4, RES-5 |
| `job` | Add `queue`, `bull_job_id`, `started_at`, `finished_at`, `duration_ms`; unique (document_id, stage, attempt) | PROC-7 timing, observability |
| *new* | `upload_session`, `auth_identity` (email/apple/google), `passkey_credential`, `refresh_token`, `device` (push token), `share_link`, `export_job`, `feedback`, `tombstone`, `audit_event` (security-relevant actions only, no content) | Explicit features that have no entity in ARCH |

**RLS:**
- Every user-owned table gets `user_id` and a policy `USING (user_id = current_setting('app.user_id')::uuid)`.
- The API connects as a non-owner role without `BYPASSRLS`.
- Each request transaction runs `SET LOCAL app.user_id`.
- Workers use a separate role and also set `app.user_id` per job.
- Only purge and maintenance jobs use an audited bypass role.
- App-level ownership checks stay in place as defence in depth (RLS is not the only line).

## 5. Proposed document state machine

```mermaid
stateDiagram-v2
  [*] --> uploading: initiate (client id)
  uploading --> processing: upload complete, sha256 verified
  uploading --> failed: upload failed (resumable → stays uploading while retrying)
  processing --> processing: stage read → (summarise ∥ index)
  processing --> ready: text extracted AND embeddings indexed
  processing --> failed: read failed (password, corrupt, unsupported, too large)
  failed --> processing: retry (failed stage only)
  ready --> processing: reprocess (new embedding version / parser) — user edits preserved
  ready --> deleting
  failed --> deleting
  uploading --> deleting
  deleting --> [*]: purge job done (tombstone)
```

- `summary_status` (pending / done / failed_retrying) is **orthogonal**. A Ready card with a failed summary shows the "Summary unavailable right now" variant, and the background retry keeps going.
- `stage` maps to the stepper: `upload` → Uploading, `read` → Reading, (`summarise` ∥ `index`) → Summarising.
- Unsupported file types (not PDF or DOCX) go to `ready` with `file_type=other` and no text. They get the viewer's "unsupported" state (HO-5 #2) and are never sent to the queue.

## 6. AI provider notes (verified against current Claude API reference, 2026-10)

- ARCH's model classes map to current IDs: ingest **`claude-haiku-4-5`** (Haiku-class) and Ask/Research **`claude-sonnet-5-5`** (Sonnet-class). Both sit behind the provider abstraction and are set in config, never hard-coded.
- The Messages API has native **citations** on document content blocks (`char_location` for plain text, `content_block_location` for custom content). Each retrieved chunk could be passed as a document block to get exact cited spans instead of parsing `[n]` markers.
  - Caveat: citations can't be combined with structured-output format.
  - Their behaviour with streaming must be verified in a spike before we depend on it.
  - The `[n]`-marker approach in ARCH stays the baseline and is provider-neutral.
- **Zero data retention** is an account-level arrangement with Anthropic, not a request flag. Some top-tier models are not offered under ZDR, which is another reason to pin the documented Haiku and Sonnet classes. The embedding and re-rank providers need equivalent terms (OQ-8).
- **Embeddings** are not offered by Anthropic. ARCH names bge-m3 (self-host) or OpenAI text-embedding-3-small (which supports a 1024-dimension output). That is a second vendor and a second data-processing agreement (OQ-3).

## 7. Proposed repository structure

```
docvault/
├─ apps/
│  ├─ api/                 NestJS (TypeScript). REST + SSE, auth, orchestration, search + answer services, BullMQ producers and Node consumers
│  ├─ worker/              Python (uv). BullMQ consumer: parse, OCR, DOCX→PDF, layout, chunk, thumbnails
│  └─ mobile/              KMP Gradle build (opened directly in Android Studio)
│     ├─ shared/           domain, data (Ktor, SQLDelight, sync, upload queue), presentation state, design tokens
│     ├─ composeApp/       Compose Multiplatform UI (if OQ-1 = a)
│     ├─ androidApp/       Android entry, WorkManager, share target, BiometricPrompt, PdfRenderer
│     └─ iosApp/           Xcode project, share extension, PDFKit / VisionKit bridges
├─ packages/
│  └─ contracts/           openapi.yaml (generated from NestJS, committed), JSON Schemas for queue payloads + SSE events, golden fixtures
├─ infra/
│  ├─ docker-compose.yml   postgres+pgvector, redis, minio, mailpit (+ optional otel-collector)
│  └─ postgres/            init SQL (extensions, roles)
├─ eval/                   retrieval and citation eval sets + runner (no paid calls by default)
├─ docs/                   requirements, plans, ADRs, BUILD_STATUS
└─ .github/workflows/      per-component CI with path filters
```

**Why this layout:**
- **pnpm workspace** covers only `apps/api` and `packages/contracts`. Python and Gradle stay native: no Nx or Turborepo wrapping Gradle, which fights KMP and Xcode tooling.
- **Contracts:**
  - The OpenAPI spec is generated code-first from NestJS DTOs and committed. CI fails if it drifts.
  - Kotlin DTOs are hand-written with kotlinx.serialization and tested against the spec's example payloads. Generated Kotlin Multiplatform clients are low quality; hand-written ones plus contract tests are cheaper to maintain.
  - Queue payload JSON Schemas are the single source for TypeScript types and Python pydantic models (generated).
- **Independent deploys:**
  - The API and Python worker are separate container images.
  - The API image can also run in `worker` mode for the Node-side queues.
  - Mobile ships through the stores.

## 8. Queue boundary between Node and Python (risk R-07)

ARCH puts BullMQ on Redis and a Python worker "behind the queue". Proposed split:

| Queue | Consumer | Work |
|---|---|---|
| `ingest-read` | **Python** | Fetch the blob → validate → (DOCX→PDF) → per-page text + word boxes → OCR pages under 50 chars → layout artefact to S3 → `document_page` rows → structure-aware chunks → `chunk` rows → thumbnails ×3 |
| `ingest-summarise` | Node | One LLM call → validate → write card fields (respecting user edits) |
| `ingest-embed` | Node | Batch-64 embeddings → `chunk.embedding`, doc vector |
| `ingest-finalise` | Node | Readiness check → `ready` → SSE event → push batch |
| `delete`, `export`, `research`, `reprocess` | Node | — |

- All AI calls go through **one provider abstraction in TypeScript**.
- Python handles only file processing, where its libraries are strongest.
- Stage progression uses **BullMQ Flows** or an orchestrator listening to `QueueEvents`, decided in Phase 2.
- Python consumes with the official `bullmq` PyPI package. Its maturity is the main unknown, so **Stage 0 includes a spike**.
- Fallback if the spike fails: the Python worker pulls from a Postgres `job` table with `FOR UPDATE SKIP LOCKED`, and Node bridges BullMQ to that table.

## 9. Environment findings (this machine)

| Item | Found | Impact |
|---|---|---|
| CPU / OS | Intel x86_64, macOS 15.8.1, 32 GB, 12 cores | Fine. iOS simulator runs x86_64. |
| Docker | Installed, **daemon not running** | Start Docker Desktop before Stage 0 verification |
| Node | v25.6.1 (current, not LTS), pnpm present | Proposal: pin **Node 24 LTS** via `.nvmrc` for NestJS compatibility |
| Python | 3.13.15; no `uv` | Proposal: install `uv` (pinned interpreter 3.12 or 3.13) |
| Java | Only JDK 25 | KMP and Android Gradle builds should use Android Studio's bundled JBR 21 (`JAVA_HOME`) or a JDK 21 install. Verify in Stage 0. |
| Android | SDK at `~/Library/Android/sdk` (platforms to 36.1, build-tools 36.1), Android Studio installed; `ANDROID_HOME` unset | Set `ANDROID_HOME`; `local.properties` handles Gradle |
| iOS | Xcode 26.3 installed, but `xcode-select` points to Command Line Tools | **You must run** `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`; I can't (needs your password). iOS builds are blocked until then. |
| Figma | No Figma file was provided; the Figma connector is unauthenticated | Not needed: the HTML/PDF export plus handoff tokens are sufficient. Visual details below export resolution are taken from the token spec. |
| tesseract, psql | Not installed | Run inside containers; nothing needed on the host |
