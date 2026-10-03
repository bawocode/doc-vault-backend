-- Hand-written (ADR-0007): triggers, RLS and grants for the Stage 2 tables.

-- Composite FK with SET NULL must only null the category column, never user_id (PG15 column list;
-- Drizzle can't express it). Validated in Phase 2 (draft assertion 7).
ALTER TABLE documents DROP CONSTRAINT documents_suggested_category_fk;
ALTER TABLE documents ADD CONSTRAINT documents_suggested_category_fk
  FOREIGN KEY (suggested_category_id, user_id) REFERENCES categories(id, user_id) ON DELETE SET NULL (suggested_category_id);

CREATE TRIGGER documents_updated BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER documents_xid     BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION set_change_xid();
CREATE TRIGGER documents_tomb    AFTER DELETE ON documents FOR EACH ROW EXECUTE FUNCTION write_tombstone('document');

-- Link-table changes bump the parent document so it re-syncs with its tags/categories (ADR-0008).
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

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['documents','document_categories','tags','document_tags','upload_sessions',
                           'document_pages','chunks','jobs'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY owner ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO docvault_app, docvault_worker', t);
    EXECUTE format('GRANT SELECT, UPDATE ON %I TO docvault_maint', t);
  END LOOP;
END $$;

-- Workers also delete tombstoned rows' descendants and read tombstones for verification.
GRANT SELECT, INSERT, DELETE ON tombstones TO docvault_worker;
