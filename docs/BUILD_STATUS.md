# DocVault — Build Status

Last updated: 2026-10-03

**Repositories (2026-10-03):** the monorepo was split, with history kept, into [doc-vault-backend](https://github.com/bawocode/doc-vault-backend) (API, workers, contracts, infra, docs: this repo) and [doc-vault-mobile](https://github.com/bawocode/doc-vault-mobile) (the app; `apps/mobile` moved to its root, with API contracts vendored in `contracts/`). Paths such as `apps/mobile/...` in the records below refer to the mobile repo.

Statuses: Not started · In progress · Blocked · Implemented, awaiting verification · Verified · Complete

| Phase / Stage | Status | Notes |
|---|---|---|
| Phase 1 — Discovery | Complete | — |
| Phase 2 — Planning | Complete | Approved 2026-10-03 |
| **Stage 0 — Foundation and spikes** | **Verified locally, two items open** | iOS simulator launch (needs Apple silicon) and CI execution (no git remote yet). See below. |
| **Stage 1 — Accounts, auth, RLS** | **Verified locally, CI not run** | See below. iOS launch is waiting on CI (Apple-silicon runner). |
| **Stage 2 — Upload → processed document** | **Verified locally, gaps listed, CI not run** | Branch `stage-2-documents`. See below. |
| Stage 3 — Viewer + lexical search | Not started | Next |
| Stages 4–12 | Not started | See `implementation-plan.md` |

## Stage 2 record (branch `stage-2-documents`)

### What was built
- **API:** migrations 0002/0003 (documents, pages, chunks, tags, links, jobs, upload sessions; RLS FORCE; triggers), resumable multipart uploads with per-user SHA-256 dedupe, document state machine (retry, keep-file-only, delete), `/v1/sync` (xid8 cursor, tombstones, `410 SYNC_RESET`), SSE `/v1/events` over Redis, queues with dot-separated deterministic job IDs, purge processor, reaper, readiness rule with `SUMMARIES_ENABLED`/`EMBEDDINGS_ENABLED` (both off until Stages 4/5).
- **Python worker:** the `ingest-read` stage following the stage protocol, with:
  - SHA-256/size check;
  - magic-byte sniffing;
  - DOCX zip-bomb checks, then **Gotenberg** rendition (ADR-0013);
  - PDFium extraction in a spawned child process with limits;
  - Tesseract OCR below 50 chars per page;
  - headings from the outline, else a font-size heuristic;
  - structure-aware chunking with exact page offsets;
  - layout artefact v1, thumbnails and language detection to `regconfig`.

  Permanent failures are classified; transient ones retry, and the final attempt records `READ_FAILED`.
- **Mobile:** SQLDelight library mirror (v1→v2 migration), SyncEngine, SSE client, Add sheet → system picker → Add-Picker, and a foreground resumable upload queue. The Add-Picker stages a copy, hashes it, reads the page count, renders a local thumbnail and shows a duplicate note. The upload queue supports pause/resume, network retry, expired-URL refresh and resume from the server's ListParts. Also: card variants, processing-detail sheet, delete dialog, Select mode, pull to refresh, and thumbnails with an LRU and disk cache. Android and iOS platform code included.

### Acceptance criteria (`acceptance-criteria.md`, Library/Deletion sections)

| Criterion | Status | Evidence |
|---|---|---|
| UPL-5/8 resume without re-sending parts | **Partly verified** | `UploadQueueTest`: resume from server parts, dropped connection, expired URL. On the emulator, four uploads stuck on an unreachable S3 host resumed on their own once the host was fixed. **Not done:** app-kill-mid-upload on a device. Server-side hash check: `HASH_MISMATCH` in the read stage. |
| UPL-6 dedupe | **Verified** | `uploads.int-spec.ts` (same user links categories, other user gets their own copy); mobile duplicate note (Add-Picker screenshot, `UploadQueueTest`) |
| UPL-7 local card, thumbnail and page count | **Partly** | Card appears on confirm, with page count from the phone and a local thumbnail (Android PdfRenderer; iOS PDFKit compiled only). **Not done:** the 300 ms measurement; rename-while-uploading. |
| UPL-4 unsupported types | **Partly** | The API stores `other` without queueing it. The mobile picker only offers PDF/DOCX, so the unsupported viewer state isn't reachable yet (viewer is Stage 3). |
| PROC-1 idempotent re-run; worker kill | **Partly** | `ingest-read.int-spec.ts`: a re-delivered job is a no-op and chunk rows are unchanged. Worker-kill redelivery relies on BullMQ stall recovery (Stage 0 spike); **not** re-tested with the real read stage. |
| PROC-1/R transient retry → final failure | **Implemented, not integration-tested** | Logic in `read/pipeline.py`; unit-level only |
| PROC-11 reaper | **Verified** | `documents.int-spec.ts` reaper test (lost read re-queued, stuck read timed out, uploads expired, purges re-queued) |
| PROC-2 scanned → OCR, card note | **Verified** | `ingest-read.int-spec.ts` (`ocr=true`, text found); emulator screenshot |
| PROC-10 encrypted → `PDF_ENCRYPTED`, stage message with both actions | **Verified** | Integration test plus emulator: retry created attempt 2, which failed the same way |
| CARD-2 variants, light/dark | **Partly** | Roborazzi baselines for Uploading, Processing (read and summarise), Failed (password), Scanned, Ready (PDF/DOCX), Select mode, Add-Picker, light and dark. Search-result and research-note variants belong to later stages; the other failure variants are covered by unit tests, not screenshots. |
| PRIV-3 purge residue | **Verified** | `documents.int-spec.ts` residue test. Emulator: deleting the failed card left 0 rows (document, pages, chunks, jobs), 0 objects under its prefix, and 1 tombstone. Delete during processing: `ingest-read.int-spec.ts`. |
| X-1/X-2 for the new endpoints | **Verified** | `authz.int-spec.ts` route sweep (all authenticated routes 401 anonymously); cross-user tests in the documents and uploads specs |
| X-4 logs, X-5 copy lint, X-6 200 % font, PERF-4 | **Not done** | Carried forward |

### Verification executed (after the last change)

| Area | Command | Result |
|---|---|---|
| API static | lint, typecheck, prettier | clean |
| API unit | `pnpm test` | **36/36** |
| API integration | `pnpm test:int` | **63/63** across 12 files, **twice in a row**. Includes the end-to-end read stage: real Python worker subprocess, Gotenberg, Tesseract, upload → Ready, DOCX, OCR, encrypted/corrupt/type-mismatch, re-delivery, delete-during-read. |
| OpenAPI / contracts | `openapi:check`, `contracts:check` | current; 13 REST fixtures valid |
| Worker | ruff, ruff format, mypy, pytest | clean / clean / clean / **30/30** (OCR via Docker shim, Gotenberg on :53000) |
| Mobile JVM | `testAndroidHostTest`, `verifyRoborazziAndroidHostTest` | **56/56**; 11 screenshot baselines match |
| Mobile iOS | `compileKotlinIosArm64` | success (not run: no Apple-silicon machine) |
| **Android end-to-end** | Emulator → local stack (API, Node worker, Python worker, Gotenberg, Tesseract shim) | Sign-in → picked 4 files (PDF, scan, password-protected PDF, DOCX) → Add-Picker (category Work) → upload → 3 Ready (scan marked scanned, DOCX converted, thumbnails) and 1 Failed with the password message → Retry reading (attempt 2, same code) → delete → residue zero |

### Bugs found and fixed in Stage 2
1. **BullMQ rejects `:` in custom job IDs**, so the documented IDs were unusable. They are now dot-separated everywhere (contracts, docs, code).
2. **The documented zip-bomb ratio (10×) rejected ordinary Word files**, which expand about 22×. It is now 100×, with the 500 MB cap unchanged (ADR-0013).
3. **Presigned URLs were signed for `localhost:58333`**, which the emulator can't reach. Added `S3_PUBLIC_ENDPOINT`, used only for signing.
4. **Deleting a failed document returned 500**: the `documents_failed_has_stage` check was violated. Fixed, with a regression test.
5. **Mobile thumbnails never loaded**: the 302 went through the generic error handling. Fixed, with a test.
6. **Idle pg pool clients crashed the process** on server-side termination (`57P01`). Pools now handle `error` events.
7. **Test harness race:** a connection during Postgres' post-initdb restart failed suites intermittently. The harness now waits for stable connections.
8. **One intermittent failure is unexplained:** the delete/residue test failed once in a full run on a heavily loaded machine (emulator plus local stack running). It passed alone right after and in both later full runs. Watch it in CI.

### Deviations and decisions recorded
- **ADR-0013 (needs your confirmation):** DOCX→PDF runs in a Gotenberg sidecar instead of LibreOffice inside the worker image. Also records the 100× zip-ratio limit.
- `S3_PUBLIC_ENDPOINT` (local/dev only; unset in production).
- Uploads are foreground-only in Stage 2, as planned. Background transfer (WorkManager/URLSession) comes later.
- Deletion is optimistic: if the request fails, the card is restored with a snackbar. There is no offline delete outbox yet.
- The Add sheet offers only "Choose from Files". Photos and camera import come in later stages.

### Outstanding (carried)
- CI has never run (no git remote).
- iOS: picker, staging (CoreCrypto/PDFKit) and the app are compiled but unexercised.
- Gaps marked **Partly** / **Not done** in the table above.
- Kotlin lint (ktlint/detekt) is not wired yet.
- Python progress `detail` events (converting/ocr) are not emitted yet, so cards show the generic "Reading the text".
- Design review items from Stage 1 remain.

## Stage 1 record (branch `stage-1-auth`)

### Acceptance criteria (`acceptance-criteria.md`, Stage 1)

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Migrations create the foundation tables, roles' grants and RLS; up → down → up on an empty DB | **Verified** | `test/migrations.int-spec.ts`, run as the **non-superuser owner role**; checksum-tamper test. Applied to the compose DB with `ROLE=migrate`. |
| 2 | Email code: start always 202; 6 digits; 10 min TTL; 5 attempts; rate limits; verify issues tokens; the code lands in Mailpit | **Verified** | `test/auth.int-spec.ts` (11 tests) and `test/mail-delivery.int-spec.ts` (real SMTP → Mailpit → verify) |
| 3 | Refresh rotation; reuse revokes the family | **Verified** | Rotation, reuse-revokes-family, concurrent same-token race (at most one wins, family revoked), logout per family |
| 4 | Every request scoped with `app.user_id`; X-1 and X-2 harnesses pass for `/me` and `/categories` | **Verified** | `test/authz.int-spec.ts`: cross-user API checks; every authenticated route in the generated OpenAPI → 401 anonymously (7 routes); RLS-only SQL as `docvault_api`; the app role can't read audit or bypass RLS |
| 5 | Mobile Onboarding / SignIn / SignIn-Error match SCR-p6–8; Keychain/Keystore; single-flight refresh on 401; sign-out wipe; blur validation; 10 s timeout | **Verified (Android); iOS compiled only** | 7 Roborazzi baselines (light/dark); 30 JVM host tests; emulator end-to-end (below). iOS framework, Keychain cinterop and tests compile and link; **not run** (no Apple-silicon machine). |
| 6 | OpenAPI generated and committed; Kotlin DTO contract test passes | **Verified** | `packages/contracts/openapi.json` with `openapi:check`; real responses validated against it (`test/contract.int-spec.ts`, including no undeclared fields); `ContractFixturesTest` decodes the shared fixtures strictly |

### Verification executed

| Area | Command | Result |
|---|---|---|
| API lint / types / format | `pnpm lint && pnpm typecheck && prettier --check` | clean |
| API unit | `pnpm test` | **31/31** (config, tokens incl. rotation, alg=none and expiry, crypto, settings merge, error envelope, readiness) |
| API integration | `pnpm test:int` | **36/36** across 8 files (auth, authz X-1/X-2, migrations, Mailpit delivery, OpenAPI contract, health, S3 multipart, BullMQ interop) |
| OpenAPI drift | `pnpm openapi:check` | up to date |
| Drizzle drift | `drizzle-kit generate` | "No schema changes" |
| Contracts | `pnpm contracts:check` | codegen current; 7 REST fixtures valid; validator rejects missing, extra, nested-extra, wrong-type and bad-envelope payloads |
| Worker | `ruff`, `mypy`, `pytest` | clean / clean / 6/6 |
| Draft schema | `make validate-schema` | 11/11 (after the ALTER OWNER fix) |
| Mobile JVM | `./gradlew :shared:testAndroidHostTest :shared:verifyRoborazziAndroidHostTest` | **30/30**; screenshots match |
| Mobile iOS | `linkDebugFrameworkIosSimulatorArm64`, `compileTestKotlinIosSimulatorArm64` | success |
| **Android end-to-end** | Emulator API 36.1 → local API (real signing keys) → Mailpit | Code requested in-app arrives by SMTP; verify signs in (server: user, 4 sample categories, 1 session, android device row); session survives force-stop; sign-out revokes the family server-side; secure store empty; on-device `account` table 0 rows |

### Bugs found and fixed in Stage 1

1. **`ALTER FUNCTION … OWNER TO docvault_auth` fails for a non-superuser.** The new owner needs `CREATE` on the schema at that moment. The Phase 2 draft was validated as superuser, which hides it. Fixed in the migration and the draft.
2. **Requests arriving before Redis connected returned 500** (the fail-fast connection from Stage 0). The app now waits for Redis on boot (bounded), and Redis failures in auth return 503 with copy.
3. **Client-supplied device IDs could collide across users** (the upsert would hit a row hidden by RLS). The install ID is now unique per user, with a server-generated primary key.
4. **TextField label and field were both announced by TalkBack.** The visual label is now hidden from accessibility.
5. **`applyEnv` wrote the string "undefined" into `process.env`** (test support).
6. **The Kotlin common test used JVM-only `String.format`** (caught by compiling tests for iOS in Stage 0; kept in mind).

### Deviations and decisions recorded

- **ADR-0007:** explicit `withUserTx` instead of interceptor + CLS; own migration runner; OpenAPI built from the `tsc` output (esbuild has no decorator metadata).
- **ADR-0006:** a code-entry screen added as a design proposal; Apple/Google/passkey hidden until Stage 9; access tokens stay valid up to 15 min after logout.
- **ADR-0011:** SQLDelight on the bundled androidx SQLite on both platforms via `sqldelight-androidx-driver`.
- **OpenAPI is committed as JSON** (`openapi.json`), not YAML.
- Tombstones table and category tombstone trigger shipped in Stage 1 (categories are synced entities).

### Open items

- **CI has never run:** no git remote yet. Includes the iOS simulator launch (`ios.yml`) and Linux-rendered Roborazzi baselines; fonts may differ from macOS and need a one-time re-record on CI.
- **Code-field keypad:** the app declares a numeric input type (`inputType=0x2`, confirmed via `dumpsys input_method`), but the emulator's Gboard showed its alphabetic layout. Check on a physical device.
- Design review needed: the code-entry screen; dark-theme tint and category values; "slate" swatch.
- Kotlin lint (ktlint/detekt) is in the testing strategy but not wired yet. Stage 2.
- The emulator was intermittently unresponsive (System UI / Launcher ANRs) under host load; not an app issue.

## Stage 0 record (branch `stage-0-foundation`)

### Acceptance criteria (from `acceptance-criteria.md`)

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Compose stack healthy; `up --wait` exits 0 | **Verified** | `docker compose up --wait` → exit 0; `make up` → exit 0 (bucket init is idempotent) |
| 2 | API boots with validated config; live/ready; 503 when Redis down; lint, types, tests | **Verified** | See "Verification executed" below |
| 3 | Python worker consumes a job produced from Node, acks it, graceful SIGTERM; ruff, mypy, pytest | **Verified** | Interop spike tests 1 and 6; `uv run pytest` 6/6; ruff and mypy clean |
| 4 | Queue spike report (ADR-0005) | **Verified: accepted** | 7/7 in 3 consecutive runs; results table in ADR-0005 |
| 5 | Android debug APK builds and launches with 4-tab nav and tokens in light and dark | **Verified** | Emulator API 36.1: Library and Profile screenshots, dark mode, diagnostics row "connected" and "redis unavailable" against the local API |
| 5 | iOS app builds **and launches on a simulator** | **Build verified; launch blocked** | `xcodebuild` arm64 simulator → BUILD SUCCEEDED (arm64, iOS 16.0). It can't launch on this Intel Mac: Compose Multiplatform ≥ 1.11 has no x86_64 simulator artifacts. `ios.yml` launches it on an Apple-silicon runner, but has **not run yet**. |
| 6 | Contracts codegen (TypeScript + pydantic) with drift check | **Verified** | `pnpm contracts:check`; the worker contract test consumes the same fixtures |
| 7 | CI workflows for api, worker, contracts, android, ios | **Implemented, not executed** | 5 workflows written. The repository has no remote, so nothing has run in CI. |
| 8 | README quick start works from a clean clone | **Verified** | Fresh `git clone`, followed literally. It found two problems, both fixed: pnpm 12 frozen install failed on undecided build scripts (now explicitly denied), and the SDK-location step was undocumented. |

### Verification executed (real commands, outcomes)

| Area | Command | Result |
|---|---|---|
| Infra | `make up` | exit 0; Postgres 16 + pgvector 0.8.7, Redis 7.4, SeaweedFS 4.48, Mailpit healthy |
| API lint | `pnpm lint` (oxlint, type-aware) | clean; a probe confirmed it fails on floating promises |
| API types | `pnpm typecheck` | clean |
| API unit | `pnpm test` (Vitest) | **16/16** |
| API integration | `pnpm test:int` (Testcontainers) | **12/12**: health (3), S3 presigned multipart on SeaweedFS (2), BullMQ interop (7) |
| API runtime | `node dist/main.js` against compose | live 200; ready 200 → 503 `{redis: fail}` → 200 after restart; missing env → exit 1 listing variable names only |
| Worker | `uv run ruff check . && uv run mypy && uv run pytest` | clean / clean / **6/6** |
| Contracts | `pnpm contracts:check` | generated output up to date; all fixtures valid, all 7 negatives rejected |
| Mobile JVM tests | `./gradlew :shared:testAndroidHostTest` | **6/6** (token contrast light + dark, published-ratio floors, health client ×3) |
| Mobile iOS compile | `./gradlew :shared:linkDebugFrameworkIosSimulatorArm64 :shared:linkDebugFrameworkIosArm64 :shared:compileTestKotlinIosSimulatorArm64` | success (it caught a JVM-only `String.format` in common test code, now fixed) |
| iOS app | `xcodebuild … -sdk iphonesimulator ARCHS=arm64` | BUILD SUCCEEDED |
| Android app | `./gradlew :androidApp:assembleDebug`, install, launch on emulator | renders; reaches the API |
| FTS5 spike | `./gradlew :androidApp:connectedDebugAndroidTest` | 2/2: platform SQLite on API 36 has **no FTS5**; bundled 3.50.1 has FTS5, bm25, diacritics, prefix (ADR-0011) |
| Worker image | `docker build apps/worker` | **Not verified**: the build containers have no IPv4 route on this network (see Environment). CI job written, not run. |

### Bugs found by the tests and fixed in Stage 0

1. **Every presigned upload fails with `BadDigest`.** AWS SDK v3's default CRC32 checksum is computed over an empty body at signing time. This affects real S3 too. Fixed with `requestChecksumCalculation: 'WHEN_REQUIRED'`.
2. **ioredis floods unhandled error events and `quit()` hangs** while Redis is down. Fixed with an error listener, a fail-fast general connection, and `disconnect()` when not connected.
3. **Request IDs logged as "unknown".** pino-http runs before Nest middleware. Fixed by generating the ID in the logger and reusing it in the middleware.
4. **`uv run` forks Python as a child process**, so SIGTERM and SIGKILL hit uv and orphaned workers (7 orphans found and killed). The harness and container now run the venv interpreter directly.
5. **Weak TypeScript types from the payload schema** (`allOf` placeholders became `unknown`). Restructured to shared `$defs` refs.
6. **pnpm 12 frozen install fails** on undecided build scripts, which would also fail CI. Scripts are now explicitly denied.

### Deviations from the plan (all recorded in ADRs or docs)

- **NestJS 12 is ESM-only.** The API follows the official ESM template: Vitest instead of Jest, oxlint instead of ESLint, `.js` import specifiers. `testing-strategy.md` updated.
- **TypeScript pinned to 6.0.x.** TS 7 isn't supported yet by the Nest CLI (`~6.0.2`) or typescript-eslint (`<6.1`).
- **SeaweedFS replaces MinIO** for local/CI S3 (ADR-0012). MinIO no longer publishes community images.
- **Mobile module layout** is `shared` + `androidApp` + `iosApp` (official AGP 9 template), not `shared` + `composeApp` (ADR-0001 notes). compileSdk is 37.
- **Spike timings scaled down** (lock 5 s / stalled check 2 s instead of 60 s / 30 s). Same mechanisms.

### Environment findings on this machine (not code problems)

| Finding | Impact | Workaround / action |
|---|---|---|
| The network is **IPv6-only with NAT64**; Java prefers IPv4 | Gradle and Java downloads time out | `JAVA_TOOL_OPTIONS=-Djava.net.preferIPv6Addresses=true` (documented in the README; not committed, so IPv4-only CI isn't broken) |
| Docker build containers get IPv4 only | `apt` / PyPI inside `docker build` fail | Enable IPv6 for containers in Docker Desktop (your setting), or rely on CI |
| **The local SDK's `platforms/android-36` is a mislabelled Android 9 package** (no `core-for-system-modules.jar`) | AGP fails with an opaque provider error. The unmodified official template fails the same way. | The project uses compileSdk 37 (auto-installed under your existing license). Recommend reinstalling API 36 in the SDK Manager. |
| Intel Mac: Kotlin/Native host deprecated; Compose has no x86_64 iOS simulator | iOS can be built but not launched locally | Decision needed (below) |
| Homebrew resolved a large dependency tree (likely building from source) for `uv` / `gradle` | — | Used PyPI `uv` 0.12.22 and Gradle's checksum-verified zip instead |
| Tool installs | — | Node 24.21 via nvm; `uv` via pip `--user`; Android Platform 37 via AGP |

### Open items carried forward

- **iOS launch verification:** decided 2026-10-03 — GitHub Apple-silicon runners (`ios.yml`). Runs once a remote exists.
- **Push to a git remote** so the CI workflows actually run (iOS on `macos-15` will produce the launch screenshot). Needs your instruction and remote.
- Worker image build: verified only once CI runs, or Docker IPv6 is enabled.
- FTS5 on API 28: not run (no system image). The SQLDelight driver choice and APK size delta are due in Stage 1.
- Design confirmations: dark-theme tint and category values and the "slate" swatch are proposals (the token JSON omits them); placeholder launcher icons come from the template.

## Phase 2 record

- Draft schema validated (11/11 assertions).
- Contract schemas validated.
- Bug fixed: SECURITY DEFINER lookups under FORCE RLS.

## Phase 1 record

Completed 2026-10-03. Deliverables are in `docs/`. Limitations: no Figma file; prototypes were read but not clicked through; the landscape spec is truncated (OQ-17).
