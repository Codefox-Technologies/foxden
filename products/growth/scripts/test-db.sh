#!/usr/bin/env bash
# Disposable Postgres 19 for integration tests (never a shared database).
#   scripts/test-db.sh        start (or restart) it, migrate, print DATABASE_URL
#   scripts/test-db.sh down   remove it
# Bound to 127.0.0.1 only, its data on tmpfs (nothing is left on disk when it goes), and named and ported from the
# environment so parallel worktrees can each run their own:
#   GROWTH_TEST_PG_NAME  (default growth-test-pg)
#   GROWTH_TEST_PG_PORT  (default 54470)
set -euo pipefail
cd "$(dirname "$0")/.."
NAME="${GROWTH_TEST_PG_NAME:-growth-test-pg}"
PORT="${GROWTH_TEST_PG_PORT:-54470}"

remove() {
  if docker container inspect "$NAME" >/dev/null 2>&1; then docker rm -f -v "$NAME"; fi
}

if [[ "${1:-}" == "down" ]]; then
  remove
  exit 0
fi

remove
# The suite keeps a copy of the database per worker here too (lib/test/worker-db.ts), and WAL is capped well under
# the tmpfs, which costs memory only as it fills. 1 GB (14 Dec 2026): at 512 MB the whole suite filled it while the
# coverage files' demo databases stood beside the scoring scale file ("No space left on device").
docker run -d --name "$NAME" -e POSTGRES_PASSWORD=test -e POSTGRES_DB=growth_test \
  -p "127.0.0.1:${PORT}:5432" --tmpfs /var/lib/postgresql/data:rw,size=1g -e PGDATA=/var/lib/postgresql/data \
  postgres:19-alpine -c max_wal_size=128MB -c min_wal_size=32MB >/dev/null
# Over TCP: initdb's temporary server listens on the unix socket only, so a socket check passes before the real
# server is up.
until docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres -d growth_test >/dev/null 2>&1; do sleep 0.3; done
export DATABASE_URL="postgres://postgres:test@127.0.0.1:${PORT}/growth_test"
node scripts/db-migrate.mjs
echo "DATABASE_URL=${DATABASE_URL}"
