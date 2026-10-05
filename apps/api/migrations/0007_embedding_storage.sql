-- Hand-written (ADR-0002, PERF-1): keep chunk embeddings inline in the heap. halfvec's default storage
-- is EXTERNAL, so every 2 KB vector lived in the TOAST table and an exact scan paid one extra lookup per
-- row (20k chunks: ~340 ms → ~96 ms inline, docs/evals/semantic-perf.md). MAIN keeps the vector in the
-- row and lets long chunk text move out instead. Metadata-only: rows written before this keep their
-- old layout until rewritten (re-embed, or VACUUM FULL in a maintenance window).
ALTER TABLE chunks ALTER COLUMN embedding SET STORAGE MAIN;
