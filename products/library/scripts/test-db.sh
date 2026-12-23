#!/usr/bin/env bash
# Disposable Postgres 19 for integration tests (never a shared database).
#   scripts/test-db.sh        start (or restart) it, migrate, print DATABASE_URL
#   scripts/test-db.sh down   remove it
# Bound to 127.0.0.1 only, its data on tmpfs (nothing is left on disk when it goes), and named and
# ported from the environment so parallel worktrees can each run their own:
#   LIBRARY_TEST_PG_NAME  (default library-test-pg)
#   LIBRARY_TEST_PG_PORT  (default 54460)
#   LIBRARY_TEST_PG_IMAGE (default postgres:19-alpine; the suite image, packages/postgres, adds pgvector, which
#                          hybrid search's tests need: `docker build -t codefox-postgres:local ../../packages/postgres`)
set -euo pipefail
cd "$(dirname "$0")/.."
NAME="${LIBRARY_TEST_PG_NAME:-library-test-pg}"
PORT="${LIBRARY_TEST_PG_PORT:-54460}"
IMAGE="${LIBRARY_TEST_PG_IMAGE:-postgres:19-alpine}"

remove() {
  if docker container inspect "$NAME" >/dev/null 2>&1; then docker rm -f -v "$NAME"; fi
}

if [[ "${1:-}" == "down" ]]; then
  remove
  exit 0
fi

remove
# WAL is capped well under the tmpfs, which a busy suite's WAL would otherwise fill. The integration suite keeps a copy
# of the database per worker here too (lib/test/worker-db.ts): about 350 MB at the end of a run of four, so 1 GB, which
# costs memory only as it fills.
docker run -d --name "$NAME" -e POSTGRES_PASSWORD=test -e POSTGRES_DB=library_test \
  -p "127.0.0.1:${PORT}:5432" --tmpfs /var/lib/postgresql/data:rw,size=1g -e PGDATA=/var/lib/postgresql/data \
  "$IMAGE" -c max_wal_size=128MB -c min_wal_size=32MB >/dev/null
# Over TCP: initdb's temporary server listens on the unix socket only, so a socket check passes
# before the real server is up.
until docker exec "$NAME" pg_isready -h 127.0.0.1 -U postgres -d library_test >/dev/null 2>&1; do sleep 0.3; done
export DATABASE_URL="postgres://postgres:test@127.0.0.1:${PORT}/library_test"
node scripts/db-migrate.mjs
echo "DATABASE_URL=${DATABASE_URL}"
