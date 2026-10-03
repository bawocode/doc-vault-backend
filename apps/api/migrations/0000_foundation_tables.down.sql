-- Local/CI only (forward-only in production).
DROP TABLE IF EXISTS tombstones, categories, audit_events, devices, refresh_tokens, auth_identities, users CASCADE;
