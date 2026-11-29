#!/usr/bin/env bash
# Disposable scratch Postgres for integration tests (never a shared DB).
set -euo pipefail
docker rm -f corsac-test-pg 2>/dev/null || true
docker run -d --name corsac-test-pg -e POSTGRES_PASSWORD=test -p 54329:5432 postgres:16-alpine >/dev/null
# Over TCP: the image's initdb server listens on the unix socket only, so a
# socket check passes before the restart and migrations hit ECONNRESET.
until docker exec corsac-test-pg pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do sleep 0.3; done
export DATABASE_URL="postgres://postgres:test@localhost:54329/postgres"
node scripts/db-migrate.mjs
echo "$DATABASE_URL"
