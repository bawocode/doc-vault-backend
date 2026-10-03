# ADR-0013 · DOCX → PDF in a Gotenberg sidecar; DOCX zip-ratio limit 100×

**Status:** Accepted (2026-10-03, Stage 2) · Amends ADR-0004 (the decision to make a PDF rendition stands; *where* LibreOffice runs changes) · Needs user confirmation at the Stage 2 review

## Context
ADR-0004 converts DOCX to a PDF rendition at ingest with LibreOffice running headless **inside** the Python worker image. Building Stage 2 showed three problems with that:

1. **Isolation.** LibreOffice is the largest attack surface in the pipeline (macros, OLE, external links). In the worker it shares a process tree, filesystem and network policy with code that holds DB and S3 credentials.
2. **Image and operations.** About 0.5 GB of LibreOffice and fonts in the worker image, and profile and lock-file management for concurrent `soffice` processes.
3. **Local verification.** The worker image can't be built on the development machine (no IPv4 egress in Docker builds), so in-image LibreOffice could only be tested in CI. A pinned upstream image can be pulled and tested locally and in CI.

## Decision
- **Conversion:** DOCX → PDF runs in **Gotenberg** (`gotenberg/gotenberg:8.37.0-libreoffice`, MIT), a stateless HTTP wrapper around LibreOffice.
  - The worker POSTs the file to `/forms/libreoffice/convert` with `exportBookmarks=true`, so Word headings become PDF bookmarks and then `heading_path`.
  - Timeout 120 s. A 4xx response is a permanent `DOCX_INVALID`; 5xx responses and timeouts retry.
- **Zip checks first:** the worker still runs the zip-bomb checks before any bytes reach LibreOffice (entries, total size, nested archives).
- **Deployment:** Gotenberg runs as a private service with no ingress except from the Python worker and **no egress at all**, which blocks external-resource SSRF. Webhooks are disabled (`--webhook-disable`).
  - Locally it is in `infra/docker-compose.yml` on port 53000.
  - Tests start it with Testcontainers or a CI service container.
- **Zip-ratio limit:** the expansion limit changes from **10× to 100×** of the file size; the 500 MB absolute cap is unchanged.
  - Ordinary Word files expand about 20–30× (XML compresses well), so 10× rejected the test fixture made by python-docx.
  - Real decompression bombs expand 1000× or more.
  - `security-architecture.md` §5 and ADR-0004 are updated to match.
- **OCR:** Tesseract stays in the worker image (`TESSERACT_CMD`). On machines without a native binary, `apps/worker/scripts/tesseract-docker.sh` runs `jitesoft/tesseract-ocr:5-5.5.2` with `--network none`.

## Consequences
**Benefits**
- LibreOffice runs isolated, with no credentials and no network.
- The worker image no longer contains LibreOffice and is much smaller.
- The DOCX path is tested end to end on the development machine and in CI.

**Costs**
- One more service to deploy and monitor. Gotenberg's `max concurrency` is 1 per instance by default, so it needs scaling with `ingest-read` (at least one replica; it is CPU-bound like OCR).
- It adds a network hop and an HTTP size limit, so it must be configured to accept the 200 MB upload maximum.
- Fonts now come from the Gotenberg image, so R-03 (layout fidelity) now depends on that image's fonts.

**Cost to run:** no licence cost. It is extra compute, about 1 vCPU / 1–2 GB per replica, which `deployment-strategy.md` must budget before Stage 12.

## Alternatives
- **LibreOffice in the worker image** (ADR-0004 as written): rejected for the isolation and operations reasons above.
- **unoserver sidecar:** similar isolation, but it would need a self-built image and has less operational tooling.
- **A cloud conversion API:** paid, and it sends user documents to a third party.
