# ADR-0005 · Queue topology: Python for file processing, Node for AI and orchestration

**Status:** Accepted. The Python client choice is confirmed by the Stage 0 spike. · **Sources:** ARCH p.3, p.12; R-07 · Details: `docs/background-processing.md`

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
- A stage commits its database writes, then enqueues the next stage(s) with `jobId = "{stage}:{documentId}:{pipelineVersion}"`, so duplicate enqueues are no-ops.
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
