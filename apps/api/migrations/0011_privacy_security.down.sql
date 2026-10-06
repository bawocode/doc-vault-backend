DROP FUNCTION IF EXISTS share_resolve(bytea);
DROP FUNCTION IF EXISTS audit_anonymise();
REVOKE SELECT, UPDATE (user_id) ON audit_events FROM docvault_auth;
DROP POLICY IF EXISTS owner ON share_links;
DROP POLICY IF EXISTS owner ON exports;
DROP POLICY IF EXISTS purge_writes ON deletion_receipts;
REVOKE ALL ON share_links, exports, deletion_receipts FROM docvault_app, docvault_worker, docvault_maint, docvault_auth;
