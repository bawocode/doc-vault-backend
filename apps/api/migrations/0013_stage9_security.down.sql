DROP FUNCTION IF EXISTS auth_find_passkey(bytea);
DROP POLICY IF EXISTS owner ON passkey_credentials;
REVOKE ALL ON passkey_credentials FROM docvault_app, docvault_worker, docvault_auth;
