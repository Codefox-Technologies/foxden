#!/usr/bin/env bash
# Disposable scratch Postgres 19 for integration tests (never a shared DB).
#   scripts/test-db.sh        start it, migrate, print the URLs
#   scripts/test-db.sh down   remove the container AND its volume
# The migration bootstraps the database roles (lib/db/roles.sql; PRD §6.10)
# with password `test`, and prints one URL per role: the superuser (resets
# only), wl_owner (migrations), wl_app (the app, the worker and the
# integration suite) and wl_portal (the portal's pool). Roles are
# cluster-wide, so every database in this container shares them.
# Unlike Pampas's: bound to 127.0.0.1 only, data on tmpfs (no volume left
# behind), and `down` removes anonymous volumes (-v) too.
set -euo pipefail
cd "$(dirname "$0")/.."
NAME="${SECHURA_TEST_PG_NAME:-sechura-test-pg}"
PORT="${SECHURA_TEST_PG_PORT:-54340}"
label=ai.codefox.sechura.test-db
if [[ "${1:-}" == "down" ]]; then
  id=$(docker inspect --type container --format '{{.Id}}' "$NAME")
  [[ "$(docker inspect --format '{{index .Config.Labels "ai.codefox.sechura.test-db"}}' "$id")" == "$PWD" ]] || {
    echo "Refusing to remove a container not owned by this test checkout" >&2
    exit 1
  }
  docker rm -fv "$id"
  echo "removed $NAME"
  exit 0
fi
# WAL is capped well under the tmpfs: at the default max_wal_size (1 GB) a busy suite's WAL alone
# filled the 1 GB data mount, and Postgres PANICked mid-run (Join-P6 prep: 237 tests failed after it).
# JIT off, as the compose files set it (O-149), so a bench on this database matches the deploy.
docker run -d --name "$NAME" --label "$label=$PWD" -e POSTGRES_PASSWORD=test -e POSTGRES_DB=sechura_test \
  -p "127.0.0.1:${PORT}:5432" --tmpfs /var/lib/postgresql/data:rw,size=1g -e PGDATA=/var/lib/postgresql/data \
  postgres:19-alpine -c max_wal_size=256MB -c min_wal_size=64MB -c jit=off >/dev/null
until docker exec "$NAME" pg_isready -U postgres -d sechura_test >/dev/null 2>&1; do sleep 0.3; done
sleep 0.5
at() { echo "postgres://$1:test@127.0.0.1:${PORT}/sechura_test"; }
DATABASE_URL="$(at postgres)" WL_OWNER_PASSWORD=test WL_APP_PASSWORD=test WL_PORTAL_PASSWORD=test node scripts/db-migrate.mjs
echo "TEST_DATABASE_URL=$(at postgres)"
echo "MIGRATE_DATABASE_URL=$(at wl_owner)"
echo "DATABASE_URL=$(at wl_app)"
echo "PORTAL_DATABASE_URL=$(at wl_portal)"
