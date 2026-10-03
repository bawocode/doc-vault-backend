# DocVault — Build Status

Last updated: 2026-10-03

Statuses: Not started · In progress · Blocked · Implemented, awaiting verification · Verified · Complete

| Phase / Stage | Status | Notes |
|---|---|---|
| Phase 1 — Discovery | Complete | — |
| Phase 2 — Planning | Complete | Approved 2026-10-03 |
| **Stage 0 — Foundation and spikes** | **Verified locally, two items open** | iOS simulator launch (needs Apple silicon) and CI execution (no git remote yet). See below. |
| **Stage 1 — Accounts, auth, RLS** | **Verified locally, CI not run** | See below. iOS launch is waiting on CI (Apple-silicon runner). |
| Stage 2 — Upload → processed document | Not started | Next |
| Stages 3–12 | Not started | See `implementation-plan.md` |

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
