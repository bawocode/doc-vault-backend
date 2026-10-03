-- Local/CI only (forward-only in production).
DROP FUNCTION IF EXISTS auth_find_refresh_token(bytea), auth_find_identity(text, text);
DROP POLICY IF EXISTS append_own ON audit_events;
ALTER TABLE audit_events DISABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS owner ON users;
ALTER TABLE users DISABLE ROW LEVEL SECURITY;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['auth_identities','refresh_tokens','devices','categories','tombstones'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS owner ON %I', t);
    EXECUTE format('ALTER TABLE %I DISABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
DROP TRIGGER IF EXISTS categories_tomb ON categories;
DROP TRIGGER IF EXISTS categories_depth ON categories;
DROP TRIGGER IF EXISTS categories_xid ON categories;
DROP TRIGGER IF EXISTS categories_updated ON categories;
DROP TRIGGER IF EXISTS users_updated ON users;
DROP FUNCTION IF EXISTS enforce_category_depth(), write_tombstone(), set_change_xid(), set_updated_at(), app_user_id();
