# DocVault

A private, searchable document library for Android and iOS:
- Upload PDFs and Word files.
- Each one becomes a card with a summary and key points.
- Find documents by keyword or meaning.
- Ask questions and get answers with citations that open the exact page and passage.

**Status:** Stage 1 (accounts, passwordless sign-in, row-level security) done locally. See [docs/BUILD_STATUS.md](docs/BUILD_STATUS.md) for what is built and verified.

## Repository

| Path | What | Stack |
|---|---|---|
| `apps/api` | REST + SSE API and Node queue workers (`ROLE=api\|worker\|migrate`) | NestJS 12 (ESM), TypeScript 6, Drizzle, BullMQ, Vitest |
| `apps/worker` | Document processing: parse, OCR, DOCX→PDF, chunk, thumbnails (queue `ingest-read`) | Python 3.12, uv, bullmq, pydantic, pypdfium2, Tesseract; DOCX→PDF via Gotenberg sidecar |
| `apps/mobile` | Android + iOS app | Kotlin 2.4 Multiplatform, Compose Multiplatform 1.12, Ktor, Koin |
| `packages/contracts` | JSON Schemas for queue payloads and SSE streams; generated TypeScript and pydantic types; fixtures | — |
| `infra` | Local infrastructure (docker compose) | Postgres 16 + pgvector, Redis 7, SeaweedFS (S3), Mailpit, Gotenberg |
| `docs` | Requirements, architecture, ADRs, plan, build status | — |

## Prerequisites

- **Docker Desktop.**
- **Node 24** (`nvm install 24`, then `nvm use`) and **pnpm** via corepack (`corepack enable`).
- **uv** (`pipx install uv`, or `python3 -m pip install --user uv`).
- **Mobile:** Android Studio (SDK; its bundled JDK 21 runs Gradle). Xcode 26+ selected with `xcode-select` for iOS.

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

**Android** (emulator; the debug build talks to `http://10.0.2.2:3000`, and `S3_PUBLIC_ENDPOINT=http://10.0.2.2:58333` in `.env` makes upload URLs reachable from the emulator). Gradle needs the SDK location: Android Studio writes `apps/mobile/local.properties`, or export `ANDROID_HOME=~/Library/Android/sdk`.
```bash
cd apps/mobile && ./gradlew :androidApp:installDebug
```

**iOS:** open `apps/mobile/iosApp/iosApp.xcodeproj` in Xcode. This needs an Apple-silicon Mac or a device; see Troubleshooting.

## Tests

| What | Command |
|---|---|
| API unit / lint / types | `cd apps/api && pnpm test && pnpm lint && pnpm typecheck` |
| API integration (Testcontainers; includes the Python interop spike and the end-to-end read stage, which needs `uv` on PATH) | `cd apps/api && pnpm test:int` |
| Worker (OCR/DOCX tests skip without Tesseract or Docker, and without Gotenberg on :53000) | `cd apps/worker && uv run ruff check . && uv run mypy && uv run pytest` |
| Contracts: generated-code drift and fixtures | `pnpm contracts:check` (regenerate with `pnpm contracts:gen`) |
| OpenAPI spec is current | `cd apps/api && pnpm openapi:check` (regenerate with `pnpm openapi`) |
| Migrations | `cd apps/api && pnpm migrate:status` · new table changes: `pnpm db:generate` |
| Mobile screenshots | `cd apps/mobile && ./gradlew :shared:verifyRoborazziAndroidHostTest` (re-record: `recordRoborazziAndroidHostTest`) |
| Draft database schema assertions | `make validate-schema` |
| Mobile shared tests (JVM) | `cd apps/mobile && ./gradlew :shared:testAndroidHostTest` |
| Mobile instrumented (emulator running) | `cd apps/mobile && ./gradlew :androidApp:connectedDebugAndroidTest` |

## Troubleshooting

- **Gradle or Java can't download anything (connect timeout) while `curl` works.** The network is probably IPv6-only with NAT64, and Java prefers IPv4. Run Gradle with:
  ```bash
  export JAVA_TOOL_OPTIONS="-Djava.net.preferIPv6Addresses=true"
  ```
  It isn't committed to `gradle.properties` because it can break IPv4-only CI machines.
- **`docker build` can't reach package mirrors on the same network.** Docker Desktop containers get IPv4 only. Enable IPv6 for containers in Docker Desktop, or rely on CI (`worker.yml` builds the image).
- **`Cannot query the value of this provider` on `compileDebugJavaWithJavac`.** The local SDK's `platforms/android-36` may be damaged; check that `source.properties` says platform 36 and that `core-for-system-modules.jar` exists. Reinstall it with the SDK Manager. The project compiles against API 37, which AGP installs automatically.
- **iOS simulator on an Intel Mac.** Compose Multiplatform ≥ 1.11 publishes no x86_64 simulator artifacts, so the app builds here for arm64 but runs only on Apple-silicon simulators or devices. CI (`ios.yml`, `macos-15`) builds, launches and screenshots it.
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
