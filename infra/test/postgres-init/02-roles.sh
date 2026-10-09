#!/bin/bash
# Test server: the same roles as local development (infra/postgres/init/02-roles.sql), with the
# generated passwords from /opt/docvault/.env instead of well-known ones. Runs once, on an empty volume.
set -euo pipefail
psql -v ON_ERROR_STOP=1 --username postgres --dbname docvault \
  -v owner="$DB_OWNER_PASSWORD" -v api="$DB_API_PASSWORD" -v worker="$DB_WORKER_PASSWORD" -v maint="$DB_MAINT_PASSWORD" <<'SQL'
CREATE ROLE docvault_app    NOLOGIN;
CREATE ROLE docvault_worker NOLOGIN;
CREATE ROLE docvault_maint  NOLOGIN BYPASSRLS;
CREATE ROLE docvault_auth   NOLOGIN BYPASSRLS;
CREATE ROLE docvault_owner        LOGIN PASSWORD :'owner';
CREATE ROLE docvault_api          LOGIN PASSWORD :'api'    IN ROLE docvault_app;
CREATE ROLE docvault_worker_login LOGIN PASSWORD :'worker' IN ROLE docvault_worker;
CREATE ROLE docvault_maint_login  LOGIN PASSWORD :'maint'  BYPASSRLS IN ROLE docvault_maint;
ALTER DATABASE docvault OWNER TO docvault_owner;
ALTER SCHEMA public OWNER TO docvault_owner;
GRANT USAGE ON SCHEMA public TO docvault_app, docvault_worker, docvault_maint;
GRANT docvault_auth TO docvault_owner;
SQL
