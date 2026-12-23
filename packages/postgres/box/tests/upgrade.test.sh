#!/usr/bin/env bash
# box-postgres.sh upgrade and rollback, end to end, on a real daemon: a server on Postgres 17 with two products on it
# moves to the major compose.yml names, and back.
#
#   packages/postgres/box/tests/upgrade.test.sh        (needs docker with compose)
#   FROM_IMAGE=...                                     what the server starts on (default: the last 17 suite image)
#
# Everything it makes carries its own name, so it can run beside a real foxden-postgres: container, volumes, networks
# and project are all renamed in a private copy of compose.yml.
#
# What it proves: a client container is stopped for the move and started again after it; every row, sequence, role
# (password hash and connection limit included), grant and pgvector column is there on the new major, and a product's
# login still works over its own network; the old volume is not touched; `up` refuses to cross a major; a second
# upgrade has nothing to do; an upgrade that cannot go on (a session left connected) changes nothing; rollback brings
# back the old major with the rows it had.
set -uo pipefail
HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
FROM_IMAGE=${FROM_IMAGE:-ghcr.io/codefox-technologies/foxden-suite/codefox-postgres@sha256:8b9d9fb3e18fe54b0de5aea60113f56693c84533d9ad51a3caf4d97c7b283c35}
N="bpgup$$"
W=$(mktemp -d)
export BOX_DIR="$W/box" BOX_CONTAINER="$N"
PASS=0 FAIL=0
ok()  { PASS=$((PASS + 1)); echo "PASS: $1"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }
eq()  { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got [$2], want [$3])"; fi; }
cleanup() {
  docker rm -fv "$N-client" "$N-lurker" "$N" "$N-next" >/dev/null 2>&1
  docker volume ls -q | grep "^$N" | xargs -r docker volume rm >/dev/null 2>&1
  docker network rm "foxden-postgres-$N-a" "foxden-postgres-$N-b" "${N}_default" >/dev/null 2>&1
  rm -rf "$W"
}
trap cleanup EXIT

mkdir -p "$W/src" "$BOX_DIR"
cp "$HERE/../box-postgres.sh" "$HERE/../pg_hba.conf" "$W/src/"
sed -e "s/^name: foxden-postgres$/name: $N/" -e "s/container_name: foxden-postgres/container_name: $N/" \
  -e "s/:-foxden-postgres-pg}/:-$N-pg}/" -e 's/:-1GB}/:-64MB}/' "$HERE/../compose.yml" > "$W/src/compose.yml"
SCRIPT="$W/src/box-postgres.sh"
# The server as a box on 17 has it: the same compose file on the older image, two products' networks.
printf '%s-a\n%s-b\n' "$N" "$N" > "$BOX_DIR/tenants"
docker network create --internal "foxden-postgres-$N-a" >/dev/null; docker network create --internal "foxden-postgres-$N-b" >/dev/null
docker pull -q "$FROM_IMAGE" >/dev/null
printf 'BOX_POSTGRES_SUPERUSER_PASSWORD=super-password-0123456789\nCOMPOSE_FILE=compose.yml:tenants.compose.yml\nBOX_POSTGRES_IMAGE=%s\n' "$FROM_IMAGE" > "$BOX_DIR/.env"
bash "$SCRIPT" up >/dev/null 2>"$W/log" || { cat "$W/log"; echo "FAIL: the 17 server did not start"; exit 1; }
# Such a box names the older image in its compose file, not in .env.
sed -i.bak '/^BOX_POSTGRES_IMAGE=/d' "$BOX_DIR/.env"; sed -i.bak "s#^    image: .*#    image: \${BOX_POSTGRES_IMAGE:-$FROM_IMAGE}#" "$BOX_DIR/compose.yml"
sql() { docker exec -i "$N" psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -d "$1"; }
one() { printf '%s\n' "$2" | sql "$1"; }

sql postgres <<'SQL'
CREATE ROLE alpha LOGIN CREATEROLE PASSWORD 'alpha-password-0123456789';
CREATE ROLE beta LOGIN CREATEROLE PASSWORD 'beta-password-0123456789';
SET ROLE alpha; CREATE ROLE alpha_app LOGIN NOINHERIT PASSWORD 'alpha-app-password-0123456789' CONNECTION LIMIT 7; RESET ROLE;
CREATE DATABASE alpha OWNER alpha; CREATE DATABASE beta OWNER beta TEMPLATE template0 LOCALE_PROVIDER builtin BUILTIN_LOCALE 'C.UTF-8' LOCALE 'C';
REVOKE CONNECT, TEMPORARY ON DATABASE alpha, beta, postgres, template1 FROM PUBLIC;
GRANT CONNECT ON DATABASE alpha TO alpha_app;
ALTER DATABASE alpha SET work_mem = '8MB';
SQL
one alpha 'CREATE EXTENSION vector; CREATE EXTENSION pg_trgm;' >/dev/null
sql alpha <<'SQL'
SET ROLE alpha;
CREATE TABLE notes (id bigserial PRIMARY KEY, body text NOT NULL, at timestamptz DEFAULT now(), v vector(3));
INSERT INTO notes (body, v) SELECT 'Zoë ' || md5(g::text), format('[%s,1,2]', g)::vector FROM generate_series(1, 3000) g;
CREATE INDEX notes_hnsw ON notes USING hnsw (v vector_l2_ops);
CREATE INDEX notes_trgm ON notes USING gin (body gin_trgm_ops);
CREATE SEQUENCE tickets; SELECT setval('tickets', 42, false);
GRANT SELECT, INSERT ON notes TO alpha_app; GRANT USAGE ON SEQUENCE notes_id_seq TO alpha_app;
SQL
one beta "SET ROLE beta; CREATE TABLE t (id int PRIMARY KEY, j jsonb); INSERT INTO t SELECT g, jsonb_build_object('g', g) FROM generate_series(1, 500) g;"
docker run -d --init --name "$N-client" --network "foxden-postgres-$N-a" --entrypoint sleep "$FROM_IMAGE" infinity >/dev/null
as_app() { docker exec -e PGPASSWORD=alpha-app-password-0123456789 "$N-client" psql -X -q -At -h foxden-postgres -U alpha_app -d alpha -c "$1"; }
major() { one postgres "SELECT current_setting('server_version_num')::int / 10000"; }
OLD_VOLUME=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$N")
eq "the server starts on 17" "$(major)" 17
eq "the product's login works before" "$(as_app 'SELECT count(*) FROM notes')" 3000

bash "$SCRIPT" up >/dev/null 2>"$W/log"; eq "up refuses to cross a major" "$?" 2

# A session no container on a product's network holds: the move must stop there and leave everything running.
docker exec -d "$N" psql -X -U postgres -d alpha -c 'SELECT pg_sleep(600)'; sleep 1
bash "$SCRIPT" upgrade >/dev/null 2>"$W/log"; eq "an upgrade with a session left fails" "$?" 1
grep -q 'still connected' "$W/log" && ok "  and names it" || { bad "  and names it"; cat "$W/log"; }
eq "  the server is as it was" "$(major)" 17
eq "  the client runs again" "$(docker inspect --format '{{.State.Running}}' "$N-client")" true
one postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query LIKE '%pg_sleep(600)%' AND pid <> pg_backend_pid()" >/dev/null; sleep 1

started=$(docker inspect --format '{{.State.StartedAt}}' "$N-client")
bash "$SCRIPT" upgrade >/dev/null 2>"$W/log"; rc=$?; eq "upgrade" "$rc" 0; [ "$rc" = 0 ] || cat "$W/log"
want=$(docker run --rm --entrypoint sh "$(sed -n 's/^    image: \${BOX_POSTGRES_IMAGE:-\(.*\)}$/\1/p' "$W/src/compose.yml")" -c 'echo $PG_MAJOR')
eq "the server runs the new major" "$(major)" "$want"
[ "$started" != "$(docker inspect --format '{{.State.StartedAt}}' "$N-client")" ] && ok "the client was stopped and started" || bad "the client was stopped and started"
eq "every row" "$(as_app 'SELECT count(*) FROM notes')/$(one beta 'SELECT count(*) FROM t')" 3000/500
eq "the sequence" "$(one alpha "SELECT last_value || '/' || is_called FROM tickets")" 42/false
eq "the runtime login's limit and grants" "$(one alpha "SELECT rolconnlimit || '/' || has_table_privilege('alpha_app', 'notes', 'DELETE') FROM pg_roles WHERE rolname = 'alpha_app'")" 7/false
eq "a nearest-neighbour search" "$(as_app "SELECT id FROM notes ORDER BY v <-> '[7,1,2]' LIMIT 1")" 7
eq "the database's setting" "$(one alpha 'SHOW work_mem')" 8MB
eq "the locale" "$(one beta "SELECT datlocprovider::text || '/' || datlocale FROM pg_database WHERE datname = 'beta'")" b/C.UTF-8
eq "PUBLIC may not connect" "$(one postgres "SELECT bool_or(has_database_privilege('beta', d, 'CONNECT')) FROM unnest(ARRAY['alpha', 'postgres', 'template1']) d")" f
eq "statistics are there" "$(one alpha "SELECT count(*) > 0 FROM pg_stats WHERE tablename = 'notes'")" t
eq "the old volume still holds 17" "$(docker run --rm --network none -v "$OLD_VOLUME:/d:ro" --entrypoint cat "$FROM_IMAGE" /d/PG_VERSION)" 17
eq "nothing is left of the working container" "$(docker ps -aq --filter "name=^$N-next\$")" ""
bash "$SCRIPT" upgrade 2>&1 | grep -q 'nothing to do' && ok "a second upgrade has nothing to do" || bad "a second upgrade has nothing to do"
bash "$SCRIPT" up >/dev/null 2>"$W/log"; eq "up works on the new major" "$?" 0

as_app "INSERT INTO notes (body) VALUES ('written after')"
bash "$SCRIPT" rollback >/dev/null 2>"$W/log"; rc=$?; eq "rollback" "$rc" 0; [ "$rc" = 0 ] || cat "$W/log"
eq "the server is on 17 again" "$(major)" 17
eq "with the rows it had" "$(as_app 'SELECT count(*) FROM notes')" 3000
bash "$SCRIPT" rollback >/dev/null 2>&1; eq "a second rollback is refused" "$?" 2

echo; echo "box-postgres upgrade: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
