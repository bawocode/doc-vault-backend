-- Hand-written (ADR-0007): RLS and grants for Stage 8 (share links, exports, deletion receipts).
ALTER TABLE share_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE share_links FORCE ROW LEVEL SECURITY;
CREATE POLICY owner ON share_links USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE ON share_links TO docvault_app;
GRANT SELECT, DELETE ON share_links TO docvault_maint;

ALTER TABLE exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE exports FORCE ROW LEVEL SECURITY;
CREATE POLICY owner ON exports USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE ON exports TO docvault_app;
GRANT SELECT, UPDATE ON exports TO docvault_worker;
-- The export includes Ask conversations (answers) alongside the documents.
GRANT SELECT ON conversations TO docvault_worker;
GRANT SELECT, UPDATE, DELETE ON exports TO docvault_maint;

-- Receipts hold no personal data and belong to no user: only the purge job writes them.
ALTER TABLE deletion_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE deletion_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY purge_writes ON deletion_receipts USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON deletion_receipts TO docvault_worker;
GRANT SELECT ON deletion_receipts TO docvault_maint;

-- The account purge anonymises the user's audit trail (PRIV-4: no rows left for the user). An UPDATE
-- policy can't do it: the anonymised row (user_id NULL) must still pass the worker's SELECT policy,
-- so it would need to read every anonymised event. Instead, one SECURITY DEFINER function owned by
-- docvault_auth that can only null out the current user's events (defined below, after its owner
-- gets the rights it needs).

-- The public link resolver runs before any user is known (like refresh). SECURITY DEFINER owned by
-- docvault_auth (BYPASSRLS), returning only what resolving needs; the rest happens under the owner's RLS.
CREATE FUNCTION share_resolve(p_hash bytea)
RETURNS TABLE (id uuid, user_id uuid, document_id uuid, expires_at timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT id, user_id, document_id, expires_at, revoked_at FROM share_links WHERE token_hash = p_hash $$;
GRANT SELECT ON share_links TO docvault_auth;
GRANT CREATE ON SCHEMA public TO docvault_auth;
ALTER FUNCTION share_resolve(bytea) OWNER TO docvault_auth;
REVOKE CREATE ON SCHEMA public FROM docvault_auth;
REVOKE ALL ON FUNCTION share_resolve(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION share_resolve(bytea) TO docvault_app;

CREATE FUNCTION audit_anonymise()
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ WITH a AS (UPDATE audit_events SET user_id = NULL WHERE user_id = app_user_id() AND app_user_id() IS NOT NULL RETURNING 1)
   SELECT count(*)::int FROM a $$;
GRANT SELECT, UPDATE (user_id) ON audit_events TO docvault_auth;
GRANT CREATE ON SCHEMA public TO docvault_auth;
ALTER FUNCTION audit_anonymise() OWNER TO docvault_auth;
REVOKE CREATE ON SCHEMA public FROM docvault_auth;
REVOKE ALL ON FUNCTION audit_anonymise() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit_anonymise() TO docvault_worker;
