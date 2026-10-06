DROP TABLE IF EXISTS passkey_credentials;
ALTER TABLE documents DROP COLUMN IF EXISTS ready_notified_at;
DELETE FROM auth_identities WHERE provider = 'passkey';
ALTER TABLE auth_identities DROP CONSTRAINT IF EXISTS auth_identities_provider;
ALTER TABLE auth_identities ADD CONSTRAINT auth_identities_provider CHECK (provider IN ('email','apple','google'));
