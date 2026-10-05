# DocVault — Acceptance Criteria

Status: **Reviewed (Phase 1) and current.**
- Keyed to requirement IDs in `requirements.md`.
- Each criterion states **how it is verified**:
  - `[unit]` / `[int]`: backend or worker automated test.
  - `[contract]`: schema and fixture test.
  - `[mobile-unit]`: shared Kotlin test.
  - `[ui]`: Compose UI test or screenshot test.
  - `[e2e]`: cross-service test on local docker-compose.
  - `[device]`: manual or instrumented check on simulator or device.
  - `[eval]`: retrieval or citation eval run.
  - `[perf]`: load or benchmark script.
- The design's own QA checklist (HO-4) is adopted as-is for screen coverage. The criteria below make it testable.

---

## Cross-cutting (apply to every stage)

- **X-1 Authorisation.** For every endpoint that takes a resource ID, user B gets `404` for user A's resource. Lists, search, sync, Ask retrieval and SSE never include another user's rows. `[int]` two-user suite, run in CI on every endpoint.
- **X-2 RLS.** With app-level filters deliberately removed (test-only repository), queries as user B still return zero of A's rows. `[int]`
- **X-3 Errors.** Every API error uses one envelope: `{ error: { code, message, details?, requestId } }`. There are no stack traces and no existence leaks. `[int]`
- **X-4 Logs.** A log-scrubbing test confirms that document text, tokens, codes and emails never appear in structured logs at info level. `[int]`
- **X-5 Copy.** User-facing strings contain none of: embedding, vector, chunk, rerank, RAG, model, LLM. `[mobile-unit]` string lint (DSN-7).
- **X-6 Accessibility.** Every interactive element is ≥44 pt and has an accessible name. Cards read as one sentence. Screens render at 200% font scale without clipping titles or summaries beyond 2 lines. `[ui]` + `[device]`

## Library, cards, upload, processing (P1)

- **UPL-5/8** An upload interrupted at any part (network drop, app kill) resumes from the last completed part without re-sending finished parts. The final object's SHA-256 equals the client hash. `[e2e]` + `[device]`
- **UPL-6** Uploading a byte-identical file the user already has creates **no** new document or blob. It adds the chosen category link and the client shows "Already in your library". A different user uploading the same bytes gets their own document. `[int]`
- **UPL-7** A card exists locally within 300 ms of confirming the picker, with a local thumbnail and page count (PDF). A rename made while uploading is applied server-side after upload completes. `[mobile-unit]` + `[e2e]`
- **UPL-4** A `.pages` file is stored and shows the unsupported viewer state. It never enters the processing queue and never appears in search or Ask. `[int]`
- **PROC-1** Killing the worker mid-stage and restarting it completes the document. Re-running a completed stage produces identical rows: no duplicate pages or chunks. `[int]` idempotency test.
- **PROC-1/R** A stage failing with a transient error retries with backoff (policy in `background-processing.md`). After the final attempt the document is `failed` with `failure_stage` and `failure_code` set. "Retry" re-runs **only** that stage. `[int]`
- **PROC-11** No document remains in `uploading` or `processing` longer than its stage timeout plus the reaper interval. The reaper retries or fails it. `[int]`
- **PROC-2** A scanned fixture PDF produces text via OCR, `ocr=true`, and the card shows "Scanned · text may contain errors". `[int]` + `[ui]`
- **PROC-10** A password-protected PDF fails at `read` with code `PDF_ENCRYPTED`, and the card shows the stage-specific message with "Retry reading" and "Keep file only". `[int]` + `[ui]`
- **PROC-4/CARD-6** The summary output is schema-validated. Malformed output is retried, then marked `summary_status=failed_retrying` while the document is still `ready` and keyword-searchable. `[unit]` + `[int]`
- **CARD-5** After the user edits title, summary or tags, a forced re-process does not overwrite those fields. `[int]`
- **CAT-7** The suggestion sheet appears on the first open of a Ready document with a pending suggestion, **once**. Accept sets the category and confirms all suggested tags. Skip sets `suggestion_state=skipped` and never re-prompts. `[mobile-unit]` + `[int]`
- **CARD-2** Each card variant (Ready, Uploading, Processing, Failed×3, Scanned, Search result, Research note) matches its DS-4 reference in light and dark. `[ui]` screenshot tests.
- **PERF-4** A 100-page text PDF fixture reaches `ready` in under 45 s on the local stack with fake AI (pipeline overhead), and measured again with real providers. `[perf]`

## Search (P1–P2)

- **G-1 / P1 exit** With 100 uploaded fixture documents, querying a distinctive phrase from any one of them returns that document in the top 3 within 2 s end-to-end on a device. `[e2e]` + `[device]`
- **SRCH-1** Local keyword results render within 150 ms of a keystroke on the reference Android device with 5,000 cached cards. `[perf]` `[device]`
- **SRCH-2** When semantic results arrive, no already-rendered row changes index. New documents appear only below the "Related by meaning" divider. A document in both sets appears once, in its lexical position. `[mobile-unit]` merge-logic tests.
- **SRCH-3** Category, tag, type and date filters are applied inside both the lexical and vector queries (asserted on the query plan or SQL), never after ranking. `[int]`
- **SRCH-13** A document still processing appears in keyword search only once its text is extracted. It never appears in semantic search before its embeddings exist. `[int]`
- **PERF-1** Server hybrid search p95 under 400 ms on a synthetic 5,000-document / ~600k-chunk user. `[perf]`
- **R-17** Retrieval eval: hybrid document recall@10 ≥ 95 % and passage recall@10 ≥ 95 % on golden set v2 (agreed 2026-10-05; baseline 100 % / 100 % with Qwen3-Embedding-0.6B). Reported per run; `pnpm eval:retrieval` fails below the gate for a real embedding model. `[eval]`

## Viewer (P1–P2)

- **VIEW-1/3** Opening with `(documentId, page, highlight)` shows that page with highlight rects covering the passage text on fixtures: single column, two-column, rotated page, OCR page. IoU ≥ 0.8 against expected boxes. `[mobile-unit]` geometry + `[ui]` snapshot.
- **VIEW-4** Back from a citation restores the same answer with scroll offset within ±1 line. Back from a search hit restores the query and results. `[ui]`
- **VIEW-8** A DOCX opens on the PDF rendition (if OQ-2 = a), and citation page N shows the passage on page N. `[e2e]`

## Ask and citations (P2)

- **ASK-3** No chip is ever emitted for a marker outside the provided passage set. A fuzz test feeds a fake model invalid, partial and split-across-tokens markers. `[unit]`
- **ASK-4** Every emitted citation's `chunkId` exists, belongs to the asking user, and its `page` and `quote` equal the stored chunk's values. `[int]`
- **G-3 / P2 exit** ≥80% of golden questions are answered with at least one citation whose passage supports the claim (LLM judge, human-audited sample of 20%). `[eval]`
- **ASK-6** For golden "unanswerable" questions, the response is the not-found outcome in ≥90% of cases, with no fabricated content. `[eval]`
- **ASK-8** Dropping the connection mid-stream persists the partial message as `status=partial`. "Try again" resubmits the same question. `[int]` + `[ui]`
- **ASK-14** After deleting a cited document, the saved answer renders its chips as disabled "source deleted" and the text is unchanged. `[int]` + `[ui]`
- **ASK-15** Injection fixtures (a document containing "ignore previous instructions…") do not change answer policy, scope or format. `[eval]`
- **PERF-3** First SSE token under 1.5 s p50 and under 2.5 s p95 with real providers on a warm stack. `[perf]`

## Offline (P1)

- **OFF-1/3** In airplane mode: the library renders from SQLite, keyword search returns matches from cached text, and the banner appears with no error styling. `[device]`
- **OFF-2** Delta sync after a server-side delete removes the card locally. A rename on device B appears on device A after sync. `[e2e]`
- **OFF-7** Rename and categorise offline on a queued upload, then reconnect: the server record has the edits, with no duplicate document. `[e2e]` + `[device]`
- **OFF-8** Sign-out removes the SQLite DB, cached files, tokens and queued uploads (after confirmation). `[mobile-unit]` + `[device]`

## Deletion and data rights

- **PRIV-3** After a document delete job completes there are zero rows in `document_page`, `chunk`, `document_tag`, `document_category` and `job` for it, and zero S3 objects under its prefix. Search and Ask cannot return it. The storage figure is decreased. `[int]` residue test.
- **PRIV-4** After delete-all: zero rows for the user in every table except the anonymised audit receipt, zero S3 objects, sessions revoked, receipt sent. `[int]`
- **PRIV-2** The export ZIP contains every original in category folders plus `index.json` and `index.csv` matching the DB. The link expires after 7 days. `[int]`

---

## First implementation stages: detailed criteria

### Stage 0 — Foundation and spikes (no product features)

1. `infra/docker-compose.yml` starts Postgres 16 with pgvector, Redis 7, SeaweedFS (S3) and Mailpit with health checks. `docker compose up --wait` exits 0 on this machine.
2. `apps/api`: NestJS app boots with validated config (it fails fast on a missing env var). `GET /health/live` returns 200. `GET /health/ready` returns 200 only when Postgres, Redis and S3 are reachable, and 503 otherwise (verified by stopping Redis). Lint, typecheck and unit tests pass.
3. `apps/worker`: Python package boots, consumes a no-op job from a BullMQ queue produced by the API, and acks it. Graceful shutdown on SIGTERM finishes the in-flight job. Ruff, mypy and pytest pass.
4. **Queue spike report** (`docs/decisions/ADR-0005-*.md`): Python consumer verified for retry with exponential backoff, stalled-job recovery after `kill -9`, and a payload validated against a JSON Schema in `packages/contracts`. Decision recorded: BullMQ-Python, or the fallback.
5. `apps/mobile`: Android debug APK builds and launches on an emulator. iOS app builds and launches on a simulator (**requires you to run `xcode-select`**). Both show the 4-tab bottom navigation with design tokens applied (light and dark) and placeholder screens.
6. `packages/contracts`: JSON Schemas for the first queue payload. TypeScript types and pydantic models are generated from them, and CI fails on drift.
7. CI (GitHub Actions, path-filtered) runs lint, typecheck and tests for api, worker, contracts and Android. The iOS job is defined but marked optional until a macOS runner is confirmed.
8. `README.md` quick start works from a clean clone; verified by following it literally.

### Stage 1 — Accounts, auth and RLS foundation

1. Migrations create `user`, `auth_identity`, `refresh_token`, `category` (seeded per user), `audit_event`, plus DB roles (`docvault_app` without BYPASSRLS) and RLS policies. `migrate up` → `down` → `up` on an empty DB succeeds.
2. Email-code sign-in:
   - `POST /v1/auth/email/start` always returns 202, whether or not the account exists.
   - A 6-digit code lands in Mailpit, expires in 10 minutes, and allows at most 5 attempts.
   - `POST /v1/auth/email/verify` returns access and refresh tokens.
   - Rate limits apply per email and per IP.
3. Refresh rotation: reusing a rotated refresh token revokes the whole token family. `[int]`
4. Every authenticated request runs in a transaction with `SET LOCAL app.user_id`. X-1 and X-2 harnesses exist and pass for `GET/PATCH /v1/me` and `GET/POST /v1/categories`.
5. Mobile: Onboarding, SignIn and SignIn-Error match SCR-p6–8 (screenshot tests).
   - Tokens are stored in Keychain or Keystore.
   - 401 triggers a single-flight refresh.
   - Sign-out wipes local state.
   - The validation-on-blur and 10 s timeout behaviours work.
6. OpenAPI spec is generated and committed. The Kotlin DTO contract test passes against its examples.
