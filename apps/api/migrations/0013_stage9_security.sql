-- Stage 9: passkeys. Owner RLS like every user table; the login lookup runs before the user is known,
-- so it goes through a SECURITY DEFINER function owned by docvault_auth (same pattern as 0001).
ALTER TABLE passkey_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE passkey_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY owner ON passkey_credentials USING (user_id = app_user_id()) WITH CHECK (user_id = app_user_id());
GRANT SELECT, INSERT, UPDATE, DELETE ON passkey_credentials TO docvault_app;
GRANT SELECT ON passkey_credentials TO docvault_worker;

CREATE FUNCTION auth_find_passkey(p_credential_id bytea)
RETURNS TABLE (id uuid, user_id uuid, public_key bytea, sign_count bigint, transports text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT id, user_id, public_key, sign_count, transports FROM passkey_credentials WHERE credential_id = p_credential_id $$;
GRANT SELECT ON passkey_credentials TO docvault_auth;
GRANT CREATE ON SCHEMA public TO docvault_auth;
ALTER FUNCTION auth_find_passkey(bytea) OWNER TO docvault_auth;
REVOKE CREATE ON SCHEMA public FROM docvault_auth;
REVOKE ALL ON FUNCTION auth_find_passkey(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_find_passkey(bytea) TO docvault_app;

-- Notifications (OQ-15) need no new grants: the worker already reads and updates documents and devices.
