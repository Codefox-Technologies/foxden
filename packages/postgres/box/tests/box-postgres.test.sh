#!/usr/bin/env bash
# box-postgres.sh against two real, throwaway Postgres servers, with no Docker: one plays a product's own `db` (its
# POSTGRES_USER the superuser, as every product's own server is), the other the box server (superuser `postgres`).
# The script's three seams point at them; the network and compose steps are switched off, since those are Docker's.
#
#   packages/postgres/box/tests/box-postgres.test.sh      (needs initdb, pg_ctl, psql, pg_dump, pg_restore on PATH,
#                                                          or PG_BIN naming their directory; skips without them)
#
# What it proves: adopt moves every row, keeps the source's locale, makes an owner that is no superuser and may not
# create databases, shuts the database to PUBLIC and to other tenants, keeps an untrusted extension (when the server
# has pgvector) and flips .env; a second adopt is refused; release brings rows written on the box server back to the
# product's own server and unflips .env; forget drops the database, the owner and the roles it made. Both moves pause
# the product in the box updater (its apply lock) while they run and lift the pause on every exit, and an update
# already running refuses the move before anything stops.
set -uo pipefail
HERE=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
SCRIPT="$HERE/../box-postgres.sh"
PG_BIN=${PG_BIN:-$(dirname "$(command -v initdb 2>/dev/null || echo /nonexistent/initdb)")}
for b in initdb pg_ctl psql pg_dump pg_restore; do
  [ -x "$PG_BIN/$b" ] || { echo "SKIP: no $b (set PG_BIN to a Postgres 16+ bin directory)"; exit 0; }
done
export PATH="$PG_BIN:$PATH" LANG=C LC_ALL=C

PASS=0 FAIL=0
ok()  { PASS=$((PASS + 1)); echo "PASS: $1"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }
eq()  { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got [$2], want [$3])"; fi; }

# Short paths: a Unix socket path may not pass 103 bytes.
W=$(mktemp -d /tmp/bpg.XXXXXX)
OWN_PORT=$((40000 + RANDOM % 10000)); BOX_PORT=$((OWN_PORT + 1))
cleanup() {
  pg_ctl -D "$W/own" -m immediate stop >/dev/null 2>&1
  pg_ctl -D "$W/box" -m immediate stop >/dev/null 2>&1
  rm -rf "$W"
}
trap cleanup EXIT
start() { # dir port superuser
  initdb -D "$W/$1" -U "$3" -A trust >/dev/null || { echo "initdb failed"; exit 1; }
  pg_ctl -D "$W/$1" -o "-p $2 -k $W -c listen_addresses=''" -l "$W/$1.log" -w start >/dev/null || { cat "$W/$1.log"; exit 1; }
}
start own "$OWN_PORT" pampas
start box "$BOX_PORT" postgres
own() { psql -X -q -At -v ON_ERROR_STOP=1 -h "$W" -p "$OWN_PORT" "$@"; }
box() { psql -X -q -At -v ON_ERROR_STOP=1 -h "$W" -p "$BOX_PORT" "$@"; }

# The product's own server, as a deploy leaves it: its database, a runtime login, rows, and pgvector where available.
VECTOR=0
own -U pampas -d postgres -c "CREATE DATABASE pampas"
if own -U pampas -d pampas -c "CREATE EXTENSION vector" 2>/dev/null; then VECTOR=1; fi
own -U pampas -d pampas <<'SQL'
CREATE ROLE pampas_app LOGIN NOINHERIT;
CREATE TABLE forms (id serial PRIMARY KEY, title text NOT NULL);
CREATE TABLE answers (id serial PRIMARY KEY, form_id int REFERENCES forms(id), body text);
CREATE INDEX answers_body ON answers (body);
COMMENT ON TABLE forms IS 'what respondents fill in';
INSERT INTO forms (title) SELECT 'form ' || g FROM generate_series(1, 50) g;
INSERT INTO answers (form_id, body) SELECT 1 + g % 50, md5(g::text) FROM generate_series(1, 2000) g;
GRANT SELECT, INSERT ON forms, answers TO pampas_app;
SQL
[ "$VECTOR" = 1 ] && own -U pampas -d pampas -c "CREATE TABLE emb (id int PRIMARY KEY, v vector(3)); INSERT INTO emb VALUES (1, '[1,2,3]')"
# A neighbour already on the box server, whose database pampas must never reach.
box -U postgres -d postgres -c "CREATE ROLE corsac LOGIN" -c "CREATE DATABASE corsac OWNER corsac" -c "REVOKE CONNECT ON DATABASE corsac FROM PUBLIC"

INSTALL="$W/pampas"
mkdir -p "$INSTALL/deploy"
: > "$INSTALL/deploy/shared-db.compose.yml"
printf 'TAG=abc\nPOSTGRES_PASSWORD=0123456789abcdef0123456789abcdef\nCOMPOSE_PROFILES=updater\n' > "$INSTALL/.env"

# The box updater's state volume, as its container sees it, and a probe that notes whether this product's apply lock
# (the pause adopt and release take) is held at each pg_dump; PROBE_FAIL_DUMP=1 makes that dump fail.
export LOCK="$W/updater/apps/pampas-updater/apply.lock" PROBE_LOG="$W/probe.log"
cat > "$W/probe" <<'PROBE'
#!/bin/sh
for a; do
  [ "$a" = pg_dump ] || continue
  if [ -d "$LOCK" ]; then echo held >> "$PROBE_LOG"; else echo free >> "$PROBE_LOG"; fi
  [ "${PROBE_FAIL_DUMP:-0}" = 1 ] && exit 1
done
exec "$@"
PROBE
chmod +x "$W/probe"

run() { # subcommand...
  BOX_DIR="$W/boxdir" BOX_PG_SKIP_NETWORK=1 BOX_PG_SKIP_COMPOSE=1 DOCKER=false \
  BOX_PG_EXEC="$W/probe env POSTGRES_USER=postgres PGHOST=$W PGPORT=$BOX_PORT" \
  SRC_PG_EXEC="$W/probe env POSTGRES_USER=pampas PGHOST=$W PGPORT=$OWN_PORT" \
  UPDATER_EXEC="${UPDATER_EXEC:-env UPDATER_STATE_DIR=$W/updater}" \
    "$SCRIPT" "$@" --install-dir "$INSTALL" >"$W/out.log" 2>&1
}

# ── the box updater's pause ──
# An update of pampas holds its apply lock: the move is refused before anything stops, and the lock is not ours to take.
mkdir -p "$LOCK"
run adopt pampas; rc=$?
eq "adopt is refused while an update of the product runs" "$rc" 2
eq "and says why" "$(grep -c 'an update of pampas is running' "$W/out.log")" 1
eq "nothing was dumped" "$(cat "$PROBE_LOG" 2>/dev/null)" ""
eq "the update's lock is left alone" "$([ -d "$LOCK" ] && echo held)" held
rmdir "$LOCK"
# A move that fails after the pause still lifts it.
PROBE_FAIL_DUMP=1 run adopt pampas; rc=$?
eq "a failed dump fails the adopt" "$rc" 1
eq "the dump ran while the product was paused" "$(cat "$PROBE_LOG")" held
eq "the pause is lifted after a failure" "$([ -d "$LOCK" ] && echo held || echo free)" free
eq ".env is unchanged by the failed adopt" "$(grep -c '^BOX_POSTGRES=' "$INSTALL/.env")" 0
rm -f "$PROBE_LOG" "$INSTALL"/backups/box-adopt-*.dump

# ── adopt ──
# With no box updater answering (a box laid out before it, here docker itself saying no such container), the move
# goes on and says so.
UPDATER_EXEC=false run adopt pampas; rc=$?
eq "adopt exits 0" "$rc" 0
[ "$rc" = 0 ] || sed 's/^/    /' "$W/out.log"
eq "no box updater: the move says nothing was paused" "$(grep -c 'no box updater is running' "$W/out.log")" 1
eq "no box updater: no lock appears" "$([ -d "$LOCK" ] && echo held || echo free)" free
rm -f "$PROBE_LOG"
eq "every row moved" "$(box -U pampas -d pampas -c 'SELECT (SELECT count(*) FROM forms) || '"'"'/'"'"' || (SELECT count(*) FROM answers)')" "50/2000"
eq "the comment came along" "$(box -U pampas -d pampas -c "SELECT obj_description('forms'::regclass)")" "what respondents fill in"
eq "the tables are the owner's" "$(box -U postgres -d pampas -c "SELECT string_agg(DISTINCT tableowner, ',') FROM pg_tables WHERE schemaname = 'public'")" "pampas"
eq "the owner is no superuser, makes no database, may make roles" \
  "$(box -U postgres -d postgres -c "SELECT rolsuper || ',' || rolcreatedb || ',' || rolcreaterole FROM pg_roles WHERE rolname = 'pampas'")" "false,false,true"
eq "the locale is the source's" \
  "$(box -U postgres -d postgres -c "SELECT datcollate FROM pg_database WHERE datname = 'pampas'")" \
  "$(own -U pampas -d postgres -c "SELECT datcollate FROM pg_database WHERE datname = 'pampas'")"
eq "PUBLIC may not connect to it" "$(box -U postgres -d postgres -c "SELECT has_database_privilege('public', 'pampas', 'CONNECT')::text")" "false"
if box -U pampas -d corsac -c "SELECT 1" >/dev/null 2>&1; then bad "pampas reaches corsac's database"; else ok "pampas is refused at corsac's database"; fi
if box -U pampas -d postgres -c "SELECT 1" >/dev/null 2>&1; then bad "pampas reaches the maintenance database"; else ok "pampas is refused at the maintenance database"; fi
if box -U pampas -d pampas -c "ALTER ROLE corsac PASSWORD 'stolen-0123456789'" >/dev/null 2>&1; then bad "pampas changed corsac's password"; else ok "pampas cannot touch another tenant's role"; fi
if [ "$VECTOR" = 1 ]; then
  eq "the untrusted extension is there, made by the superuser" "$(box -U pampas -d pampas -c "SELECT id FROM emb ORDER BY v <-> '[1,2,3]' LIMIT 1")" "1"
else
  echo "SKIP: no pgvector on this server"
fi
eq ".env names the box server" "$(grep -c '^BOX_POSTGRES=foxden-postgres$' "$INSTALL/.env")" 1
eq ".env adds the overlay" "$(grep '^COMPOSE_FILE=' "$INSTALL/.env")" "COMPOSE_FILE=docker-compose.deploy.yml:deploy/shared-db.compose.yml"
eq "the old .env is kept" "$(find "$INSTALL" -maxdepth 1 -name '.env.pre-box-*' | wc -l | tr -d ' ')" 1
eq "the move's dump is kept" "$(find "$INSTALL/backups" -name 'box-adopt-*.dump' | wc -l | tr -d ' ')" 1

run adopt pampas; rc=$?
eq "a second adopt is refused" "$rc" 2
run adopt corsac; rc=$?
eq "a product whose install has no overlay is refused" "$rc" 2

# ── the product writes on the box server, then goes home ──
box -U pampas -d pampas -c "INSERT INTO forms (title) VALUES ('written on the box')"
run release pampas; rc=$?
eq "release exits 0" "$rc" 0
[ "$rc" = 0 ] || sed 's/^/    /' "$W/out.log"
eq "release dumped while the product was paused" "$(cat "$PROBE_LOG")" held
eq "release lifts the pause" "$([ -d "$LOCK" ] && echo held || echo free)" free
eq "a row written on the box server is home" "$(own -U pampas -d pampas -c "SELECT count(*) FROM forms WHERE title = 'written on the box'")" 1
eq "every row is home" "$(own -U pampas -d pampas -c 'SELECT count(*) FROM answers')" 2000
eq ".env no longer names the box server" "$(grep -c '^BOX_POSTGRES=' "$INSTALL/.env")" 0
eq ".env drops the overlay" "$(grep '^COMPOSE_FILE=' "$INSTALL/.env")" "COMPOSE_FILE=docker-compose.deploy.yml"

# ── forget ──
box -U pampas -d pampas -c "CREATE ROLE pampas_app_made_here LOGIN" # what a migrate one-shot run as the owner makes
run forget pampas; rc=$?
eq "forget exits 0" "$rc" 0
eq "the database is gone" "$(box -U postgres -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = 'pampas'")" 0
eq "the owner and the roles it made are gone" \
  "$(box -U postgres -d postgres -c "SELECT count(*) FROM pg_roles WHERE rolname IN ('pampas', 'pampas_app_made_here')")" 0
eq "the neighbour is untouched" "$(box -U postgres -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = 'corsac'")" 1

echo "== $PASS passed, $FAIL failed =="
[ "$FAIL" = 0 ]
