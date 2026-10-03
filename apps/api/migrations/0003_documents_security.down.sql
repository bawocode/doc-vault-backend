-- Local/CI only.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['documents','document_categories','tags','document_tags','upload_sessions',
                           'document_pages','chunks','jobs'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS owner ON %I', t);
    EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
DROP TRIGGER IF EXISTS document_tags_touch ON document_tags;
DROP TRIGGER IF EXISTS document_categories_touch ON document_categories;
DROP FUNCTION IF EXISTS touch_parent_document();
DROP TRIGGER IF EXISTS documents_tomb ON documents;
DROP TRIGGER IF EXISTS documents_xid ON documents;
DROP TRIGGER IF EXISTS documents_updated ON documents;
