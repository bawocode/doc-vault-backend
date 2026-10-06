-- Load-test library (Stage 11): one account with 5,000 ready documents and 10,000 embedded chunks.
-- Isolated from real users (its own user id). Remove: DELETE FROM users WHERE email = 'perf@example.com';
-- Run: docker exec -i docvault-postgres-1 psql -U postgres -d docvault < perf/seed-perf.sql
\set ON_ERROR_STOP on
\set uid '\'0192f000-0000-7000-8000-0000000fe4f0\''
BEGIN;
SET LOCAL session_replication_role = replica; -- bulk load: skip per-row triggers (tombstones, xid)

DELETE FROM users WHERE id = :uid;
INSERT INTO users (id, email) VALUES (:uid, 'perf@example.com');
INSERT INTO auth_identities (id, user_id, provider, subject, email)
VALUES (gen_random_uuid(), :uid, 'email', 'perf@example.com', 'perf@example.com');

CREATE TEMP TABLE w(n int, word text) ON COMMIT DROP;
INSERT INTO w SELECT ordinality, word FROM unnest(string_to_array(
  'lease rent deposit tenancy landlord invoice payment insurance policy excess claim renewal contract salary probation notice '
  || 'pension mortgage boiler warranty passport school broadband gym vet booster council tax water gas electricity bank statement '
  || 'loan interest settlement receipt refund appointment prescription dentist travel booking flight hotel visa licence vehicle',
  ' ')) WITH ORDINALITY AS t(word, ordinality);

WITH gen AS (SELECT g, gen_random_uuid() AS id FROM generate_series(1, 5000) g)
INSERT INTO documents (id, user_id, sha256, original_filename, title, file_type, mime_type, size_bytes, status, stage,
                       blob_key, index_status, summary_status, fts_config, ready_at, page_count, summary)
SELECT d.id, :uid, decode(md5(d.id::text) || md5(d.id::text || 'x'), 'hex'),
       'perf-' || g || '.pdf', initcap(w1.word) || ' ' || initcap(w2.word) || ' ' || g,
       'pdf', 'application/pdf', 50000 + g, 'ready', 'done',
       'u/perf/d/' || d.id || '/original', 'done', 'done', 'english', now() - (g || ' minutes')::interval, 2,
       'A ' || w1.word || ' document about ' || w2.word || ' and ' || w3.word || '.'
FROM gen d
JOIN w w1 ON w1.n = 1 + (g * 7) % 48
JOIN w w2 ON w2.n = 1 + (g * 13) % 48
JOIN w w3 ON w3.n = 1 + (g * 29) % 48;

INSERT INTO chunks (id, document_id, user_id, ordinal, page_from, start_offset, page_to, end_offset, heading_path,
                    heading_text, text, token_count, fts_config, embedding, embedding_version)
SELECT gen_random_uuid(), d.id, :uid, o, o + 1, 0, o + 1, 400, ARRAY[w1.word], initcap(w1.word),
       'The ' || w1.word || ' section explains the ' || w2.word || ' terms, including ' || w3.word
         || ' amounts of ' || (o * 97 + length(d.title)) || ' pounds due by the ' || (1 + o % 28) || 'th, and what happens to the '
         || w2.word || ' if the ' || w3.word || ' changes. ' || repeat('Further details about ' || w1.word || ' follow. ', 6),
       120, 'english',
       (SELECT array_agg(random() - 0.5)::vector(1024)::halfvec(1024) FROM generate_series(1, 1024) WHERE d.id IS NOT NULL),
       1
FROM documents d
CROSS JOIN generate_series(0, 1) o
JOIN w w1 ON w1.n = 1 + (abs(hashtext(d.id::text)) + o) % 48
JOIN w w2 ON w2.n = 1 + (abs(hashtext(d.id::text || 'b')) + o) % 48
JOIN w w3 ON w3.n = 1 + (abs(hashtext(d.id::text || 'c')) + o) % 48
WHERE d.user_id = :uid;

UPDATE users SET storage_used_bytes = (SELECT sum(size_bytes) FROM documents WHERE user_id = :uid) WHERE id = :uid;
COMMIT;
ANALYZE documents; ANALYZE chunks;
SELECT (SELECT count(*) FROM documents WHERE user_id = :uid) AS documents,
       (SELECT count(*) FROM chunks WHERE user_id = :uid AND embedding IS NOT NULL) AS embedded_chunks;
