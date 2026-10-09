#!/usr/bin/env bash
# First run on the test server: writes /opt/docvault/.env and s3.json with generated secrets
# (readable by the deploy user only). Hostnames default to the server's public IP on sslip.io, which
# resolves any "<name>.<ip-with-dashes>.sslip.io" to that IP, so HTTPS works without buying a domain.
set -euo pipefail
STATE=/opt/docvault
umask 077
mkdir -p "$STATE"
rand() { openssl rand -hex "${1:-24}"; }

IP=$(curl -fsS https://api.ipify.org)
BASE=${TEST_DOMAIN:-${IP//./-}.sslip.io}
MAIL_PASSWORD=$(rand 12)
S3_SECRET=$(rand)
JWT=$(docker run --rm docvault-api:test node dist/auth/keys.cli.js)

{
  echo "API_HOST=api.$BASE"
  echo "S3_HOST=s3.$BASE"
  echo "MAIL_HOST=mail.$BASE"
  echo "ACME_EMAIL=${ACME_EMAIL:-admin@example.invalid}"
  echo "DB_SUPERUSER_PASSWORD=$(rand)"
  echo "DB_OWNER_PASSWORD=$(rand)"
  echo "DB_API_PASSWORD=$(rand)"
  echo "DB_WORKER_PASSWORD=$(rand)"
  echo "DB_MAINT_PASSWORD=$(rand)"
  echo "S3_SECRET=$S3_SECRET"
  echo "OTP_PEPPER=$(rand 32)"
  echo "$JWT"
  echo "MAIL_USER=tester"
  echo "MAIL_PASSWORD_HASH='$(docker run --rm caddy:2.10 caddy hash-password --plaintext "$MAIL_PASSWORD")'"
} > "$STATE/.env"

cat > "$STATE/s3.json" <<JSON
{"identities":[{"name":"docvault","credentials":[{"accessKey":"docvault","secretKey":"$S3_SECRET"}],"actions":["Admin","Read","List","Tagging","Write"]}]}
JSON
chmod 644 "$STATE/s3.json" # read by the storage container

# Never printed (this can run inside CI logs): read it on the server, then keep it in your password manager.
# Re-create everything with: rm /opt/docvault/.env (resets ALL secrets and needs an empty database volume).
echo "Test inbox: https://mail.$BASE  user: tester  password: $MAIL_PASSWORD" > "$STATE/mail-login.txt"
echo "secrets written; inbox login is in $STATE/mail-login.txt on the server"
