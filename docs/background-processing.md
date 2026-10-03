# DocVault — Background Processing

Status: **Phase 2, for approval**
- Topology: ADR-0005.
- Payload schemas: `packages/contracts/schemas/queue-payloads.schema.json`.
- Flows: `data-flows.md` §1–7, §11.

## 1. Queues

| Queue | Consumer | Concurrency (per process) | Job ID (dedupe) | Attempts / backoff | Timeout | Notes |
|---|---|---|---|---|---|---|
| `ingest-read` | Python | `max(1, cores/2)` (CPU-bound: PDFium, OCR; DOCX conversion runs in the Gotenberg sidecar, ADR-0013) | `read.{docId}.{pv}.{attempt}` | 3, exponential 10 s | 10 min/job (extraction child 9 min); OCR 30 s/page; Gotenberg 120 s | Permanent errors → `UnrecoverableError`, no retry |
| `ingest-summarise` | Node | 8 | `summarise.{docId}.{pv}` | 5, exponential 15 s; respect `retry-after` on 429 | 60 s/call | After the last attempt: `summary_status=failed_retrying` and a delayed re-try job (30 min, up to 6×). The document becomes Ready anyway (ready rule). |
| `ingest-embed` | Node | 4 | `embed.{docId}.{ev}` | 5, exponential 15 s | 120 s per batch set | After the last attempt: `index_status=lexical_degraded`, Ready (lexical) plus a background re-embed in 30 min |
| `notify` | Node | 4 | `notify.{userId}.{kind}` | 3 | 15 s | Delayed 60 s; collapses a batch into one push (OQ-15) |
| `document-purge` | Node | 4 | `purge.{docId}` | 10, exponential 30 s (capped at 1 h) | 5 min | Must eventually succeed. Alert after the 5th failure. |
| `account-purge` | Node | 1 | `account-purge.{userId}` | 10, exponential 1 min | 30 min | Pages through S3 deletes; resumable |
| `export` | Node | 2 | `export.{exportId}` | 3 | 60 min | Resumes from checkpoint (§6) |
| `research` | Node | 4 | `research.{id}.{attempt}` | 1 automatic (user-driven retry) | 120 s/step, 5 min total | Checkpointed per step |
| `reprocess` | Node | 1 | `reprocess.{scope}.{version}` | 3 | — | Fans out read/summarise/embed jobs at low priority after a pipeline or embedding version change |
| `maintenance` | Node | 1 | repeatable keys | — | — | Reaper (1 min), upload-session expiry (hourly), tombstone/feedback/job pruning (daily), export expiry (hourly), orphan tag pruning (weekly) |

**Redis:** a dedicated logical DB, `maxmemory-policy noeviction`, AOF on in production.

**Job retention**
- `removeOnComplete: { age: 24h, count: 10k }`.
- `removeOnFail: { age: 7d }`.
- The durable history lives in Postgres `jobs`.

## 2. Ingestion state machine and advancement

```mermaid
stateDiagram-v2
  [*] --> upload: POST /uploads
  upload --> read: complete → enqueue read
  read --> summarise_index: commit pages+chunks → enqueue summarise ∥ embed
  read --> failed_read: permanent error / attempts exhausted
  failed_read --> read: POST /retry
  summarise_index --> ready: ready rule satisfied (whichever finishes second)
  ready --> [*]
```

**Stage protocol (every stage, both languages):**
1. Validate the payload against the schema. An invalid payload fails permanently with `PAYLOAD_INVALID` and raises an alert (it's a bug).
2. In a transaction with `app.user_id` set: `SELECT … FROM documents WHERE id=$1 FOR UPDATE`.
   - If the row is missing or `status ∈ {deleting}`, **ack and exit** (cancelled).
   - If the stage is already past this one for the same `pipeline_version`, **ack and exit** (duplicate).
   - Otherwise write a `jobs` row as `running`.
3. Do the work outside the transaction (downloads, conversion, AI calls). Never hold row locks during slow work.
4. In a new transaction, re-lock the document and re-check its status (deleted meanwhile → discard results and delete any S3 artefacts just written).
   - Write the results **idempotently**: replace pages and chunks for the document; update only fields not marked user-edited.
   - Advance `stage`, update the `jobs` row, and commit.
5. After commit, enqueue the next stage(s) with deterministic job IDs and publish `user:{id}:events`.

**A lost step 5** (crash between commit and enqueue) is recovered by the reaper.

## 3. Reaper (maintenance, every minute, `docvault_maint` role)

| Condition | Action |
|---|---|
| `status=processing`, stage X, no BullMQ job in waiting/active/delayed for X's job ID, `updated_at` > 2 min ago | Re-enqueue X (lost transition) |
| `status=processing` with `updated_at` older than the stage deadline (read 20 min, summarise/index 15 min) | Fail if the stage is `read` (`STAGE_TIMEOUT`); otherwise apply the degraded paths (summary failed_retrying / lexical_degraded) and evaluate the ready rule |
| `status=uploading` with an expired upload session (24 h) | Abort the multipart upload; `failed`/`upload`/`UPLOAD_EXPIRED` (the card offers retry via a new upload) |
| `status=deleting`, no purge job | Re-enqueue the purge |

Every reaper action is logged with a metric `docvault_reaper_actions_total{action}`. A sustained non-zero rate raises an alert.

## 4. Idempotency summary

| Stage | Idempotency mechanism |
|---|---|
| Upload initiate | Client `documentId`, plus per-user `sha256` unique index |
| Upload complete | Session status check; `CompleteMultipartUpload` is idempotent; the DB update is guarded by `status='uploading'` |
| Read | Deterministic S3 keys (overwrite); `DELETE pages/chunks WHERE document_id` then insert, in one transaction |
| Summarise | Writes only non-user-edited fields; AI tags merged by name (`ON CONFLICT DO NOTHING`); `suggestion_state` set to pending only if currently `none` |
| Embed | Updates only chunks with `embedding_version IS DISTINCT FROM $ev` |
| Purge | Deletes by prefix and ID. Missing objects or rows are success. |
| Notify | Job-ID collapse within the window, plus a per-user `last_notified_at` guard |
| Export | Checkpointed multipart parts (§6) |
| Research | Per-step checkpoint; retry starts at `failed_step` |

## 5. Duplicate uploads, cancellation, priorities

- **Duplicate upload** (same bytes, same user): resolved at initiate, with no job (data-flows §1). Two concurrent initiates of the same bytes: the unique index makes one fail with 23505, mapped to the `duplicate` response.
- **Cancel during upload:** `DELETE /v1/uploads/{id}` → abort multipart, delete the row.
- **Delete during processing:** `status=deleting` → stages abort at step 2 or 4, then purge.
- **Fairness:** BullMQ priority = number of documents the user currently has queued (capped). A user importing 500 files doesn't starve a user adding 1. Reprocess jobs use the lowest priority.

## 6. Export job (resumable)

1. Compute the plan: metadata JSON + CSV, conversations, originals grouped into category folders (a document in two categories appears in both, matching the design's "in their category folders").
2. Stream a **ZIP64, stored (no compression)** archive into an S3 multipart upload. PDFs and DOCX are already compressed, which makes sizes deterministic.
3. After each completed part, persist to `exports.checkpoint`: `{uploadId, parts[{n, etag}], entries[{name, crc32, size, offset}], nextFileIndex, bytesWritten}`.
4. On resume, continue from `nextFileIndex` at offset `bytesWritten`.
5. Write the central directory from `entries`, then complete the upload.
6. `downloadUrl` is a signed GET (7 days), and a `notify` job is enqueued.

## 7. Research job (Stage 10)

| Step | Work | Checkpoint |
|---|---|---|
| decompose | One Sonnet-class call → 3–6 sub-questions | `subQuestions[]` |
| retrieve | Hybrid retrieval per sub-question in parallel; union and dedupe, cap 40 | `chunkIdsBySubQuestion` |
| write | One section per sub-question with its own chunks (streamed internally); synthesis plus sources list | `sections[]`, `synthesis` |
| verify | Marker verification per section; counts per document | `citations[]`, `sources[]` |

- **Cancel:** the job checks a Redis cancel flag between and inside steps (AbortController on provider streams).
- **Progress:** each transition publishes `research.progress`.

## 8. Observability

**Metrics** (OpenTelemetry → Prometheus-compatible):
- per queue: `docvault_queue_depth{queue,state}`, `docvault_job_duration_seconds{queue,stage,outcome}`, `docvault_job_failures_total{queue,code}`;
- ingestion end-to-end: `docvault_ingest_seconds{file_type,ocr}` (upload complete → ready), measured against PERF-4;
- AI: `docvault_ai_latency_seconds{purpose,model}`, `docvault_ai_tokens_total{purpose,model,kind}`, `docvault_ai_cost_micros_total{purpose}`.

**Tracing:** the producer's `traceparent` travels in the payload, so a document's whole pipeline is one trace.

**Logs:** job ID, document ID, user ID (as a hash in log sinks), stage, attempt, duration, error code. **Never** text, filenames or prompts.

**Failed-job tooling:** `pnpm jobs:failed --queue ingest-read` lists failures; `pnpm jobs:retry <jobId>` retries one. These are internal CLI tools; there is no admin UI in v1.

## 9. Graceful shutdown

- **Node:** on SIGTERM, `worker.close()` waits up to 30 s for active jobs, then exits. Jobs still running are reclaimed through stall detection (lock duration 60 s, renewed every 30 s).
- **Python:** the same approach. The child process gets SIGTERM; the parent waits up to the job timeout under a deploy grace period (the container stop timeout is set to 120 s for the Python worker). Verified in the Stage 0 spike.
