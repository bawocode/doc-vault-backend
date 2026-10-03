# ADR-0011 · Mobile SQLite driver with FTS5

**Status:** Accepted (2026-10-03, Stage 0 spike, OQ-24): bundled SQLite on Android · **Sources:** ARCH p.6–7, p.10 (SQLite + FTS5)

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

## Stage 0 spike result (2026-10-03)

`apps/mobile/androidApp/src/androidTest/.../Fts5SpikeTest.kt` on an API 36.1 emulator (x86_64):

| SQLite | Version | FTS5 | bm25 ranking | `unicode61 remove_diacritics 2` | Prefix `proba*` |
|---|---|---|---|---|---|
| Platform (`android.database.sqlite`) | 3.50.4 | **no** | — | — | — |
| Bundled (`androidx.sqlite:sqlite-bundled:2.7.1`) | 3.50.1 | yes | yes (expected order) | yes (`cafe` matches `Café`) | yes |

Even the newest Android platform SQLite lacks FTS5, which confirms the risk. **Decision:** the Android driver uses the bundled SQLite. iOS uses the system SQLite, which includes FTS5.

**Stage 1 decision:** SQLDelight (async generation) on `androidx.sqlite:sqlite-bundled` on **both** platforms, through `com.eygraber:sqldelight-androidx-driver:0.2.2`. One SQLite version and one code path everywhere. It is a 0.x community library; the fallback is a small in-house `SqlDriver` over `androidx.sqlite` if it stalls.

**Still open:**
- Measuring the APK size delta.
- An API 28 run. No API 28 system image is installed locally; the bundled library ships its own native SQLite, so it should not depend on the API level, but this hasn't been verified.
