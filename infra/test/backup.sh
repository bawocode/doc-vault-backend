#!/usr/bin/env bash
# Nightly database dump on the test server (cron, installed by cloud-init), 7 days kept.
set -euo pipefail
DIR=/opt/docvault/backups
mkdir -p "$DIR"
docker exec docvault-test-postgres-1 pg_dump -U postgres -Fc docvault > "$DIR/docvault-$(date +%F).dump"
find "$DIR" -name 'docvault-*.dump' -mtime +7 -delete
