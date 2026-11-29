#!/usr/bin/env bash
# Disposable scratch Postgres for integration tests (never a shared DB).
set -euo pipefail
docker rm -f pampas-test-pg 2>/dev/null || true
docker run -d --name pampas-test-pg -e POSTGRES_PASSWORD=test -p 54339:5432 postgres:16-alpine >/dev/null
# Over TCP: the image's initdb server listens on the unix socket only, so a
# socket check passes before the restart and migrations hit ECONNRESET (the
# race Corsac fixed in its copy; this scaffold predated it).
until docker exec pampas-test-pg pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do sleep 0.3; done
# A database of its own, not the maintenance database: the suite copies it once per worker
# (lib/test/worker-db.ts), from `postgres`, and a database cannot be copied while anyone is connected to it.
docker exec pampas-test-pg createdb -h 127.0.0.1 -U postgres pampas_test
export DATABASE_URL="postgres://postgres:test@localhost:54339/pampas_test"
node scripts/db-migrate.mjs
echo "$DATABASE_URL"
