#!/usr/bin/env bash
# What the suite's Postgres image promises, checked against a real daemon:
#
#   packages/postgres/test.sh [image]     (default: builds packages/postgres as codefox-postgres:test)
#
#  1. It is the pinned server: the same version() and the same libc (musl) as postgres@sha256:<pin>.
#  2. A data directory the plain image made starts on it, and text sorts exactly as it did there (a collation
#     change would leave every text index out of order without an error).
#  3. pgvector is there: CREATE EXTENSION vector, an HNSW index, and a cosine-ordered query that uses it.
#
# Every container and volume it makes is named for this run and removed by name at the end.
set -euo pipefail
cd "$(dirname "$0")"
BASE="postgres@sha256:$(sed -nE 's/^FROM postgres@sha256:([0-9a-f]{64}) AS build$/\1/p' Dockerfile)"
IMAGE="${1:-}"
if [ -z "$IMAGE" ]; then
  IMAGE=codefox-postgres:test
  docker build -q -t "$IMAGE" . >/dev/null
fi
RUN="pgimage-test-$$"
VOL="$RUN-data"
cleanup() { docker rm -f -v "$RUN-base" "$RUN-new" >/dev/null 2>&1 || true; docker volume rm "$VOL" >/dev/null 2>&1 || true; }
trap cleanup EXIT

start() { # name image
  # PGDATA is named: since 18 the image's own default is /var/lib/postgresql/<major>/docker, and every suite stack
  # keeps its volume at /var/lib/postgresql/data.
  docker run -d --name "$1" -e POSTGRES_PASSWORD=test -e PGDATA=/var/lib/postgresql/data -v "$VOL:/var/lib/postgresql/data" "$2" >/dev/null
  until docker exec "$1" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do sleep 0.3; done
}
psql() { docker exec -i "$1" psql -U postgres -tAq -v ON_ERROR_STOP=1; }

# 1 and 2: the plain image makes the data directory and an indexed text column.
start "$RUN-base" "$BASE"
want_version=$(echo "SELECT version()" | psql "$RUN-base")
want_libc=$(docker exec "$RUN-base" sh -c 'ls /lib/ld-musl-*')
psql "$RUN-base" <<'SQL'
CREATE TABLE words (w text PRIMARY KEY);
INSERT INTO words VALUES ('apple'), ('Apple'), ('Zebra'), ('zebra'), ('éclair'), ('eclair'), ('_under'), ('10'), ('9'), ('Ölm'), ('olm');
SQL
want_order=$(echo "SELECT string_agg(w, ',' ORDER BY w) FROM words" | psql "$RUN-base")
docker stop "$RUN-base" >/dev/null && docker rm -v "$RUN-base" >/dev/null

start "$RUN-new" "$IMAGE"
got_version=$(echo "SELECT version()" | psql "$RUN-new")
got_libc=$(docker exec "$RUN-new" sh -c 'ls /lib/ld-musl-*')
got_order=$(echo "SELECT string_agg(w, ',' ORDER BY w) FROM words" | psql "$RUN-new")
# The primary key's own order, read through the index, must agree with a sort done now.
got_index=$(echo "SET enable_seqscan = off; SELECT string_agg(w, ',') FROM (SELECT w FROM words ORDER BY w) s" | psql "$RUN-new")
[ "$got_version" = "$want_version" ] || { echo "FAIL version: $got_version, not $want_version" >&2; exit 1; }
[ "$got_libc" = "$want_libc" ] || { echo "FAIL libc: $got_libc, not $want_libc" >&2; exit 1; }
[ "$got_order" = "$want_order" ] || { echo "FAIL text order: $got_order, not $want_order" >&2; exit 1; }
[ "$got_index" = "$want_order" ] || { echo "FAIL index order: $got_index, not $want_order" >&2; exit 1; }
echo "ok   the pinned server ($got_version), musl ($got_libc), and the plain image's data directory sorts as it did"

# 3: pgvector.
plan=$(psql "$RUN-new" <<'SQL'
CREATE EXTENSION vector;
CREATE TABLE items (id int PRIMARY KEY, embedding vector(3));
INSERT INTO items SELECT i, ARRAY[i, i % 7, 1]::real[]::vector FROM generate_series(1, 2000) i;
CREATE INDEX ON items USING hnsw (embedding vector_cosine_ops);
ANALYZE items;
SET enable_seqscan = off;
EXPLAIN SELECT id FROM items ORDER BY embedding <=> '[1,1,1]' LIMIT 5;
SQL
)
echo "$plan" | grep -q 'items_embedding_idx' || { echo "FAIL the HNSW index was not used: $plan" >&2; exit 1; }
nearest=$(echo "SELECT id FROM items ORDER BY embedding <=> '[1,1,1]' LIMIT 1" | psql "$RUN-new")
[ "$nearest" = "1" ] || { echo "FAIL nearest to [1,1,1] is $nearest, not 1" >&2; exit 1; }
echo "ok   pgvector $(echo "SELECT extversion FROM pg_extension WHERE extname = 'vector'" | psql "$RUN-new"): an HNSW index answers a cosine query"
