# ADR-0002 · Two search modes

**Status:** Accepted · **Sources:** ARCH p.4–5, HO-2 §5, HO-3 "Search merge", SCR-p13/14 · Resolves C-4, C-5

## Context

ARCH defines one pipeline: filters → lexical ∥ vector → RRF (k=60) → cross-encoder re-rank → group.

The design forbids reordering rows that are already visible:
- Keyword rows render on each keystroke.
- Meaning-based rows append under a "Related by meaning" divider.
- The keyword annotation says results come from the on-device SQLite index.

## Decision

### Mode A — Search screen (incremental)

1. **Local:** on each keystroke, query on-device FTS5 over:
   - card fields (title, summary, key points, tags), and
   - cached page text.

   Render the results in rank order.
2. **Server lexical:** `GET /v1/search/lexical` on each keystroke, no debounce. The previous request is cancelled.
   - Documents not already shown are appended. Rows already shown keep their position, and the server snippet replaces the local one only if that row had no snippet.
3. **Server semantic:** `GET /v1/search/semantic` after a 250 ms pause, with `exclude=` set to the IDs already shown.
   - Results append under "Related by meaning", with a `relatedLabel` explaining the match.
4. **Merge logic** is a pure shared-Kotlin function with exhaustive unit tests (SRCH-2).

### Mode B — Ask, Research, Similar documents (fused)

- Full ARCH pipeline in the API `RetrievalService`.
- Returns ungrouped top-k chunks for answering, or grouped documents for Similar.

### Common to both modes

- **Hard filters** (`user_id`, categories, tags, type, date) are applied inside both the lexical and vector SQL. They are never applied after ranking.
- **Lexical ranking:** `ts_rank_cd` with weights:
  - title (A) boosted via `documents.title_tsv`;
  - phrase matches (`<->` operators from `websearch_to_tsquery`) boosted;
  - recency tie-breaker on `last_opened_at`.

  This is not BM25 (C-3). The engine sits behind a `LexicalIndex` interface so ParadeDB, VectorChord-bm25 or Meilisearch can replace it if the eval justifies it.
- **Vector search:** pgvector HNSW, cosine, `halfvec(1024)`, with `hnsw.iterative_scan = relaxed_order` (pgvector ≥ 0.8) so the `user_id` filter keeps recall.
  - For users whose chunk count is below a threshold (initially 20k), the planner is steered to an exact scan via the `user_id` btree index. This gives perfect recall and is fast at that size.
  - The threshold is tuned in Stage 5 with a synthetic multi-tenant benchmark.
- **Re-rank:** a `Reranker` interface with a `none` implementation by default (OQ-3/14).
- **Degradation:** if the embedding provider fails or its circuit breaker is open, semantic search returns `200 { degraded: true, results: [] }` and Ask uses lexical-only retrieval.

## Consequences

- Visible lists never jump.
- Ranking improvements in Mode B land in Ask, Research and Similar together, as ARCH intends.
- Mode A gets RRF-quality ranking only within the semantic tail, which is acceptable because the design prioritises stability.
- Two endpoints instead of one.

## Alternatives

- **A single fused endpoint rendered once complete.** Breaks the < 150 ms keystroke budget and the no-reorder rule.
- **Streaming fused results.** Still reorders.
