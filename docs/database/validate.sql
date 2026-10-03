-- Assertions for schema.v1.draft.sql. Runs as the restricted roles, not superuser.
\set ON_ERROR_STOP 1
SELECT extversion AS pgvector_version FROM pg_extension WHERE extname = 'vector';

SET ROLE docvault_app;

-- Two users, each created under their own app.user_id (users RLS WITH CHECK id = app_user_id()).
BEGIN;
SELECT set_config('app.user_id', '00000000-0000-7000-8000-00000000000a', true);
INSERT INTO users (id, email) VALUES ('00000000-0000-7000-8000-00000000000a', 'a@example.com');
INSERT INTO auth_identities (id, user_id, provider, subject, email)
  VALUES (gen_random_uuid(), '00000000-0000-7000-8000-00000000000a', 'email', 'a@example.com', 'a@example.com');
INSERT INTO categories (id, user_id, name, color_key, icon_key)
  VALUES ('00000000-0000-7000-8000-0000000000c1', '00000000-0000-7000-8000-00000000000a', 'Finance', 'finance', 'wallet'),
         ('00000000-0000-7000-8000-0000000000c2', '00000000-0000-7000-8000-00000000000a', 'Work', 'work', 'briefcase');
INSERT INTO documents (id, user_id, sha256, original_filename, title, file_type, mime_type, size_bytes,
                       status, stage, blob_key, fts_config, suggested_category_id, suggestion_state)
  VALUES ('00000000-0000-7000-8000-0000000000d1', '00000000-0000-7000-8000-00000000000a',
          decode(repeat('ab', 32), 'hex'), 'policy.pdf', 'Home Insurance Policy', 'pdf', 'application/pdf', 1000,
          'ready', 'done', 'u/a/d/d1/original', 'english', '00000000-0000-7000-8000-0000000000c2', 'pending');
INSERT INTO chunks (id, document_id, user_id, ordinal, page_from, start_offset, page_to, end_offset,
                    heading_path, heading_text, text, token_count, fts_config, embedding, embedding_version)
  SELECT gen_random_uuid(), '00000000-0000-7000-8000-0000000000d1', '00000000-0000-7000-8000-00000000000a',
         g, 3, 0, 3, 100, ARRAY['2. What you pay'], '2. What you pay',
         CASE WHEN g = 1 THEN 'An excess of 250,000 applies to each claim, except claims for glass breakage.'
              ELSE 'Filler passage number ' || g END,
         20, 'english',
         (SELECT array_agg(random())::real[] FROM generate_series(1, 1024))::halfvec(1024), 1
  FROM generate_series(1, 50) g;
COMMIT;

BEGIN;
SELECT set_config('app.user_id', '00000000-0000-7000-8000-00000000000b', true);
INSERT INTO users (id, email) VALUES ('00000000-0000-7000-8000-00000000000b', 'b@example.com');
INSERT INTO categories (id, user_id, name, color_key, icon_key)
  VALUES ('00000000-0000-7000-8000-0000000000c9', '00000000-0000-7000-8000-00000000000b', 'Finance', 'finance', 'wallet');
-- Same bytes as user A: allowed, dedupe is per user.
INSERT INTO documents (id, user_id, sha256, original_filename, title, file_type, mime_type, size_bytes,
                       status, stage, blob_key)
  VALUES ('00000000-0000-7000-8000-0000000000d9', '00000000-0000-7000-8000-00000000000b',
          decode(repeat('ab', 32), 'hex'), 'policy.pdf', 'Bs copy', 'pdf', 'application/pdf', 1000,
          'processing', 'read', 'u/b/d/d9/original');
COMMIT;

-- 1. Isolation: B sees only B's rows; no setting = no rows.
DO $$ BEGIN
  PERFORM set_config('app.user_id', '00000000-0000-7000-8000-00000000000b', false);
  ASSERT (SELECT count(*) FROM documents) = 1, 'B must see exactly 1 document';
  ASSERT (SELECT count(*) FROM chunks) = 0, 'B must see no chunks';
  ASSERT (SELECT count(*) FROM users) = 1, 'B must see only itself';
  PERFORM set_config('app.user_id', '', false);
  ASSERT (SELECT count(*) FROM documents) = 0, 'no app.user_id must see nothing';
  RAISE NOTICE 'PASS 1 isolation';
END $$;

-- 2. B cannot write rows owned by A (RLS WITH CHECK).
DO $$ BEGIN
  PERFORM set_config('app.user_id', '00000000-0000-7000-8000-00000000000b', false);
  BEGIN
    INSERT INTO tags (id, user_id, name) VALUES (gen_random_uuid(), '00000000-0000-7000-8000-00000000000a', 'x');
    RAISE EXCEPTION 'FAIL: cross-user insert allowed';
  EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'PASS 2 cross-user insert rejected';
  END;
END $$;

-- 3. Composite FK: B's document can't be linked to A's category even if the id is known.
DO $$ BEGIN
  PERFORM set_config('app.user_id', '00000000-0000-7000-8000-00000000000b', false);
  BEGIN
    INSERT INTO document_categories (document_id, category_id, user_id)
      VALUES ('00000000-0000-7000-8000-0000000000d9', '00000000-0000-7000-8000-0000000000c1', '00000000-0000-7000-8000-00000000000b');
    RAISE EXCEPTION 'FAIL: cross-user link allowed';
  EXCEPTION WHEN foreign_key_violation THEN RAISE NOTICE 'PASS 3 cross-user link rejected by composite FK';
  END;
END $$;

-- 4. Per-user dedupe: A can't have the same bytes twice (unless deleting).
DO $$ BEGIN
  PERFORM set_config('app.user_id', '00000000-0000-7000-8000-00000000000a', false);
  BEGIN
    INSERT INTO documents (id, user_id, sha256, original_filename, title, file_type, mime_type, size_bytes, status, stage, blob_key)
      VALUES (gen_random_uuid(), '00000000-0000-7000-8000-00000000000a', decode(repeat('ab', 32), 'hex'),
              'dup.pdf', 'dup', 'pdf', 'application/pdf', 1, 'uploading', 'upload', 'k');
    RAISE EXCEPTION 'FAIL: duplicate sha256 allowed';
  EXCEPTION WHEN unique_violation THEN RAISE NOTICE 'PASS 4 per-user dedupe';
  END;
END $$;

-- 5. Category nesting limited to one level.
DO $$ BEGIN
  PERFORM set_config('app.user_id', '00000000-0000-7000-8000-00000000000a', false);
  INSERT INTO categories (id, user_id, parent_id, name, color_key, icon_key)
    VALUES ('00000000-0000-7000-8000-0000000000c3', '00000000-0000-7000-8000-00000000000a', '00000000-0000-7000-8000-0000000000c2', 'Atlas', 'work', 'folder');
  BEGIN
    INSERT INTO categories (id, user_id, parent_id, name, color_key, icon_key)
      VALUES (gen_random_uuid(), '00000000-0000-7000-8000-00000000000a', '00000000-0000-7000-8000-0000000000c3', 'Too deep', 'work', 'folder');
    RAISE EXCEPTION 'FAIL: 2-level nesting allowed';
  EXCEPTION WHEN check_violation THEN RAISE NOTICE 'PASS 5 nesting depth enforced';
  END;
END $$;

-- 6. Sync: link change bumps parent change_xid; delete writes a tombstone; xid cursor sees both.
DO $$
DECLARE before xid8; cursor_xmin xid8;
BEGIN
  PERFORM set_config('app.user_id', '00000000-0000-7000-8000-00000000000a', false);
  SELECT change_xid INTO before FROM documents WHERE id = '00000000-0000-7000-8000-0000000000d1';
  cursor_xmin := pg_snapshot_xmin(pg_current_snapshot());
  INSERT INTO document_categories (document_id, category_id, user_id)
    VALUES ('00000000-0000-7000-8000-0000000000d1', '00000000-0000-7000-8000-0000000000c1', '00000000-0000-7000-8000-00000000000a');
  ASSERT (SELECT change_xid FROM documents WHERE id = '00000000-0000-7000-8000-0000000000d1') > before, 'link must bump change_xid';
  ASSERT EXISTS (SELECT 1 FROM documents WHERE change_xid >= cursor_xmin), 'cursor must see touched doc';
  DELETE FROM categories WHERE id = '00000000-0000-7000-8000-0000000000c3';
  ASSERT EXISTS (SELECT 1 FROM tombstones WHERE entity = 'category' AND entity_id = '00000000-0000-7000-8000-0000000000c3' AND change_xid >= cursor_xmin), 'tombstone expected';
  RAISE NOTICE 'PASS 6 sync cursor + tombstones';
END $$;

-- 7. Deleting a suggested category nulls only suggested_category_id (PG15 column-list SET NULL).
DO $$ BEGIN
  PERFORM set_config('app.user_id', '00000000-0000-7000-8000-00000000000a', false);
  DELETE FROM categories WHERE id = '00000000-0000-7000-8000-0000000000c2';
  ASSERT (SELECT suggested_category_id IS NULL AND user_id IS NOT NULL FROM documents WHERE id = '00000000-0000-7000-8000-0000000000d1'), 'SET NULL (col) failed';
  RAISE NOTICE 'PASS 7 suggested category SET NULL';
END $$;

-- 8. Pre-login lookup works for the app role with no user set (SECURITY DEFINER under FORCE RLS).
DO $$ BEGIN
  PERFORM set_config('app.user_id', '', false);
  ASSERT auth_find_identity('email', 'a@example.com') = '00000000-0000-7000-8000-00000000000a', 'definer lookup failed';
  RAISE NOTICE 'PASS 8 auth lookup under FORCE RLS';
END $$;

-- 9. Hybrid retrieval SQL (Mode B) runs and finds the lexical hit; iterative scan setting exists.
SET hnsw.iterative_scan = relaxed_order;
SELECT set_config('app.user_id', '00000000-0000-7000-8000-00000000000a', false);
WITH q AS (SELECT websearch_to_tsquery('english', 'glass excess') || websearch_to_tsquery('simple', 'glass excess') AS tq,
                  (SELECT embedding FROM chunks WHERE ordinal = 7) AS qv),
lex AS (SELECT c.id, row_number() OVER (ORDER BY ts_rank_cd(c.tsv, q.tq) DESC) r
        FROM chunks c JOIN documents d ON d.id = c.document_id, q
        WHERE c.user_id = app_user_id() AND d.status = 'ready' AND c.tsv @@ q.tq LIMIT 50),
vec AS (SELECT c.id, row_number() OVER (ORDER BY c.embedding <=> q.qv) r
        FROM chunks c JOIN documents d ON d.id = c.document_id, q
        WHERE c.user_id = app_user_id() AND d.status = 'ready' AND c.embedding IS NOT NULL
        ORDER BY c.embedding <=> q.qv LIMIT 50)
SELECT count(*) AS fused, (SELECT count(*) FROM lex) AS lexical_hits
FROM (SELECT id, sum(1.0 / (60 + r)) rrf FROM (SELECT * FROM lex UNION ALL SELECT * FROM vec) u GROUP BY id) f;
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM chunks WHERE tsv @@ websearch_to_tsquery('english', 'glass excess')) = 1, 'lexical hit expected';
  RAISE NOTICE 'PASS 9 hybrid query';
END $$;

-- 10. Maintenance role sees across users (reaper); app role does not.
RESET ROLE;
SET ROLE docvault_maint;
DO $$ BEGIN
  ASSERT (SELECT count(*) FROM documents WHERE status IN ('uploading','processing')) = 1, 'maint must see B''s in-flight doc';
  RAISE NOTICE 'PASS 10 maintenance cross-user read';
END $$;

-- 11. Account purge: cascade delete without tombstone churn.
RESET ROLE;
SET ROLE docvault_app;
DO $$ BEGIN
  PERFORM set_config('app.user_id', '00000000-0000-7000-8000-00000000000a', false);
  PERFORM set_config('app.purging_account', 'on', false);
  DELETE FROM users WHERE id = '00000000-0000-7000-8000-00000000000a';
  ASSERT (SELECT count(*) FROM documents) = 0 AND (SELECT count(*) FROM chunks) = 0, 'residue after purge';
  ASSERT (SELECT count(*) FROM tombstones) = 0, 'tombstones must cascade away';
  RAISE NOTICE 'PASS 11 account purge cascade, zero residue';
END $$;

\echo ALL SCHEMA ASSERTIONS PASSED
