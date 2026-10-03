# DocVault — Implementation Plan

Status: **Phase 2 final, awaiting your approval to start Stage 0.**
- Requirement IDs: `requirements.md`. Criteria: `acceptance-criteria.md`. Decisions: `decisions/`.
- Every stage ends by updating `BUILD_STATUS.md` with the commands run and their real outcomes.

## Principles

1. **Vertical slices with exit evidence.** "Code written" is not done.
2. **First full slice by Stage 3:** upload → store → read → searchable → visible and openable on the phone. This exposes architecture problems before most of the effort is spent.
3. **No paid services before Stage 4.** CI never calls paid APIs.
4. **Spikes before commitments:** Stage 0 proves the risky integrations (Python BullMQ client, FTS5 on Android, KMP toolchain on this Intel Mac) before features depend on them.
5. **Commits:** one branch per stage (`stage-N-<slug>`), small commits. Merge to `main` only when the stage's gates are green. I commit only when you ask, or when you tell me to commit as I go.

## MVP cut

| | Stages | Scope |
|---|---|---|
| **MVP** (internal dogfood) | 0–7 | Upload (Files), processing with summaries, cards, categories and tags with AI suggestions, keyword and meaning search, viewer with highlights, cited Ask, offline library, keyword search, queued uploads, single-document delete |
| **v1** (store release) | 8–12 | Profile and privacy (export, delete-all: needed for App Store account-deletion rules), passkeys and Apple/Google, push, share-sheet import, camera and Photos, Research mode, Similar documents, hardening, release preparation |
| **Later** | — | B-2 list (shared categories, web app, folder-name suggestions, comparison, outside knowledge) |

ARCH's 12-week estimate assumed 3–4 engineers. With one engineer plus me, expect the MVP line to take roughly as long as ARCH's whole v1. I'll report actual stage durations in `BUILD_STATUS.md` so the forecast stays honest.

---

## Stage 0 — Foundation and spikes

**Objective:** a reproducible monorepo where every component builds, tests and talks to local infrastructure. The three riskiest integrations are proven or have fallbacks chosen.

**Prerequisites**
- ✔ Docker running.
- ✔ Xcode selected.
- Approve ADR-0010 (PDF library) before Stage 2 (not blocking Stage 0).

**Creates and changes**
- Root:
  - `package.json`, `pnpm-workspace.yaml`
  - `.nvmrc` (Node 24 LTS)
  - `.editorconfig`, `.gitignore`, `.env.example`
  - `Makefile` (`make up`, `make test`, `make validate`)
- `infra/docker-compose.yml`: Postgres 16 + pgvector, Redis 7 (`noeviction`, AOF), SeaweedFS S3 with idempotent bucket bootstrap (ADR-0012), Mailpit. All with health checks.
- `infra/postgres/init/`: extensions, login roles.
- `apps/api`: NestJS 12 skeleton (ESM).
  - `ROLE` switch, zod config, pino logging, error envelope, request ID.
  - `/health/live` and `/health/ready`.
  - Drizzle connection per role; BullMQ producer.
  - Jest + Testcontainers harness; eslint and prettier.
- `apps/worker`:
  - uv project (Python 3.12), pydantic-settings, structlog;
  - bullmq consumer for a `spike` queue;
  - ruff, mypy, pytest;
  - Dockerfile with LibreOffice and Tesseract.
- `apps/mobile`: KMP project (official Kotlin/KMP-App-Template layout).
  - `shared` (logic + UI) + `androidApp` + `iosApp` (ADR-0001 notes).
  - `DocVaultTheme` from the HO-3 tokens (light and dark): colour, type, spacing, radius, sizes, motion.
  - Adaptive 4-tab navigation with placeholder screens; Koin; Ktor client to `/health/ready`.
  - Gradle on JBR 21.
- `packages/contracts`: codegen to TypeScript (`json-schema-to-typescript`) and pydantic (`datamodel-code-generator`); drift check.
- `.github/workflows/`: `api.yml`, `worker.yml`, `contracts.yml`, `android.yml`, `ios.yml` (manual or label-triggered).

**Spikes, each recorded in an ADR update**
1. **BullMQ Python (ADR-0005):**
   - retry and backoff;
   - `UnrecoverableError`;
   - lock renewal across a 5-minute job;
   - `kill -9` stalled-job recovery;
   - SIGTERM graceful shutdown;
   - Python enqueueing a Node-consumed job.

   Result: accept, or switch to the Postgres SKIP LOCKED fallback.
2. **FTS5 on Android (ADR-0011):** bundled SQLite on API 28 and 36 emulators, `bm25()`, the diacritics tokenizer, APK size delta.
3. **Toolchain (R-20):** Android debug build and iOS simulator build (x86_64 on this Mac) from the command line; Ktor on Darwin reaching the local API.

**Tests and evidence:** all eight Stage 0 criteria in `acceptance-criteria.md`, plus the three spike reports.

**Risks:** R-07, R-15, R-20, R-21.

---

## Stage 1 — Accounts, auth, RLS foundation

**Objective:** a user can sign in on both platforms with an email code. Every data access path is RLS-scoped and covered by the two-user authorisation harness.

**Depends on:** Stage 0.

**Creates and changes**

*API*
- Modules: `db/` (migration `0001_foundation` from the validated draft), `auth/`, `users/`, `categories/`, `common/cls-tx`, `common/idempotency`, `common/rate-limit`.
- `withUserTx`; definer-function lookups.
- OpenAPI generation committed to `packages/contracts/openapi.json`.

*Mobile*
- Onboarding, SignIn and SignIn-Error screens (SCR-p6–8; copy per ADR-0006).
- `SecureStore` actuals; `AuthRepository`; Ktor auth plugin with single-flight refresh.
- SQLDelight base schema; sign-out wipe.
- Design components: Button, TextField, Banner.

**Tests**
- Unit: token service, OTP, refresh rotation and reuse detection.
- Integration: auth flows with Mailpit, rate limits, X-1 and X-2 harnesses on `/me` and `/categories`, migration up/down/up.
- Mobile: ViewModel tests; Roborazzi baselines for the three screens; DTO contract test against OpenAPI examples.

**Evidence:** Stage 1 criteria; screen recordings of sign-in on the Android emulator and iOS simulator.

**Risks:** R-08.

---

## Stage 2 — Upload → processed document (slice part 1)

**Objective:** a PDF or DOCX picked on the phone is uploaded resumably, processed by the Python worker into pages, chunks, layout and thumbnails, and shown as a live-updating card. Failures, retries and delete behave per spec.

**Depends on:** Stage 1, ADR-0010 approval, OQ-10 and OQ-11 (defaults accepted unless you object).

**Creates and changes**

*API*
- Migration `0002_documents`.
- Modules: `storage/`, `uploads/`, `documents/` (state machine, retry, keep-file-only, delete), `sync/`, `events/` (SSE plus Redis bridge), `jobs/` (registry, reaper, purge processor).

*Worker*
- `pipeline/read.py`, `pdf/` (PdfBackend), `docx/convert.py`, `ocr/`, `lang/`, `chunking/`, `layout/`, `thumbs/`.
- Sandboxed child process.
- Fixture generator `apps/worker/tests/fixtures/make_fixtures.py`.

*Mobile*
- Library feed from SQLDelight; DocumentCard variants (Uploading, Processing, Failed×3, Scanned, Ready without summary).
- Add sheet → Files picker → Add-Picker (duplicate note).
- Upload queue: hashing, local thumbnail and page count, foreground part uploads with resume.
- SyncEngine and SSE events; processing-detail sheet; delete dialog; Select mode (delete only).

**Tests**
- Integration:
  - multipart upload against SeaweedFS (S3) (resume after a simulated drop);
  - dedupe;
  - full read stage on every fixture type, with permanent vs transient failures;
  - idempotent re-run;
  - delete during processing (no resurrection);
  - purge residue = 0;
  - reaper recovery;
  - sync concurrency.
- Mobile: queue state machine, SyncEngine tombstones and reset, card screenshots.

**Evidence:**
- On the emulator: upload 3 fixtures (one scanned, one password-protected), watch the stages, retry, delete.
- Residue-test output.

**Risks:** R-04, R-05, R-12, R-16.

---

## Stage 3 — Viewer + lexical search (slice part 2, **P1 exit**)

**Objective:** open any document at a page with highlights; find documents by keyword in under 2 s online and offline.

**Depends on:** Stage 2.

**Creates and changes**

*API*
- `search/` LexicalIndex: chunks plus title, filters, snippets with highlight offsets, notes scope stub.
- `documents/{id}/file`, `opened`.

*Mobile*
- `PdfPageRenderer` actuals (Android `PdfRenderer`, iOS CGPDF), tiling.
- Shared `HighlightResolver` and find-in-document; Viewer screen (page slider, states, origin bar).
- Viewer-Search; 30-day file and layout cache with `page_text_fts`.
- `card_fts`; Search screen (typing, filters sheet, no-results, offline banner); Search merge (Mode A, lexical part); back-restores-state.

**Tests**
- Geometry fixtures (IoU ≥ 0.8): single and two-column, rotated, OCR, DOCX rendition.
- Lexical ranking unit tests; filters-inside-query test.
- Search merge unit tests; screenshot tests.
- Device timing: keystroke to local results < 150 ms with 5k synthetic cards.

**Evidence:** the **P1 exit criterion**: 100 uploaded fixtures, each found by a distinctive phrase in the top 3 within 2 s on the emulator. Measured and recorded.

**Risks:** R-02, R-03, R-14.

---

## Stage 4 — Summaries, categories, tags

**Objective:** cards fill with summary, key points and AI tags; suggestion sheet; full category management.

**Depends on:** Stage 3; OQ-22 keys (Anthropic) for live checks. Tests use fakes.

**Work**
- `ai/`: interfaces, Anthropic adapter, fakes, metering (`0003_ai`), circuit breaker.
- `ingest-summarise` processor and ready rule.
- Suggestion endpoint; tags; category merge and order; bulk endpoint.
- Mobile:
  - card summary and key points; Review banner and badge;
  - Categorise sheet (once only);
  - Categories grid, manage screen (reorder with arrows and drag handle, rename, merge, nesting), move picker, empty category, Uncategorised;
  - viewer summary sheet with inline editing.

**Tests**
- Summary schema validation including malformed output and retry.
- `user_edited` preservation across reprocess.
- Suggestion once-only.
- Category depth and merge.
- Screenshots.
- Live smoke on 5 fixtures (opt-in), with cost recorded.

**Risks:** R-10, R-11.

## Stage 5 — Chunking quality, embeddings, hybrid retrieval

**Work**
- `ingest-embed` (batches of 64, versioned); HNSW migration; semantic endpoint with `exclude`; Mode A semantic tail on mobile ("Related by meaning", `relatedLabel`).
- RetrievalService Mode B (RRF k=60, Noop re-rank, grouping); query-embedding cache; lexical-only degrade.
- `eval/` harness and golden set v1; synthetic multi-tenant benchmark to set the exact-scan threshold and `ef_search`.

**Evidence:** recall@10 baseline recorded; search p95 on a 5k-document user recorded against the 400 ms budget.

**Risks:** R-06, R-17.

## Stage 6 — Ask with verified citations (**P2 exit**)

**Work**
- `answers/`: conversations and messages (`0004_ask`), prompt assembly, streaming CitationMarkerParser with sentence buffering and strict mode, not-found and gaps, partial on disconnect, feedback.
- Native-citations spike (ADR-0009).
- Mobile:
  - Ask home (scope control, suggestions, recent);
  - streamed answer with chips;
  - SourceReference popover; passages sheet;
  - citation → viewer → back with scroll restore;
  - error, partial and not-found states.

**Evidence:**
- **≥ 80% citation-support eval** (live, opt-in, cost shown first).
- Unanswerable precision ≥ 90%.
- Parser fuzz suite.
- First-token measurement.

**Risks:** R-01, R-09.

## Stage 7 — Offline and resilient uploads

**Work**
- `BackgroundUploader` actuals (WorkManager; background `URLSession` with per-part files); Wi-Fi-only toggle.
- Offline queue screen; outbox with per-field LWW.
- Offline banners; Connection-required states; saved answers offline (last 20).

**Evidence:** airplane-mode device checklist; kill-and-resume on both platforms; OFF-7 e2e.

**Risks:** R-12, R-13.

**— MVP line: internal dogfooding begins —**

## Stage 8 — Profile, privacy, data rights

Work:
- Profile and Privacy screens.
- Export job (resumable ZIP64).
- Reauth plus delete-all with account purge and receipt.
- Share links with the public resolver.
- Biometric app lock; offline-documents size; `0005_privacy`.

Needs: OQ-9 decision (backup copy).

## Stage 9 — Platform integrations and production auth

Work:
- Passkeys; Apple and Google sign-in; transactional email provider.
- APNs/FCM with batched notifications.
- iOS Share Extension and Android share target.
- Photos → PDF; camera scan (VisionKit, ML Kit).

Needs: OQ-5, OQ-15, OQ-16 accounts.

## Stage 10 — Research mode and Similar documents (**P3 scope**)

Work:
- Research job with checkpoints (`0006_research`), progress events, cancel and retry-from-step.
- Report screen; save as note; notes as cards and in search; PDF share.
- Similar documents (OQ-20).

## Stage 11 — Hardening

Work:
- Security review (OWASP API Top 10, MASVS-L1, IDOR sweep, upload fuzzing).
- k6 load tests at budgets; chaos tests (Redis, S3, AI outages).
- Observability dashboards and alerts; accessibility audit (VoiceOver, TalkBack, 200% type).
- Drag-to-tile; performance fixes.

## Stage 12 — Release preparation

Work:
- Hosting decision (OQ-19) and Terraform; staging and production deploys (with your approval and budget).
- CI/CD promotion; Fastlane.
- Operations runbook; backup and restore drill.
- Store checklists and privacy labels; known limitations; release acceptance checklist.

---

## Phase 2 deliverables (this phase)

| Deliverable | File |
|---|---|
| System architecture | `system-architecture.md` |
| Data flows (12) | `data-flows.md` |
| Security architecture | `security-architecture.md` |
| Database design + executable, validated draft schema | `database-design.md`, `database/` |
| API contract + machine-readable schemas and fixtures (validated) | `api-contract.md`, `packages/contracts/` |
| Background processing | `background-processing.md` |
| Testing strategy | `testing-strategy.md` |
| Deployment strategy | `deployment-strategy.md` |
| ADRs 0001–0011 | `decisions/` |
| This plan | `implementation-plan.md` |
