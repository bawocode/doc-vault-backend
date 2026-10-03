# DocVault — Build Status

Last updated: 2026-10-03

Statuses: Not started · In progress · Blocked · Implemented, awaiting verification · Verified · Complete

| Phase / Stage | Status | Notes |
|---|---|---|
| Phase 1 — Discovery | Complete | — |
| Phase 2 — Planning | Complete | Approved 2026-10-03 |
| **Stage 0 — Foundation and spikes** | **Verified locally, two items open** | iOS simulator launch (needs Apple silicon) and CI execution (no git remote yet). See below. |
| Stage 1 — Accounts, auth, RLS | Not started | Next |
| Stages 2–12 | Not started | See `implementation-plan.md` |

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
