# DocVault — Data Flows

Status: **Phase 2, for approval**. One section per flow in the brief §2.1. Notation: **App** (mobile), **API**, **NW** (Node worker), **PW** (Python worker), **PG**, **R** (Redis), **S3**, **LLM**, **EMB**.

## 1. Document upload

```mermaid
sequenceDiagram
  participant App
  participant API
  participant PG
  participant S3
  App->>App: pick file → UUIDv7 id, SHA-256 (streamed), local thumb + page count, card row (uploading)
  App->>API: POST /v1/uploads {documentId, filename, size, sha256, mime, categoryIds?, title?}
  API->>PG: tx(app.user_id): find doc by (user_id, sha256) not deleting
  alt duplicate
    API->>PG: link categories to existing doc; tombstone nothing
    API-->>App: 200 {status:"duplicate", documentId: existing}
    App->>App: drop temp card, show "Already in your library"
  else new
    API->>PG: quota check; insert document(status=uploading, stage=upload), upload_session
    API->>S3: CreateMultipartUpload(u/{uid}/d/{id}/original)
    API-->>App: 201 {uploadId, partSize: 5 MiB, partCount, urls[first 20]}
    loop each part (BackgroundUploader, resumable)
      App->>S3: PUT part n (presigned, 15 min)
      App->>API: POST /v1/uploads/{id}/parts {partNumbers} (when urls expire or for next batch)
    end
    App->>API: POST /v1/uploads/{id}/complete
    API->>S3: ListParts → CompleteMultipartUpload
    API->>PG: document status=processing, stage=read; storage_used += size
    API->>R: add ingest-read jobId=read.{docId}.{pv}.{attempt}
    API-->>App: 200 {document}
  end
```

- **Idempotency:** initiate is idempotent on `documentId`. Complete is idempotent: an already-completed upload returns the current document.
- **Resume:** `GET /v1/uploads/{id}` returns the parts already uploaded (from `ListParts`).
- **Abort:** `DELETE /v1/uploads/{id}` aborts the multipart upload and deletes the document row (tombstone).
- **Hash verification:** the client-claimed SHA-256 is verified by PW while reading (stage 2). A mismatch fails the document with `HASH_MISMATCH`.

## 2–4. Document processing, text extraction, chunking

```mermaid
sequenceDiagram
  participant R
  participant PW
  participant S3
  participant PG
  participant NW
  R->>PW: ingest-read {documentId, userId, pv}
  PW->>PG: tx(app.user_id): SELECT doc FOR UPDATE; abort if status≠processing; job row running
  PW->>S3: stream original → temp file (verify size, SHA-256)
  PW->>PW: child process: sniff type → (DOCX zip checks → Gotenberg/LibreOffice sidecar → rendition.pdf, ADR-0013)
  PW->>PW: per page: text + char boxes; if <50 chars → rasterise + OCR; words; headings (outline → font heuristics)
  PW->>PW: detect language → regconfig; build layout v1; chunk (heading → paragraph, 300–500 tokens, 15% overlap)
  PW->>S3: put rendition.pdf, layout.v1.json.gz, thumb-{s,m,l}.webp
  PW->>PG: tx: delete pages/chunks for doc; insert document_pages, chunks (tsv generated);<br/>update doc (page_count, language, ocr, stage=summarise, index_status=lexical, thumb keys); job succeeded
  PW->>R: publish user:{uid}:events {sync}, add ingest-summarise + ingest-embed (deterministic jobIds)
  Note over PG: document is now keyword-searchable (SRCH-13)
```

**Permanent failures fail immediately**, with no retry: `PDF_ENCRYPTED`, `FILE_CORRUPT`, `UNSUPPORTED_TYPE`, `TOO_LARGE`, `DOCX_INVALID`, `HASH_MISMATCH`. Each results in:
- `status=failed`, `failure_stage=read`, with a code;
- an SSE `sync` event;
- a card showing the stage-specific message.

**Transient failures** (S3 or DB errors, timeouts) retry 3 times with backoff.

## 5. Summarisation (part of processing)

```mermaid
sequenceDiagram
  participant R
  participant NW
  participant PG
  participant LLM
  R->>NW: ingest-summarise {documentId, userId, pv}
  NW->>PG: tx: load first ~8k tokens of page text + chunk sample; category list; user_edited flags
  NW->>LLM: Haiku-class, JSON schema: title, summary≤160, keyPoints[3–5]{text, chunkOrdinals[]}, tags[5], suggestedCategory, docType, language, exampleQuestions[2]
  NW->>NW: zod-validate; map key-point chunkOrdinals → pages (drop invalid); match category by name
  NW->>PG: tx: update non-user-edited fields; ai tags (confirmed=false); suggestion_state=pending; summary_status=done; maybe → ready (rule below)
  NW->>PG: ai_usage row
  NW->>R: publish {sync}
```

**Ready rule (applied atomically by whichever of summarise and embed finishes second):**
- `ready` when `index_status ∈ {done, lexical_degraded}`, **and**
- `summary_status ∈ {done, failed_retrying}` or summarise has run longer than 120 s.

When a document becomes ready:
- set `ready_at`;
- add `notify` job `notify.{userId}` (delayed 60 s; collapses a batch into one push).

## 6–7. Embedding, indexing, retrieval

```mermaid
sequenceDiagram
  participant NW
  participant PG
  participant EMB
  NW->>PG: chunks where embedding_version is distinct from current, in batches of 64
  NW->>EMB: embed(texts)
  NW->>PG: update chunks.embedding, embedding_version; doc_vector = embed(title+summary) when summary present
  NW->>PG: index_status=done (or lexical_degraded after final failure → background retry job in 30 min)
```

**Retrieval (Mode B, hybrid):** one SQL statement in a transaction scoped to `app.user_id`.

```sql
WITH lex AS (
  SELECT c.id, row_number() OVER (ORDER BY ts_rank_cd(c.tsv, q) * boost DESC) AS r
  FROM chunks c JOIN documents d ON d.id = c.document_id
  WHERE c.user_id = $uid AND <filters on d> AND c.tsv @@ q
  LIMIT 50),
vec AS (
  SELECT c.id, row_number() OVER (ORDER BY c.embedding <=> $qvec) AS r
  FROM chunks c JOIN documents d ON d.id = c.document_id
  WHERE c.user_id = $uid AND <filters on d> AND c.embedding IS NOT NULL
  ORDER BY c.embedding <=> $qvec LIMIT 50)
SELECT id, SUM(1.0 / (60 + r)) AS rrf
FROM (SELECT * FROM lex UNION ALL SELECT * FROM vec) u
GROUP BY id ORDER BY rrf DESC LIMIT 30;
```

Then:
1. Optional re-rank keeps 10.
2. **Ask:** use the 10 ungrouped chunks.
3. **Similar documents:** group by document instead.

Mode A (Search screen) runs the `lex` and `vec` parts as separate endpoints (ADR-0002).

## 8–10. Question answering, citations, streaming

```mermaid
sequenceDiagram
  participant App
  participant API
  participant PG
  participant LLM
  App->>API: POST /v1/conversations/{id}/messages {question, clientMessageId}  (Accept: text/event-stream)
  API->>PG: short tx: insert user message; load scope + previous message's chunk ids (follow-up)
  API->>API: embed query (cache) → hybrid retrieval (short tx) → top 10 ∪ previous cited chunks (cap 14)
  alt retrieval empty
    API-->>App: event message.start {passageCount:0}; event message.end {status:"not_found", checkedDocuments:[…]}
    API->>PG: insert assistant message status=not_found
  else
    API-->>App: event message.start {messageId, passageCount, documentCount}
    API->>LLM: stream(system rules + [n] passages + history + question)
    loop tokens
      LLM-->>API: delta
      API->>API: CitationMarkerParser: buffer partial "[1", validate n∈1..k, split NOT_FOUND lines
      API-->>App: event text {delta} | event cite {index, chunkId, documentId, title, page, quote, headingPath} | event gap {text}
    end
    API->>API: strict mode: drop uncited sentences (server-side, before emit, sentence-buffered)
    API-->>App: event message.end {status, basedOn:{passages, documents}}
    API->>PG: short tx: assistant message (content, citations, retrieved[all shown, cited flag]), message_sources, ai_usage
  end
```

**Stream mechanics**
- **Client disconnect** (abort): the provider stream is aborted and the partial message is saved with `status=partial` (ASK-8).
- **Heartbeats:** every 15 s as an SSE comment.
- **No transaction is held while streaming** (ADR-0007).

**Sentence buffering:** to satisfy "a chip mounts when its marker arrives and is already verified" together with strict mode, text is emitted **per sentence**. This adds a small delay but keeps the text honest. The first-token budget is measured against the first emitted sentence fragment; if the budget is missed, strict mode moves to post-hoc trimming of uncited sentences with a re-render event (decided in Stage 6 with data).

**Citations to deleted documents:** the citation keeps `index`, and quote, title and page are scrubbed (see flow 11).

## 11. Document deletion and cleanup

```mermaid
sequenceDiagram
  participant App
  participant API
  participant PG
  participant R
  participant NW
  participant S3
  App->>App: hide card optimistically; outbox delete if offline
  App->>API: DELETE /v1/documents/{id}
  API->>PG: tx: status=deleting (blocks any stage commit: stages lock row & check status), remove share links
  API->>R: remove waiting jobs for doc; add document-purge jobId=purge.{id}
  API-->>App: 202
  R->>NW: document-purge
  NW->>S3: delete prefix u/{uid}/d/{id}/ (paginated)
  NW->>S3: abort multipart if any
  NW->>PG: tx: scrub citations in messages via message_sources (quote/title/page → null, sourceDeleted=true),<br/>remove doc from research_note sources (keep body text — HO-5 #6), delete document (cascade pages, chunks, links, jobs, feedback chunk refs),<br/>tombstone, storage_used -= bytes
  NW->>R: delete cached query embeddings? (not doc-specific: none) · publish {sync}
```

- **Residue test (PRIV-3)** asserts zero rows and zero objects after the job.
- **Late writers:** any in-flight stage that tries to commit finds `status=deleting` under row lock and aborts.

## 12. Offline access and synchronisation

```mermaid
sequenceDiagram
  participant App
  participant DB as SQLite
  participant API
  App->>DB: render feed immediately (cold start < 800 ms)
  App->>API: GET /v1/sync?cursor=… (on launch, on SSE {sync}, on reconnect, on pull-to-refresh)
  API-->>App: {documents[], categories[], researchNotes[], tombstones[], nextCursor, hasMore}
  App->>DB: upsert / delete in one transaction; update card_fts
  App->>App: Outbox replay (ordered, Idempotency-Key); uploads resume via BackgroundUploader
  Note over App: offline → banner; search = local FTS5 only; Ask = "Connection required"
  App->>API: on viewer open: GET /v1/documents/{id}/file → signed URLs (view.pdf, layout) → cache 30 days → page_text_fts
```

**Sign-out and account deletion** wipe everything local:
- the SQLite file;
- the files directory;
- the secure store;
- pending WorkManager or URLSession tasks.
