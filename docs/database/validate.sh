#!/usr/bin/env bash
# Applies the draft schema to a throwaway pgvector/pg16 container and runs the assertions.
# Usage: docs/database/validate.sh   (requires Docker)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
name="docvault-schema-validate-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT

docker run -d --name "$name" -e POSTGRES_PASSWORD=validate -v "$here:/sql:ro" pgvector/pgvector:pg16 >/dev/null
until docker exec "$name" pg_isready -U postgres -q; do sleep 1; done
sleep 1
docker exec "$name" psql -U postgres -v ON_ERROR_STOP=1 -q -f /sql/schema.v1.draft.sql
docker exec "$name" psql -U postgres -v ON_ERROR_STOP=1 -q -f /sql/validate.sql
