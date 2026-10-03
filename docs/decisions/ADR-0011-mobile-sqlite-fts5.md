# ADR-0011 · Mobile SQLite driver with FTS5

**Status:** **Proposed — Stage 0 spike (OQ-24)** · **Sources:** ARCH p.6–7, p.10 (SQLite + FTS5)

## Context

- **iOS** system SQLite is compiled with FTS5.
- **Android**'s framework SQLite build varies by OS version and is not guaranteed to include FTS5. That is why Room supports only FTS3 and FTS4.

## Proposal

- Use SQLDelight 2.x for the schema and typed queries on both platforms.
- On Android, back SQLDelight with a **bundled, current SQLite** compiled with FTS5, via a `SupportSQLiteOpenHelper.Factory` from a maintained bundled-SQLite artifact, or the AndroidX bundled driver if SQLDelight supports it at Stage 0.
- The spike verifies all of the following:
  - `CREATE VIRTUAL TABLE … USING fts5` works on API 28 and API 36 emulators;
  - `bm25()` ranking;
  - the `unicode61 remove_diacritics 2` tokenizer;
  - APK size delta.

**Fallback:** FTS4 with a `matchinfo`-based rank function on Android. Search behaviour is slightly weaker, and the copy is unchanged.

## Local schema (outline)

- `card(id, title, summary, key_points, tags, categories, status, …)`
- `card_fts USING fts5(title, summary, key_points, tags, content='card')`
- `page_text_fts USING fts5(text, document_id UNINDEXED, page UNINDEXED)`, holding cached documents only, evicted with the file after 30 days unopened.
