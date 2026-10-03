-- Hand-written (ADR-0007): helpers, triggers, RLS, grants and pre-login lookup functions for the
-- Stage 1 tables. Mirrors docs/database/schema.v1.draft.sql (validated in Phase 2).
-- Requires the roles and extensions created by infra/postgres/init (or production IaC).

CREATE FUNCTION app_user_id() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

CREATE FUNCTION set_change_xid() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN NEW.change_xid := pg_current_xact_id(); RETURN NEW; END $$;

CREATE FUNCTION write_tombstone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Skipped during account purge: the whole account goes, nothing left to sync.
  IF coalesce(current_setting('app.purging_account', true), '') <> 'on' THEN
    INSERT INTO tombstones (user_id, entity, entity_id) VALUES (OLD.user_id, TG_ARGV[0], OLD.id);
  END IF;
  RETURN OLD;
END $$;

-- One level of category nesting (ARCH p.7).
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

CREATE TRIGGER users_updated      BEFORE UPDATE ON users      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER categories_updated BEFORE UPDATE ON categories FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER categories_xid     BEFORE UPDATE ON categories FOR EACH ROW EXECUTE FUNCTION set_change_xid();
CREATE TRIGGER categories_depth   BEFORE INSERT OR UPDATE OF parent_id ON categories
  FOR EACH ROW EXECUTE FUNCTION enforce_category_depth();
CREATE TRIGGER categories_tomb    AFTER DELETE ON categories FOR EACH ROW EXECUTE FUNCTION write_tombstone('category');

-- Row-level security: ENABLE + FORCE, policy keyed on the transaction-scoped app.user_id.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['auth_identities','refresh_tokens','devices','categories','tombstones'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY owner ON %I USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO docvault_app, docvault_worker', t);
    EXECUTE format('GRANT SELECT, UPDATE ON %I TO docvault_maint', t);
  END LOOP;
END $$;
GRANT USAGE ON SEQUENCE tombstones_id_seq TO docvault_app, docvault_worker;

ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE users FORCE ROW LEVEL SECURITY;
CREATE POLICY owner ON users USING (id = app_user_id()) WITH CHECK (id = app_user_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON users TO docvault_app, docvault_worker;
GRANT SELECT, UPDATE ON users TO docvault_maint;

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY append_own ON audit_events FOR INSERT WITH CHECK (user_id IS NULL OR user_id = app_user_id());
GRANT INSERT ON audit_events TO docvault_app, docvault_worker;
GRANT SELECT, INSERT, UPDATE ON audit_events TO docvault_maint;

-- Lookups that run before the user is known (sign-in, refresh). SECURITY DEFINER owned by
-- docvault_auth (BYPASSRLS): FORCE RLS applies to table owners too (Phase 2 finding).
CREATE FUNCTION auth_find_identity(p_provider text, p_subject text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT user_id FROM auth_identities WHERE provider = p_provider AND subject = p_subject $$;

CREATE FUNCTION auth_find_refresh_token(p_hash bytea)
RETURNS TABLE (id uuid, user_id uuid, family_id uuid, expires_at timestamptz, revoked_at timestamptz, replaced_by uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT id, user_id, family_id, expires_at, revoked_at, replaced_by FROM refresh_tokens WHERE token_hash = p_hash $$;

GRANT SELECT ON auth_identities, refresh_tokens TO docvault_auth;
-- Changing owner requires the new owner to hold CREATE on the schema at that moment (superusers
-- skip this check, which is why it only shows up when migrating as the real owner role).
-- Grant it just for the ALTERs, then take it back: docvault_auth must not create objects.
GRANT CREATE ON SCHEMA public TO docvault_auth;
ALTER FUNCTION auth_find_identity(text, text) OWNER TO docvault_auth;
ALTER FUNCTION auth_find_refresh_token(bytea) OWNER TO docvault_auth;
REVOKE CREATE ON SCHEMA public FROM docvault_auth;
REVOKE ALL ON FUNCTION auth_find_identity(text, text), auth_find_refresh_token(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_identity(text, text), auth_find_refresh_token(bytea) TO docvault_app;
