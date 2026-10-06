# ADR-0008 · Delta sync with transaction-ID cursors and tombstones

**Status:** Accepted · **Sources:** ARCH p.10 (`?since=cursor`), OFF-2, OFF-7, GAP-5, GAP-6, R-12

## Context

A naive `updated_at > since` or sequence cursor misses rows from transactions that started before, but committed after, the cursor was taken. Deleted rows must also propagate.

## Decision

**Change tracking**
- Synced tables carry `change_xid xid8`:
  - `documents` (including their tag and category links);
  - `categories`;
  - `research_notes`.
- A trigger sets `change_xid = pg_current_xact_id()` on insert and update.
- Changes to `document_tags` or `document_categories` touch the parent document.
- Deletes insert a `tombstones(user_id, entity, entity_id, change_xid)` row.

**`GET /v1/sync?cursor=<opaque>&limit=500`**
- The cursor encodes `xmin` from `pg_snapshot_xmin(pg_current_snapshot())`, taken at the **start** of the previous response, plus a pagination key.
- The response returns rows and tombstones with `change_xid >= cursor.xmin`, ordered by `(change_xid, id)`, plus `nextCursor` and `hasMore`.
- Rows from transactions in flight at snapshot time have `xid >= xmin`, so they are returned on the next call. Nothing is missed. Some rows may repeat, and client upserts are idempotent.
- Tombstones are pruned after 90 days. A cursor older than the prune horizon gets `410 SYNC_RESET`, and the client performs a full resync.

**Offline-created records (GAP-6)**
- The client generates **UUIDv7** IDs for documents at pick time.
- Initiate-upload is idempotent on that ID.

**Outbox**
- Offline edits (rename, category links, tag confirm, delete) queue in a local `outbox` table.
- Each item is replayed in order with an `Idempotency-Key`.
- A record that doesn't exist yet on the server (upload not started) waits for the upload.

**Conflicts:** last-writer-wins per field, judged by server receipt order. Category links are set-replace per document. Delete wins over any edit.

**Live updates:** the per-user SSE `sync` event carries no data. It tells the client to call `/v1/sync` now (debounced to 1 s on the client).

## Consequences

- Correct under concurrency without global locks.
- Payloads stay small: about 5,000 cards in roughly 10 pages on first sync.
- `xid8` is 64-bit, so wraparound is not a concern.

## Alternatives

- **Sequence plus a lag window.** Heuristic, can still miss rows.
- **Logical replication / CDC to clients.** Overkill.
- **CRDTs.** Unnecessary for single-user data.

## Stage 7 implementation notes (2026-10-06)

- **Outbox:** built on the client, matching the decision.
  - Rename, summary and category links are queued per (document, field), so a newer edit replaces the older one before anything is sent.
  - Sending is in receipt order: the server keeps whatever arrives last.
  - Categories are set-replace.
  - A document that no longer exists (404) drops its edits; delete wins.
- **Not offline yet:** tag confirmation and key-point edits still need a connection.
- **Queued uploads:**
  - If the upload hasn't started, an offline rename or category change travels with `initiate`: no outbox entry and no extra request.
  - If it has started, the edit waits in the outbox until the upload completes, then it is sent. One document, no duplicate (OFF-7; verified on the emulator).
- **Sync:** a sync page re-applies pending outbox fields over the incoming rows, so the screen never flips back to the server's older value.
- **No server change was needed:** the existing PATCH and PUT endpoints are last-writer-wins by receipt order.
