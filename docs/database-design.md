# DocVault — Database Design

Status: **Phase 2, for approval** · Decisions: ADR-0007 (Drizzle, RLS), ADR-0008 (sync)

**Executable draft:** [`database/schema.v1.draft.sql`](database/schema.v1.draft.sql). Assertions: [`database/validate.sql`](database/validate.sql). Run:
```bash
docs/database/validate.sh
```

**Verified 2026-10-03** on `pgvector/pgvector:pg16` (pgvector 0.8.7). All 11 assertions pass:
1. RLS isolation, including no rows without a user context.
2. Cross-user insert rejected.
3. Cross-user link rejected by composite FK.
4. Per-user SHA-256 dedupe.
5. One-level category nesting.
6. Sync cursor and tombstones.
7. Column-list `SET NULL`.
8. Pre-login lookups under FORCE RLS.
9. Hybrid lexical + vector + RRF query.
10. Maintenance role cross-user read.
11. Account purge with zero residue.

Stage 1 turns the draft into Drizzle schema files plus reviewed migrations. The draft stays the reference until then.

## 1. Conventions

| Rule | Why |
|---|---|
| UUID primary keys, **UUIDv7 generated in the app**. Documents use the client-generated ID. | Time-ordered B-tree inserts; offline-created records (ADR-0008) |
| `user_id` on **every** user-owned row, including link and child tables (`chunks`, `document_pages`) | RLS policy is uniform; the vector query filters by `user_id` inside the index scan (ARCH p.4) |
| **Composite FKs `(x_id, user_id) → parent(id, user_id)`** | A bug can't link one user's row to another user's row. This is enforced by the database, not trusted to the app (assertion 3). |
| `text` + `CHECK` instead of Postgres enums | Enum values can't be dropped; CHECKs migrate cleanly |
| `timestamptz` everywhere, UTC | — |
| RLS **ENABLE + FORCE** on every user table; policy `user_id = app_user_id()` | Defence in depth beneath app-level ownership checks (SEC-1) |
| Synced tables carry `change_xid xid8` set by trigger | Correct delta sync under concurrency (ADR-0008) |
| Pre-login lookups via `SECURITY DEFINER` functions owned by `docvault_auth` (BYPASSRLS) | FORCE RLS applies to table owners too, so owner-owned definer functions would see nothing (bug caught while drafting) |

## 2. Entity-relationship overview

```mermaid
erDiagram
  users ||--o{ auth_identities : has
  users ||--o{ passkey_credentials : has
  users ||--o{ refresh_tokens : has
  users ||--o{ devices : has
  users ||--o{ categories : owns
  categories ||--o{ categories : "parent (1 level)"
  users ||--o{ tags : owns
  users ||--o{ documents : owns
  documents ||--o{ document_categories : ""
  categories ||--o{ document_categories : ""
  documents ||--o{ document_tags : ""
  tags ||--o{ document_tags : ""
  documents ||--o{ upload_sessions : ""
  documents ||--o{ document_pages : ""
  documents ||--o{ chunks : ""
  documents ||--o{ jobs : ""
  documents ||--o{ share_links : ""
  users ||--o{ conversations : owns
  conversations ||--o{ messages : ""
  messages ||--o{ message_sources : "documents cited/used"
  messages ||--o{ feedback : ""
  users ||--o{ research_runs : owns
  research_runs ||--o| research_notes : produces
  research_notes ||--o{ note_sources : ""
  users ||--o{ exports : owns
  users ||--o{ tombstones : ""
  users ||--o{ ai_usage : ""
```

`message_sources.document_id` and `note_sources.document_id` deliberately have **no FK to `documents`**. The purge job uses them to scrub citations, then removes them (ASK-14, HO-5 #6).

## 3. Entities

Full column definitions are in the SQL. This table covers purpose, keys, deletion behaviour and retention.

| Table | Purpose | Key constraints and indexes | On parent delete | Retention |
|---|---|---|---|---|
| `users` | Account, plan placeholder, storage counters, settings | `email` unique (citext) | — | Until account deletion |
| `auth_identities` | Email, Apple, Google identities | `UNIQUE(provider, subject)` | cascade | With account |
| `passkey_credentials` | WebAuthn credentials (Stage 9) | `credential_id` unique | cascade | With account |
| `refresh_tokens` | Rotating refresh tokens by family | `token_hash` unique (SHA-256) | cascade | Expired rows pruned after 30 days |
| `devices` | Push tokens per install | — | cascade | Pruned after 180 days unseen |
| `categories` | User categories, one level of nesting | `UNIQUE NULLS NOT DISTINCT(user_id, parent_id, name)`; depth trigger; `color_key` limited to 8 design swatches | cascade (children too) | Until deleted |
| `tags` | User tag vocabulary | `UNIQUE(user_id, name)` citext | cascade | Orphans pruned weekly |
| `documents` | Card plus lifecycle state | Partial unique `(user_id, sha256) WHERE status<>'deleting'`; feed, sync, title-FTS, in-flight, `doc_vector` HNSW indexes; `failed ⇔ failure_stage` check | cascade from user | Until deleted; purge within one job run |
| `document_categories` | Many-to-many | PK (document, category); composite FKs | cascade | — |
| `document_tags` | Many-to-many with `source`, `confirmed` | `CHECK (source='ai' OR confirmed)` (user tags are always confirmed) | cascade | — |
| `upload_sessions` | S3 multipart state | One active per document; expiry index | cascade | Expired after 24 h; S3 abort plus lifecycle rule |
| `document_pages` | Page text (canonical for offsets), size, rotation, OCR flag | PK (document, page) | cascade | With document |
| `chunks` | Unit of retrieval and citation | `UNIQUE(document, ordinal)`; GIN `tsv`; HNSW `embedding` (m=16, ef_construction=64); `user_id`, `document_id` btrees; embedding/version both null or both set | cascade | With document |
| `conversations`, `messages` | Ask history; citations and retrieved passages stored, not recomputed | `UNIQUE(user_id, client_message_id)` for idempotent retries; scope check | cascade | Until deleted by user or account |
| `message_sources` | Message → documents used | PK (message, document); `document_id` index | cascade from message | Rows removed by document purge |
| `feedback` | Thumbs and not-helpful, with chunk and query | `document_id`, `created_at` indexes | cascade from message | **90 days**, or until the document is purged |
| `research_runs` | Job state with checkpoint for retry-from-step | — | cascade | 30 days after finish (the note persists) |
| `research_notes` | Saved reports, shown as library cards, searchable (`tsv`) | Sync index | cascade | Until deleted |
| `note_sources` | Note → source documents with passage counts | — | cascade | Removed by document purge |
| `jobs` | Ingestion observability (stage, attempt, timing, error code) | `(document_id, queued_at)` | cascade | 30 days for succeeded jobs; failed jobs kept with the document |
| `ai_usage` | Token and cost metering per call, **no content** | `(user_id, created_at)` | cascade | 13 months (daily aggregates without user ID kept for finance) |
| `share_links` | Expiring, revocable file links | `token_hash` unique; expiry ≤ 30 days | cascade | 30 days after expiry |
| `exports` | Export job state and resume checkpoint | — | cascade | Object deleted at 7 days; row after 30 |
| `tombstones` | Deletes for sync | `(user_id, change_xid)` | cascade | **90 days** (older cursor → `410 SYNC_RESET`) |
| `audit_events` | Security-relevant actions only (sign-in, token reuse, delete-all, export, share-link create/revoke) | Insert-only for app roles | `user_id` → NULL on account purge | 365 days |
| `deletion_receipts` | Reference ID for "Everything has been deleted" | No user link; email stored as a hash | — | 2 years |

## 4. Document lifecycle columns

| Column | Values | Drives |
|---|---|---|
| `status` | uploading · processing · ready · failed · deleting | Card variant; search visibility |
| `stage` | upload · read · summarise · done | Stepper (Uploading → Reading → Summarising → Ready) |
| `failure_stage`, `failure_code` | upload / read + code (`PDF_ENCRYPTED`, `FILE_CORRUPT`, `TOO_LARGE`, `DOCX_INVALID`, `HASH_MISMATCH`, `UPLOAD_EXPIRED`, …) | Stage-specific failure card (DS-4) |
| `summary_status` | pending · done · failed_retrying · not_applicable | "Summary unavailable right now" variant |
| `index_status` | pending · lexical · done · lexical_degraded · not_applicable | Search visibility; Ready rule (data-flows §5) |
| `suggestion_state` | none · pending · accepted · skipped | Once-only suggestion sheet (CAT-7) |
| `user_edited` | `{title, summary, keyPoints}` booleans | Re-processing never overwrites edited fields (CARD-5) |
| `pipeline_version`, `embedding_version`, `doc_vector_version` | small ints | Deterministic job IDs; re-index |

Unsupported file types (`file_type='other'`) are stored with `status=ready`, `summary_status=index_status='not_applicable'`. They are never queued and never searchable (UPL-4).

## 5. Search-related design

**Lexical**
- `chunks.tsv` is generated as `setweight(heading_text,'B') || setweight(text,'C')` using the document's `fts_config`. The language is detected by the worker and mapped to a Postgres config, falling back to `simple`.
- The title is indexed separately in `documents.title_tsv` and boosted in ranking.
- Queries OR together `websearch_to_tsquery(<query language>)` and `websearch_to_tsquery('simple')`, so the GIN index is usable while mixed-language libraries still match. Tuned with the eval.
- `heading_text` is maintained by the app because `array_to_string` isn't usable in generated columns.

**Vector**
- `halfvec(1024)` halves storage versus `vector` (ARCH p.7 sizing: about 0.25 MB per 50-page document instead of 0.5 MB).
- HNSW cosine index.
- At query time: `SET LOCAL hnsw.iterative_scan = relaxed_order` and `hnsw.ef_search` tuned (start at 100).
- For small users (below about 20k chunks, threshold tuned in Stage 5), the query is steered to an exact scan using the `user_id` btree: perfect recall and fast at that size.

**Escalation path** (only if Stage 5 or Stage 11 benchmarks miss p95):
1. Hash-partition `chunks` by `user_id` (16–64 partitions, HNSW per partition).
2. Shard by `user_id` at about 50M chunks (ARCH p.7).

## 6. Sync query (ADR-0008)

```sql
-- inside withUserTx(userId); $xmin from cursor; page by (change_xid, id)
SELECT pg_snapshot_xmin(pg_current_snapshot()) AS next_xmin;  -- taken first
SELECT … FROM documents      WHERE user_id = app_user_id() AND change_xid >= $xmin ORDER BY change_xid, id LIMIT $n;
SELECT … FROM categories     WHERE … ;  SELECT … FROM research_notes WHERE … ;
SELECT entity, entity_id FROM tombstones WHERE user_id = app_user_id() AND change_xid >= $xmin;
```

The document payload embeds its category IDs and tags `{name, source, confirmed}`. Link-table changes bump the parent's `change_xid` by trigger (assertion 6).

## 7. Storage key scheme (S3)

```
u/{userId}/d/{documentId}/original
u/{userId}/d/{documentId}/rendition.pdf        (DOCX only)
u/{userId}/d/{documentId}/layout.v1.json.gz
u/{userId}/d/{documentId}/thumb-{s|m|l}.webp   (s=88×112, m=176×224, l=352×448: 2× and 4× of the 44×56 card thumb)
u/{userId}/exports/{exportId}.zip
u/{userId}/research/{noteId}.pdf
```

- Document purge deletes `u/{userId}/d/{documentId}/`.
- Account purge deletes `u/{userId}/`.

**Lifecycle rules**
- Abort incomplete multipart uploads after 1 day.
- Expire `exports/` objects after 7 days.

## 8. Migration plan

1. **Stage 0:** `infra/postgres/init/` creates the extensions and login roles (`docvault_owner` for migrations; `docvault_api` and `docvault_worker_login` as members of `docvault_app` and `docvault_worker`; `docvault_maint_login`) for local compose only. In production, roles are provisioned by infrastructure code.
2. **Stage 1:** migration `0001_foundation`: helpers, `users`, `auth_identities`, `refresh_tokens`, `devices`, `categories`, `audit_events`, RLS, definer functions.
3. **Stage 2:** `0002_documents`: `documents`, links, `tags`, `upload_sessions`, `document_pages`, `chunks` (embedding columns present but unused), `jobs`, `tombstones`, sync triggers.
4. **Stage 4:** `0003_ai`: `ai_usage`. **Stage 5:** the HNSW indexes, created in a separate migration so they can be built `CONCURRENTLY` in production.
5. **Stage 6:** `0004_ask`: `conversations`, `messages`, `message_sources`, `feedback`.
6. **Stage 8:** `0005_privacy`: `share_links`, `exports`, `deletion_receipts`. **Stage 10:** `0006_research`.

**Rules**
- Migrations are forward-only in production. A `down` exists for local and CI only.
- Every migration runs in CI against an empty database and against the previous release's schema with seed data.
- Destructive changes use expand → migrate → contract across two releases.
- `docs/database/validate.sql` grows into the RLS integration suite (X-2).
