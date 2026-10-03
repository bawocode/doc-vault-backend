-- DocVault schema v1 — DRAFT (Phase 2)
-- Validated by docs/database/validate.sh against pgvector/pgvector:pg16.
-- Stage 1+ turns this into Drizzle schema + reviewed SQL migrations (ADR-0007).
-- Conventions: uuid PKs (UUIDv7 generated in app), timestamptz UTC, text+CHECK instead of enums
-- (enums can't drop values), user_id on every user-owned row, composite (id, user_id) FKs so a
-- row can never reference another user's row, RLS FORCEd on every user table.

BEGIN;

CREATE EXTENSION IF NOT EXISTS vector;     -- pgvector >= 0.8 (halfvec, HNSW iterative scans)
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- ---------------------------------------------------------------- roles
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'docvault_app')    THEN CREATE ROLE docvault_app    NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'docvault_worker') THEN CREATE ROLE docvault_worker NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'docvault_maint')  THEN CREATE ROLE docvault_maint  NOLOGIN BYPASSRLS; END IF;
  -- Owns the pre-login lookup functions only. FORCE RLS applies to table owners, so a
  -- SECURITY DEFINER function owned by the schema owner would see nothing.
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'docvault_auth')   THEN CREATE ROLE docvault_auth   NOLOGIN BYPASSRLS; END IF;
END $$;

-- ---------------------------------------------------------------- helpers
CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

CREATE FUNCTION set_change_xid() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN NEW.change_xid := pg_current_xact_id(); RETURN NEW; END $$;

-- ---------------------------------------------------------------- users & auth
CREATE TABLE users (
  id                  uuid PRIMARY KEY,
  email               citext NOT NULL UNIQUE,
  display_name        text CHECK (char_length(display_name) <= 80),
  plan                text NOT NULL DEFAULT 'free',
  storage_used_bytes  bigint NOT NULL DEFAULT 0 CHECK (storage_used_bytes >= 0),
  storage_quota_bytes bigint CHECK (storage_quota_bytes > 0),
  settings            jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth_identities (
  id           uuid PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider     text NOT NULL CHECK (provider IN ('email','apple','google')),
  subject      text NOT NULL,                 -- normalised email, or provider `sub`
  email        citext,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  UNIQUE (provider, subject)
);
CREATE INDEX ON auth_identities (user_id);

CREATE TABLE passkey_credentials (          -- Stage 9
  id            uuid PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id bytea NOT NULL UNIQUE,
  public_key    bytea NOT NULL,
  sign_count    bigint NOT NULL DEFAULT 0,
  transports    text[] NOT NULL DEFAULT '{}',
  aaguid        uuid,
  backed_up     boolean NOT NULL DEFAULT false,
  name          text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);
CREATE INDEX ON passkey_credentials (user_id);

CREATE TABLE refresh_tokens (
  id           uuid PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id    uuid NOT NULL,
  token_hash   bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  device_id    uuid,
  auth_time    timestamptz NOT NULL,
  amr          text[] NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at   timestamptz,
  replaced_by  uuid
);
CREATE INDEX ON refresh_tokens (user_id);
CREATE INDEX ON refresh_tokens (family_id);

CREATE TABLE devices (
  id           uuid PRIMARY KEY,               -- client-generated install id
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform     text NOT NULL CHECK (platform IN ('android','ios')),
  push_token   text,
  app_version  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON devices (user_id);

-- ---------------------------------------------------------------- categories & tags
CREATE TABLE categories (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id   uuid,
  name        citext NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  color_key   text NOT NULL CHECK (color_key IN ('work','finance','personal','manuals','research','teal','rose','slate')),
  icon_key    text NOT NULL,
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  change_xid  xid8 NOT NULL DEFAULT pg_current_xact_id(),
  UNIQUE (id, user_id),
  UNIQUE NULLS NOT DISTINCT (user_id, parent_id, name),
  FOREIGN KEY (parent_id, user_id) REFERENCES categories(id, user_id) ON DELETE CASCADE,
  CHECK (parent_id IS DISTINCT FROM id)
);
CREATE INDEX ON categories (user_id, change_xid);

-- One level of nesting (ARCH p.7): a child can't have children; a parent can't become a child.
CREATE FUNCTION enforce_category_depth() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM categories WHERE id = NEW.parent_id AND parent_id IS NOT NULL) THEN
      RAISE EXCEPTION 'category nesting deeper than one level' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM categories WHERE parent_id = NEW.id) THEN
      RAISE EXCEPTION 'a category with sub-categories cannot be nested' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER categories_depth BEFORE INSERT OR UPDATE OF parent_id ON categories
  FOR EACH ROW EXECUTE FUNCTION enforce_category_depth();

CREATE TABLE tags (
  id         uuid PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       citext NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, name),
  UNIQUE (id, user_id)
);

-- ---------------------------------------------------------------- documents
CREATE TABLE documents (
  id                      uuid PRIMARY KEY,                -- client-generated UUIDv7 (ADR-0008)
  user_id                 uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sha256                  bytea NOT NULL CHECK (octet_length(sha256) = 32),
  original_filename       text NOT NULL CHECK (char_length(original_filename) <= 255),
  title                   text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  title_source            text NOT NULL DEFAULT 'filename' CHECK (title_source IN ('filename','ai','user')),
  file_type               text NOT NULL CHECK (file_type IN ('pdf','docx','other')),
  mime_type               text NOT NULL,
  size_bytes              bigint NOT NULL CHECK (size_bytes > 0),
  page_count              integer CHECK (page_count > 0),
  language                text,                            -- ISO 639-1, detected
  fts_config              regconfig NOT NULL DEFAULT 'simple',
  status                  text NOT NULL CHECK (status IN ('uploading','processing','ready','failed','deleting')),
  stage                   text NOT NULL CHECK (stage IN ('upload','read','summarise','done')),
  failure_stage           text CHECK (failure_stage IN ('upload','read')),
  failure_code            text,
  ocr                     boolean NOT NULL DEFAULT false,
  ocr_pages               integer NOT NULL DEFAULT 0,
  summary                 text CHECK (char_length(summary) <= 400),
  key_points              jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(key_points) = 'array'),
  doc_type                text,
  example_questions       jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(example_questions) = 'array'),
  summary_status          text NOT NULL DEFAULT 'pending'
                            CHECK (summary_status IN ('pending','done','failed_retrying','not_applicable')),
  index_status            text NOT NULL DEFAULT 'pending'
                            CHECK (index_status IN ('pending','lexical','done','lexical_degraded','not_applicable')),
  user_edited             jsonb NOT NULL DEFAULT '{}'::jsonb,   -- {"title":true,"summary":true,"keyPoints":true}
  suggestion_state        text NOT NULL DEFAULT 'none' CHECK (suggestion_state IN ('none','pending','accepted','skipped')),
  suggested_category_id   uuid,
  suggested_category_name text,
  doc_vector              halfvec(1024),
  doc_vector_version      smallint,
  blob_key                text NOT NULL,
  rendition_key           text,
  layout_key              text,
  thumb_keys              jsonb,
  pipeline_version        smallint NOT NULL DEFAULT 1,
  title_tsv               tsvector GENERATED ALWAYS AS (to_tsvector(fts_config, title)) STORED,
  last_opened_at          timestamptz,
  ready_at                timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  change_xid              xid8 NOT NULL DEFAULT pg_current_xact_id(),
  UNIQUE (id, user_id),
  FOREIGN KEY (suggested_category_id, user_id) REFERENCES categories(id, user_id)
    ON DELETE SET NULL (suggested_category_id),
  CHECK ((status = 'failed') = (failure_stage IS NOT NULL))
);
-- SHA-256 dedupe is per user (OQ-10); a document being deleted doesn't block re-upload.
CREATE UNIQUE INDEX documents_user_sha256 ON documents (user_id, sha256) WHERE status <> 'deleting';
CREATE INDEX documents_feed       ON documents (user_id, created_at DESC);
CREATE INDEX documents_sync       ON documents (user_id, change_xid);
CREATE INDEX documents_title_tsv  ON documents USING gin (title_tsv);
CREATE INDEX documents_inflight   ON documents (updated_at) WHERE status IN ('uploading','processing','deleting');
CREATE INDEX documents_doc_vector ON documents USING hnsw (doc_vector halfvec_cosine_ops);

CREATE TABLE document_categories (
  document_id uuid NOT NULL,
  category_id uuid NOT NULL,
  user_id     uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, category_id),
  FOREIGN KEY (document_id, user_id) REFERENCES documents(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (category_id, user_id) REFERENCES categories(id, user_id) ON DELETE CASCADE
);
CREATE INDEX ON document_categories (category_id);

CREATE TABLE document_tags (
  document_id uuid NOT NULL,
  tag_id      uuid NOT NULL,
  user_id     uuid NOT NULL,
  source      text NOT NULL CHECK (source IN ('ai','user')),
  confirmed   boolean NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, tag_id),
  FOREIGN KEY (document_id, user_id) REFERENCES documents(id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (tag_id, user_id)      REFERENCES tags(id, user_id)      ON DELETE CASCADE,
  CHECK (source = 'ai' OR confirmed)
);
CREATE INDEX ON document_tags (tag_id);

CREATE TABLE upload_sessions (
  id           uuid PRIMARY KEY,
  user_id      uuid NOT NULL,
  document_id  uuid NOT NULL,
  s3_upload_id text NOT NULL,
  object_key   text NOT NULL,
  part_size    integer NOT NULL CHECK (part_size >= 5242880),
  part_count   integer NOT NULL CHECK (part_count BETWEEN 1 AND 10000),
  status       text NOT NULL CHECK (status IN ('active','completed','aborted','expired')),
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  FOREIGN KEY (document_id, user_id) REFERENCES documents(id, user_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX upload_sessions_one_active ON upload_sessions (document_id) WHERE status = 'active';
CREATE INDEX upload_sessions_expiry ON upload_sessions (expires_at) WHERE status = 'active';

CREATE TABLE document_pages (
  document_id uuid NOT NULL,
  page_no     integer NOT NULL CHECK (page_no >= 1),
  user_id     uuid NOT NULL,
  width_pt    real NOT NULL,
  height_pt   real NOT NULL,
  rotation    smallint NOT NULL DEFAULT 0 CHECK (rotation IN (0,90,180,270)),
  ocr         boolean NOT NULL DEFAULT false,
  char_count  integer NOT NULL,
  text        text NOT NULL,
  PRIMARY KEY (document_id, page_no),
  FOREIGN KEY (document_id, user_id) REFERENCES documents(id, user_id) ON DELETE CASCADE
);

CREATE TABLE chunks (
  id                uuid PRIMARY KEY,
  document_id       uuid NOT NULL,
  user_id           uuid NOT NULL,          -- denormalised: RLS + filter inside vector query (ARCH p.4)
  ordinal           integer NOT NULL,
  page_from         integer NOT NULL,
  start_offset      integer NOT NULL,       -- char offset into document_pages(page_from).text
  page_to           integer NOT NULL,
  end_offset        integer NOT NULL,       -- char offset into document_pages(page_to).text
  heading_path      text[] NOT NULL DEFAULT '{}',
  heading_text      text NOT NULL DEFAULT '',   -- heading_path joined with ' › ' (app-maintained; generated cols need immutable fns)
  text              text NOT NULL,
  token_count       integer NOT NULL CHECK (token_count > 0),
  fts_config        regconfig NOT NULL,
  tsv               tsvector GENERATED ALWAYS AS (
                      setweight(to_tsvector(fts_config, heading_text), 'B') ||
                      setweight(to_tsvector(fts_config, text), 'C')) STORED,
  embedding         halfvec(1024),
  embedding_version smallint,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, ordinal),
  FOREIGN KEY (document_id, user_id) REFERENCES documents(id, user_id) ON DELETE CASCADE,
  CHECK (page_to >= page_from),
  CHECK ((embedding IS NULL) = (embedding_version IS NULL))
);
CREATE INDEX chunks_user      ON chunks (user_id);
CREATE INDEX chunks_document  ON chunks (document_id);
CREATE INDEX chunks_tsv       ON chunks USING gin (tsv);
CREATE INDEX chunks_embedding ON chunks USING hnsw (embedding halfvec_cosine_ops) WITH (m = 16, ef_construction = 64);

-- ---------------------------------------------------------------- Ask
CREATE TABLE conversations (
  id              uuid PRIMARY KEY,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope_type      text NOT NULL CHECK (scope_type IN ('all','category','document','documents')),
  scope_ids       uuid[] NOT NULL DEFAULT '{}',
  title           text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, user_id),
  CHECK ((scope_type = 'all') = (cardinality(scope_ids) = 0))
);
CREATE INDEX ON conversations (user_id, last_message_at DESC);

CREATE TABLE messages (
  id                   uuid PRIMARY KEY,
  conversation_id      uuid NOT NULL,
  user_id              uuid NOT NULL,
  role                 text NOT NULL CHECK (role IN ('user','assistant')),
  content              text NOT NULL,
  status               text NOT NULL CHECK (status IN ('complete','streaming','partial','error','not_found')),
  client_message_id    uuid,
  -- [{index, chunkId, documentId, documentTitle, page, quote, headingPath, sourceDeleted}]
  citations            jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- every passage shown in the passages sheet: [{chunkId, documentId, page, score, cited}]
  retrieved            jsonb NOT NULL DEFAULT '[]'::jsonb,
  gaps                 jsonb NOT NULL DEFAULT '[]'::jsonb,   -- "Not found: …" segments
  checked_document_ids uuid[] NOT NULL DEFAULT '{}',
  model                text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, user_id),
  UNIQUE (user_id, client_message_id),
  FOREIGN KEY (conversation_id, user_id) REFERENCES conversations(id, user_id) ON DELETE CASCADE
);
CREATE INDEX ON messages (conversation_id, created_at);

-- Which documents a message drew on; lets the purge job scrub citations (ASK-14). No FK to
-- documents on purpose: rows are removed by the purge job after scrubbing.
CREATE TABLE message_sources (
  message_id  uuid NOT NULL,
  document_id uuid NOT NULL,
  user_id     uuid NOT NULL,
  PRIMARY KEY (message_id, document_id),
  FOREIGN KEY (message_id, user_id) REFERENCES messages(id, user_id) ON DELETE CASCADE
);
CREATE INDEX ON message_sources (document_id);

CREATE TABLE feedback (
  id             uuid PRIMARY KEY,
  user_id        uuid NOT NULL,
  message_id     uuid NOT NULL,
  citation_index integer,
  chunk_id       uuid,
  document_id    uuid,
  rating         text NOT NULL CHECK (rating IN ('up','down')),
  reason         text CHECK (char_length(reason) <= 500),
  query_text     text,                      -- retained 90 days (maintenance), purged with document
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (message_id, user_id) REFERENCES messages(id, user_id) ON DELETE CASCADE
);
CREATE INDEX ON feedback (document_id);
CREATE INDEX ON feedback (created_at);

-- ---------------------------------------------------------------- Research
CREATE TABLE research_runs (
  id                uuid PRIMARY KEY,
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id   uuid,
  source_message_id uuid,
  question          text NOT NULL,
  scope_type        text NOT NULL CHECK (scope_type IN ('all','category','document','documents')),
  scope_ids         uuid[] NOT NULL DEFAULT '{}',
  status            text NOT NULL CHECK (status IN ('queued','decomposing','retrieving','writing','verifying','complete','failed','cancelled')),
  failed_step       text,
  checkpoint        jsonb NOT NULL DEFAULT '{}'::jsonb,   -- subQuestions, chunkIds per sub-q, drafted sections
  progress          jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_code        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  started_at        timestamptz,
  finished_at       timestamptz,
  UNIQUE (id, user_id),
  FOREIGN KEY (conversation_id, user_id) REFERENCES conversations(id, user_id) ON DELETE SET NULL (conversation_id)
);
CREATE INDEX ON research_runs (user_id, created_at DESC);

CREATE TABLE research_notes (
  id                  uuid PRIMARY KEY,
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  run_id              uuid,
  question            text NOT NULL,
  summary             text,
  body_md             text NOT NULL,
  sections            jsonb NOT NULL DEFAULT '[]'::jsonb,
  citations           jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_document_ids uuid[] NOT NULL DEFAULT '{}',
  passage_count       integer NOT NULL DEFAULT 0,
  tsv                 tsvector GENERATED ALWAYS AS (
                        setweight(to_tsvector('simple', question), 'A') ||
                        setweight(to_tsvector('simple', body_md), 'C')) STORED,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  change_xid          xid8 NOT NULL DEFAULT pg_current_xact_id(),
  UNIQUE (id, user_id),
  FOREIGN KEY (run_id, user_id) REFERENCES research_runs(id, user_id) ON DELETE SET NULL (run_id)
);
CREATE INDEX ON research_notes (user_id, change_xid);
CREATE INDEX ON research_notes USING gin (tsv);

CREATE TABLE note_sources (
  note_id       uuid NOT NULL,
  document_id   uuid NOT NULL,
  user_id       uuid NOT NULL,
  passage_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (note_id, document_id),
  FOREIGN KEY (note_id, user_id) REFERENCES research_notes(id, user_id) ON DELETE CASCADE
);
CREATE INDEX ON note_sources (document_id);

-- ---------------------------------------------------------------- jobs, usage, privacy
CREATE TABLE jobs (
  id           uuid PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id  uuid,
  queue        text NOT NULL,
  stage        text NOT NULL,
  attempt      integer NOT NULL DEFAULT 1,
  status       text NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled')),
  bull_job_id  text,
  error_code   text,
  error_detail text,                        -- sanitised; never document content
  queued_at    timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  duration_ms  integer,
  FOREIGN KEY (document_id, user_id) REFERENCES documents(id, user_id) ON DELETE CASCADE
);
CREATE INDEX ON jobs (document_id, queued_at);

CREATE TABLE ai_usage (
  id                 uuid PRIMARY KEY,
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose            text NOT NULL,
  provider           text NOT NULL,
  model              text NOT NULL,
  input_tokens       integer NOT NULL DEFAULT 0,
  output_tokens      integer NOT NULL DEFAULT 0,
  cache_read_tokens  integer NOT NULL DEFAULT 0,
  cache_write_tokens integer NOT NULL DEFAULT 0,
  latency_ms         integer,
  cost_micros        bigint NOT NULL DEFAULT 0,
  document_id        uuid,
  message_id         uuid,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON ai_usage (user_id, created_at);

CREATE TABLE share_links (
  id               uuid PRIMARY KEY,
  user_id          uuid NOT NULL,
  document_id      uuid NOT NULL,
  token_hash       bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  expires_at       timestamptz NOT NULL,
  revoked_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_accessed_at timestamptz,
  access_count     integer NOT NULL DEFAULT 0,
  FOREIGN KEY (document_id, user_id) REFERENCES documents(id, user_id) ON DELETE CASCADE,
  CHECK (expires_at <= created_at + interval '30 days')
);
CREATE INDEX ON share_links (user_id);

CREATE TABLE exports (
  id          uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status      text NOT NULL CHECK (status IN ('queued','running','complete','failed','cancelled','expired')),
  progress    jsonb NOT NULL DEFAULT '{}'::jsonb,
  checkpoint  jsonb NOT NULL DEFAULT '{}'::jsonb,   -- multipart upload id, parts, zip entry table (resume)
  object_key  text,
  size_bytes  bigint,
  expires_at  timestamptz,
  error_code  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX ON exports (user_id, created_at DESC);

CREATE TABLE tombstones (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entity     text NOT NULL CHECK (entity IN ('document','category','research_note')),
  entity_id  uuid NOT NULL,
  change_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON tombstones (user_id, change_xid);
CREATE INDEX ON tombstones (created_at);

CREATE TABLE audit_events (                 -- security-relevant actions only; never content
  id         uuid PRIMARY KEY,
  user_id    uuid,                          -- set NULL by account purge
  action     text NOT NULL,
  ip_hash    bytea,
  user_agent text,
  metadata   jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON audit_events (user_id, created_at);

CREATE TABLE deletion_receipts (            -- outlives the account; no user link
  reference    text PRIMARY KEY,
  completed_at timestamptz NOT NULL,
  counts       jsonb NOT NULL,
  email_hash   bytea NOT NULL
);

-- ---------------------------------------------------------------- triggers: updated_at, sync, tombstones
CREATE TRIGGER users_updated         BEFORE UPDATE ON users          FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER categories_updated    BEFORE UPDATE ON categories     FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER documents_updated     BEFORE UPDATE ON documents      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER conversations_updated BEFORE UPDATE ON conversations  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER notes_updated         BEFORE UPDATE ON research_notes FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER categories_xid BEFORE UPDATE ON categories     FOR EACH ROW EXECUTE FUNCTION set_change_xid();
CREATE TRIGGER documents_xid  BEFORE UPDATE ON documents      FOR EACH ROW EXECUTE FUNCTION set_change_xid();
CREATE TRIGGER notes_xid      BEFORE UPDATE ON research_notes FOR EACH ROW EXECUTE FUNCTION set_change_xid();

-- Link-table changes bump the parent document so it re-syncs with its tags/categories.
CREATE FUNCTION touch_parent_document() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE documents SET change_xid = pg_current_xact_id()
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.document_id ELSE NEW.document_id END;
  RETURN NULL;
END $$;
CREATE TRIGGER document_categories_touch AFTER INSERT OR UPDATE OR DELETE ON document_categories
  FOR EACH ROW EXECUTE FUNCTION touch_parent_document();
CREATE TRIGGER document_tags_touch AFTER INSERT OR UPDATE OR DELETE ON document_tags
  FOR EACH ROW EXECUTE FUNCTION touch_parent_document();

-- Tombstones for synced entities. Skipped during account purge (the whole account goes).
CREATE FUNCTION write_tombstone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('app.purging_account', true), '') <> 'on' THEN
    INSERT INTO tombstones (user_id, entity, entity_id) VALUES (OLD.user_id, TG_ARGV[0], OLD.id);
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER documents_tomb  AFTER DELETE ON documents      FOR EACH ROW EXECUTE FUNCTION write_tombstone('document');
CREATE TRIGGER categories_tomb AFTER DELETE ON categories     FOR EACH ROW EXECUTE FUNCTION write_tombstone('category');
CREATE TRIGGER notes_tomb      AFTER DELETE ON research_notes FOR EACH ROW EXECUTE FUNCTION write_tombstone('research_note');

-- ---------------------------------------------------------------- RLS
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'auth_identities','passkey_credentials','refresh_tokens','devices','categories','tags',
    'documents','document_categories','document_tags','upload_sessions','document_pages','chunks',
    'conversations','messages','message_sources','feedback','research_runs','research_notes',
    'note_sources','jobs','ai_usage','share_links','exports','tombstones']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY owner ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO docvault_app, docvault_worker', t);
    EXECUTE format('GRANT SELECT, UPDATE ON %I TO docvault_maint', t);
  END LOOP;
END $$;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY owner ON users USING (id = app_user_id()) WITH CHECK (id = app_user_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON users TO docvault_app, docvault_worker;
GRANT SELECT, UPDATE ON users TO docvault_maint;

-- audit: users can append their own events; nobody reads via app roles.
ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY append_own ON audit_events FOR INSERT WITH CHECK (user_id IS NULL OR user_id = app_user_id());
GRANT INSERT ON audit_events TO docvault_app, docvault_worker;
GRANT SELECT, INSERT, UPDATE ON audit_events TO docvault_maint;
GRANT SELECT, INSERT ON deletion_receipts TO docvault_maint;
GRANT USAGE ON SCHEMA public TO docvault_app, docvault_worker, docvault_maint;

-- ---------------------------------------------------------------- auth lookups before a user is known
-- SECURITY DEFINER, fixed search_path, minimal columns (ADR-0007).
CREATE FUNCTION auth_find_identity(p_provider text, p_subject text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT user_id FROM auth_identities WHERE provider = p_provider AND subject = p_subject $$;

CREATE FUNCTION auth_find_refresh_token(p_hash bytea)
RETURNS TABLE (id uuid, user_id uuid, family_id uuid, expires_at timestamptz, revoked_at timestamptz, replaced_by uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT id, user_id, family_id, expires_at, revoked_at, replaced_by FROM refresh_tokens WHERE token_hash = p_hash $$;

GRANT SELECT ON auth_identities, refresh_tokens TO docvault_auth;
-- New owner needs CREATE on the schema during ALTER OWNER (superusers skip the check; found in Stage 1).
GRANT CREATE ON SCHEMA public TO docvault_auth;
ALTER FUNCTION auth_find_identity(text, text) OWNER TO docvault_auth;
ALTER FUNCTION auth_find_refresh_token(bytea) OWNER TO docvault_auth;
REVOKE CREATE ON SCHEMA public FROM docvault_auth;
REVOKE ALL ON FUNCTION auth_find_identity(text, text), auth_find_refresh_token(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_identity(text, text), auth_find_refresh_token(bytea) TO docvault_app;

COMMIT;
