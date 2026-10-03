# ADR-0005 · Queue topology: Python for file processing, Node for AI and orchestration

**Status:** Accepted. Python client confirmed by the Stage 0 spike (2026-10-03, results below). · **Sources:** ARCH p.3, p.12; R-07 · Details: `docs/background-processing.md`

## Context

ARCH puts BullMQ on Redis and a "Python worker behind the queue". AI calls (summaries, embeddings, answers) need one provider abstraction, cost metering and rate limiting.

## Decision

**Python (`apps/worker`)** consumes only `ingest-read`:
- download;
- validate (magic bytes, size, page and zip limits);
- DOCX → PDF;
- per-page text and word boxes;
- OCR fallback;
- language detection;
- layout artefact;
- `document_pages`;
- structure-aware chunking (token counts with the embedding model's tokenizer);
- `chunks` (lexical search works from here);
- thumbnails ×3 (WebP).

**Node (`apps/api` in worker mode, same image, `ROLE=worker`)** consumes:
- `ingest-summarise`
- `ingest-embed`
- `notify`
- `document-purge`
- `account-purge`
- `export`
- `research`
- `reprocess`
- `maintenance`

**Stage advancement:** advance on completion, with deterministic job IDs.
- A stage commits its database writes, then enqueues the next stage(s) with `jobId = "{stage}.{documentId}.{pipelineVersion}"` (BullMQ rejects `:` in custom ids), so duplicate enqueues are no-ops.
- The `maintenance` reaper re-enqueues any document whose stage has no live job (lost transition) and fails documents past their stage deadline.

**Payloads:** JSON Schema in `packages/contracts/schemas/queue-payloads.schema.json`. TypeScript types and pydantic models are generated from it, and both sides validate on consume.

**Python client:** the official `bullmq` PyPI package.

**Stage 0 spike must demonstrate:**
- retry with exponential backoff;
- `UnrecoverableError` → immediate fail;
- lock renewal during a 5-minute job;
- stalled-job recovery after `kill -9`;
- graceful shutdown;
- enqueueing Node-consumed jobs from Python.

**Fallback if the spike fails:** the Python worker claims jobs from a Postgres `work_queue` table (`FOR UPDATE SKIP LOCKED`), and a small Node bridge moves `ingest-read` jobs between BullMQ and that table. The rest of the design is unchanged.

## Consequences

**Benefits**
- AI code exists in one language.
- Python does only what its libraries do best.
- The API and worker scale independently (the Python worker is CPU-heavy because of OCR and LibreOffice).

**Costs**
- Two runtimes share a queue protocol, which is why the spike comes first.

## Alternatives

- **All stages in Python**, including AI. Duplicates the provider abstraction and metering.
- **All stages in Node.** Weak PDF, OCR and DOCX tooling.
- **SQS / Celery.** ARCH chose BullMQ; Redis is already required.

## Stage 0 spike result (2026-10-03): accepted, fallback not needed

Harness: `apps/api/test/queue-interop.int-spec.ts` drives `apps/worker/spikes/bullmq_interop_worker.py`
(bullmq 3.3.0 on PyPI) as a real subprocess against Redis 7.4, from Node bullmq 6.3.

| Requirement | Evidence |
|---|---|
| Cross-language payload contract | The Python worker validates the payload with the model generated from `queue-payloads.schema.json`. An invalid payload fails with a pydantic validation error. |
| Retry with exponential backoff | `attempts: 3, backoff exponential 1 s` → completes on attempt 3, ≥ 2.9 s after enqueue |
| `UnrecoverableError` | `attempts: 5` → fails after exactly 1 attempt with the reason preserved |
| Lock renewal | A job running 3× `lockDuration` (lock 5 s, job 15 s) completes once, with no `stalled` event |
| `kill -9` recovery | Worker A killed mid-job; worker B's stalled check re-runs the job, and B's PID is in the result |
| Graceful SIGTERM | The in-flight 4 s job completes, the process exits 0 and logs `worker.stopped` |
| Python → Node stage advancement | Python enqueues onto `spike-reply`; a Node `Worker` consumes it |

All 7 tests passed in 3 consecutive runs (about 44 s each).

Timings were scaled down. The mechanisms are the same at production values (lock 60 s, check 30 s).

**Lesson for deploys and tests:** run the worker as the venv interpreter directly (`python -m docvault_worker.main`), never under `uv run`. uv forks Python as a child process, so signals and PIDs target uv, and SIGKILL orphans the worker. The first harness run showed exactly that.
