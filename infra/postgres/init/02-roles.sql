-- Local development only: well-known passwords, never reuse elsewhere.
-- Group roles carry privileges and RLS policies (see docs/database/schema.v1.draft.sql).
-- Login roles inherit them. BYPASSRLS is a role *attribute* and is not inherited through
-- membership, so the maintenance login role carries it directly.
CREATE ROLE docvault_app    NOLOGIN;
CREATE ROLE docvault_worker NOLOGIN;
CREATE ROLE docvault_maint  NOLOGIN BYPASSRLS;
CREATE ROLE docvault_auth   NOLOGIN BYPASSRLS;

CREATE ROLE docvault_owner        LOGIN PASSWORD 'docvault_owner';
CREATE ROLE docvault_api          LOGIN PASSWORD 'docvault_api'    IN ROLE docvault_app;
CREATE ROLE docvault_worker_login LOGIN PASSWORD 'docvault_worker' IN ROLE docvault_worker;
CREATE ROLE docvault_maint_login  LOGIN PASSWORD 'docvault_maint'  BYPASSRLS IN ROLE docvault_maint;

ALTER DATABASE docvault OWNER TO docvault_owner;
\connect docvault
ALTER SCHEMA public OWNER TO docvault_owner;
GRANT USAGE ON SCHEMA public TO docvault_app, docvault_worker, docvault_maint;
-- Migrations (Stage 1+) reassign function ownership to docvault_auth.
GRANT docvault_auth TO docvault_owner;
