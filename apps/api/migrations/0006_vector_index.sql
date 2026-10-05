-- Hand-written (ADR-0002, database-design §8): approximate nearest-neighbour index for semantic search.
-- Cosine distance on halfvec(1024). Built inside the migration transaction here (fine for local/CI);
-- in production, create it beforehand with CREATE INDEX CONCURRENTLY under the same name, so this
-- statement is a no-op and the table is never locked.
CREATE INDEX IF NOT EXISTS chunks_embedding_hnsw ON chunks USING hnsw (embedding halfvec_cosine_ops) WITH (m = 16, ef_construction = 64);
