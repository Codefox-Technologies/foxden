#!/usr/bin/env bash
# End to end: does scripts/pg-major-upgrade.sh move a product from Postgres 17
# to 19 and back without losing or changing anything? Real daemon, no stubs.
#
#   scripts/check-pg-major-upgrade.sh
#   PG17_IMAGE=... PG19_IMAGE=... scripts/check-pg-major-upgrade.sh   (another registry)
#
# WHY THIS EXISTS. The script runs once per product, on production, with the
# product down; its rollback is the one path nobody will have exercised when it
# is needed. So both directions run here, on a throwaway Cape-shaped stack:
#
#   db       the 17 digest Cape and Pampas pin, a named volume
#   migrate  a one-shot that makes the runtime login `cape_app` (password,
#            grants, an append-only revoke) every time it runs: the part of
#            Cape's scripts/runtime-role.mjs a restore has to survive
#   engine   writes rows as cape_app until it is stopped
#   app      answers /api/healthz with {"liveCalls": N} from a file
#   backup   stands in for Corsac's retired backup container (PGU_RETIRE)
#
# and data that breaks a careless dump and restore: an enum, a sequence that was
# set but never called (is_called false), bytea, jsonb, an interval, a double, a
# non-ASCII string, a database-level setting, and a role with a password hash.
#
# What it asserts: the refusals (auto updates on, no backup, a paused engine, a
# live call, a drill pinned to 17) change nothing; the deploy guard says 17
# versus 19; the dry run changes nothing; --apply ends on 19 with every row,
# the sequence state, the setting and cape_app's login and grants intact, the
# 17 data held, the writers back; a second --apply does nothing; --rollback puts
# the 17 data back exactly as it was before the upgrade and keeps the 19 copy.
#
# Needs docker with compose.
set -euo pipefail

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
UPGRADE="$ROOT/scripts/pg-major-upgrade.sh"
# The digests the product compose files pin, before and after.
PG17_IMAGE=${PG17_IMAGE:-postgres@sha256:266d3c257594e195b309ae9d1805e54c788f1d7b375f56bf6c367aac6c917e7b}
PG19_IMAGE=${PG19_IMAGE:-$("$UPGRADE" --compose-db-image "$ROOT/products/cape/docker-compose.deploy.yml")}
WORK=$(mktemp -d)
PROJECT="pgu-e2e-$$"
DIR="$WORK/$PROJECT"   # the basename is the compose project, as /opt/cape is `cape`
APP_PORT=${APP_PORT:-$((34000 + $$ % 1000))}
APP_PW=app-password-0123456789

PASS=0
FAIL=0
ok()  { PASS=$((PASS + 1)); echo "PASS: $1"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }
expect_rc() {  # expect_rc <name> <rc> <command...>
  local name=$1 want=$2 rc=0; shift 2
  "$@" > "$WORK/last.log" 2>&1 || rc=$?
  if [ "$rc" = "$want" ]; then ok "$name (exit $rc)"; else bad "$name: exit $rc, wanted $want"; sed 's/^/    /' "$WORK/last.log"; fi
}
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

dc() { docker compose --project-directory "$DIR" -f "$DIR/docker-compose.deploy.yml" "$@"; }
sql() { dc exec -T db psql -X -q -At -v ON_ERROR_STOP=1 -U cape -d cape -c "$1"; }
as_app() {  # a statement as cape_app over TCP, from a one-off client on the stack's network
  docker run --rm --network "${PROJECT}_default" -e PGPASSWORD="$APP_PW" "$PG17_IMAGE" \
    psql -X -q -At -v ON_ERROR_STOP=1 -h db -U cape_app -d cape -c "$1"
}
upgrade() {
  PGU_HEALTH_URL="http://127.0.0.1:$APP_PORT/api/healthz" PGU_RETIRE=backup \
    "$UPGRADE" --product cape --dir "$DIR" --to-image "$PG19_IMAGE" "$@"
}
running() { [ -n "$(dc ps -q --status running "$1")" ]; }
pg_version() { docker run --rm --network none -v "$1:/d:ro" --entrypoint cat "$PG17_IMAGE" /d/PG_VERSION; }
rows() { sql 'SELECT count(*) FROM calls'; }
# The app's nc loop reads health.json before a request arrives, so one request
# after a change drains the answer it had already prepared.
set_live() {
  printf '{"ok":true,"liveCalls":%s}' "$1" > "$DIR/health.json"
  curl -fsS -m 2 -o /dev/null "http://127.0.0.1:$APP_PORT/api/healthz" || true
  sleep 0.5
}

cleanup() {
  dc down -v --remove-orphans >/dev/null 2>&1 || true
  docker volume ls -q | grep "^${PROJECT}_" | xargs -r docker volume rm >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

echo "== stack"
mkdir -p "$DIR/backups" "$DIR/deploy"
cat > "$DIR/.env" <<EOF
POSTGRES_PASSWORD=owner-password-0123456789
CAPE_DB_APP_PASSWORD=$APP_PW
UPDATER_AUTO_UPDATE=0
EOF
printf '{"ok":true,"liveCalls":0}' > "$DIR/health.json"
cat > "$DIR/migrate.sql" <<'EOF'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'call_state') THEN
    CREATE TYPE call_state AS ENUM ('ringing', 'live', 'done');
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY);
INSERT INTO schema_migrations VALUES ('0001_calls'), ('0002_events') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS calls (id bigserial PRIMARY KEY, state call_state NOT NULL DEFAULT 'ringing',
  at timestamptz NOT NULL DEFAULT clock_timestamp(), note text, payload jsonb, blob bytea, dur interval, score double precision);
CREATE TABLE IF NOT EXISTS call_events (id bigserial PRIMARY KEY, call_id bigint REFERENCES calls, kind text NOT NULL);
CREATE SEQUENCE IF NOT EXISTS ticket_seq;
-- Two NOT NULLs that want one name (approval_policy_id_not_null), and grants a restore gives back in another order.
CREATE TABLE IF NOT EXISTS approval (policy_id int NOT NULL);
CREATE TABLE IF NOT EXISTS approval_policy (id int NOT NULL);
REVOKE TEMPORARY ON DATABASE cape FROM PUBLIC;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'cape_app') THEN CREATE ROLE cape_app; END IF;
END $$;
ALTER ROLE cape_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD :'pw';
GRANT CONNECT ON DATABASE cape TO cape_app;
GRANT USAGE ON SCHEMA public TO cape_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO cape_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO cape_app;
REVOKE UPDATE, DELETE ON call_events FROM cape_app;
REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM cape_app;
EOF
cat > "$DIR/docker-compose.deploy.yml" <<EOF
services:
  db:
    image: $PG17_IMAGE
    environment:
      POSTGRES_USER: cape
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:?set in .env}
      POSTGRES_DB: cape
    volumes:
      - cape-pg:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U cape -d cape"]
      interval: 1s
      timeout: 3s
      retries: 30

  migrate:
    image: $PG17_IMAGE
    entrypoint: ["sh", "-c", "psql -X -q -v ON_ERROR_STOP=1 -v pw=\"\$\$CAPE_DB_APP_PASSWORD\" -h db -U cape -d cape -f /srv/migrate.sql"]
    environment:
      PGPASSWORD: \${POSTGRES_PASSWORD}
      CAPE_DB_APP_PASSWORD: \${CAPE_DB_APP_PASSWORD}
    volumes:
      - ./migrate.sql:/srv/migrate.sql:ro
    depends_on:
      db:
        condition: service_healthy
    restart: "no"

  engine:
    image: $PG17_IMAGE
    entrypoint: ["sh", "-c", "trap 'exit 0' TERM; while :; do psql -X -q -h db -U cape_app -d cape -c \"INSERT INTO calls (state, note) VALUES ('live', 'engine')\" >/dev/null 2>&1; sleep 0.2; done"]
    environment:
      PGPASSWORD: \${CAPE_DB_APP_PASSWORD}
    stop_grace_period: 3s
    depends_on:
      db:
        condition: service_healthy
      migrate:
        condition: service_completed_successfully

  app:
    image: $PG17_IMAGE
    entrypoint: ["sh", "-c", "while :; do { printf 'HTTP/1.0 200 OK\\\\r\\\\nContent-Type: application/json\\\\r\\\\n\\\\r\\\\n'; cat /srv/health.json; } | nc -l -p 3000 >/dev/null 2>&1; done"]
    ports:
      - "127.0.0.1:$APP_PORT:3000"
    volumes:
      - ./health.json:/srv/health.json:ro
    stop_grace_period: 1s
    depends_on:
      migrate:
        condition: service_completed_successfully

  backup:
    image: $PG17_IMAGE
    entrypoint: ["sh", "-c", "trap 'exit 0' TERM; while :; do sleep 1; done"]
    depends_on:
      db:
        condition: service_healthy

volumes:
  cape-pg:
EOF
dc up -d --wait db >/dev/null 2>&1 || true
dc up -d >/dev/null
for _ in $(seq 1 60); do curl -fsS -m 2 "http://127.0.0.1:$APP_PORT/api/healthz" >/dev/null 2>&1 && break; sleep 1; done
check "the app answers its health URL" "curl -fsS -m 2 http://127.0.0.1:$APP_PORT/api/healthz | grep -q liveCalls"

sql "ALTER DATABASE cape SET work_mem = '8MB'"
sql "SELECT setval('ticket_seq', 42, false)" >/dev/null
sql "INSERT INTO calls (state, note, payload, blob, dur, score)
     VALUES ('done', 'Zoë, Ünal and Søren', '{\"a\": [1, 2.50, null]}', '\\xdeadbeef', '1 day 02:03:04.5', 0.1 + 0.2)" >/dev/null
sql "INSERT INTO call_events (call_id, kind) SELECT id, 'hangup' FROM calls ORDER BY id LIMIT 3" >/dev/null
sleep 2
check "the engine writes as cape_app" "[ \"\$(rows)\" -gt 3 ]"
VOLUME="${PROJECT}_cape-pg"
check "the data starts on 17" "[ \"\$(pg_version $VOLUME)\" = 17 ]"

echo "== the deploy guard"
expect_rc "guard: 17 data, a 19 compose file is refused" 3 upgrade --check-major 19
expect_rc "guard: 17 data, a 17 compose file passes" 0 upgrade --check-major 17
expect_rc "guard: a fresh install (no compose file yet) passes" 0 "$UPGRADE" --product cape --dir "$WORK" --check-major 19

echo "== refusals change nothing"
touch -d '30 hours ago' "$DIR/backups/cape-20261101-011500.dump.gpg"
expect_rc "refused: no backup under 26 hours" 2 upgrade
touch "$DIR/backups/cape-20261103-011500.dump.gpg"
sed -i 's/^UPDATER_AUTO_UPDATE=0$/UPDATER_AUTO_UPDATE=1/' "$DIR/.env"
expect_rc "refused: automatic updates on" 2 upgrade --apply --yes
sed -i 's/^UPDATER_AUTO_UPDATE=1$/UPDATER_AUTO_UPDATE=0/' "$DIR/.env"
# shellcheck disable=SC2016 # the line restore-verify.sh carries, literally
echo 'PG_IMAGE=${PG_IMAGE:-postgres:17-alpine}' >"$DIR/deploy/restore-verify.sh"
expect_rc "refused: the restore drill falls back to a pinned 17" 2 upgrade --apply --yes
rm "$DIR/deploy/restore-verify.sh"
dc pause engine >/dev/null
expect_rc "refused: an engine is paused (never restart db under it)" 2 upgrade --apply --yes
dc unpause engine >/dev/null
set_live 2
expect_rc "refused: two calls live" 2 upgrade --apply --yes
set_live 0
check "after the refusals: still 17, compose untouched, no state" \
  "[ \"\$(pg_version $VOLUME)\" = 17 ] && grep -qF '$PG17_IMAGE' '$DIR/docker-compose.deploy.yml' && [ ! -e '$DIR/pg-major-upgrade' ]"

echo "== dry run"
expect_rc "dry run passes its preconditions" 0 upgrade
check "the dry run printed the plan" "grep -q 'held copy' '$WORK/last.log'"
check "the dry run changed nothing" \
  "[ \"\$(pg_version $VOLUME)\" = 17 ] && grep -qF '$PG17_IMAGE' '$DIR/docker-compose.deploy.yml' && [ ! -e '$DIR/pg-major-upgrade' ]"

echo "== --apply"
expect_rc "--apply" 0 upgrade --apply --yes
check "the fingerprints matched" "grep -q 'fingerprints match' '$WORK/last.log'"
check "the server is 19" "[ \"\$(sql 'SHOW server_version_num')\" -ge 190000 ]"
check "the volume keeps its name and holds 19" "[ \"\$(pg_version $VOLUME)\" = 19 ]"
check "the compose file runs the 19 image" "[ \"\$('$UPGRADE' --compose-db-image '$DIR/docker-compose.deploy.yml')\" = '$PG19_IMAGE' ]"
HELD=$(docker volume ls -q | grep "^${VOLUME}-pg17-" | head -1 || true)
check "the 17 data is held, not deleted" "[ -n '$HELD' ] && [ \"\$(pg_version $HELD)\" = 17 ]"
check "the sequence kept last_value 42 and is_called false" "[ \"\$(sql 'SELECT last_value || \$\$/\$\$ || is_called FROM ticket_seq')\" = 42/false ]"
check "the enum and the odd values survived" \
  "[ \"\$(sql \"SELECT state || '|' || note || '|' || blob::text || '|' || dur || '|' || payload::text FROM calls WHERE note LIKE 'Zo%'\")\" = 'done|Zoë, Ünal and Søren|\\xdeadbeef|1 day 02:03:04.5|{\"a\": [1, 2.50, null]}' ]"
check "the database setting survived" "sql 'SELECT array_to_string(setconfig, \$\$,\$\$) FROM pg_db_role_setting WHERE setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())' | grep -qx 'work_mem=8MB'"
check "migrate applied nothing on start" "[ \"\$(sql 'SELECT count(*) FROM schema_migrations')\" = 2 ]"
check "cape_app still logs in with its password and writes" "as_app \"INSERT INTO calls (note) VALUES ('as app')\""
check "cape_app still cannot update the append-only table" "! as_app \"UPDATE call_events SET kind = 'x'\" 2>/dev/null"
before=$(rows); sleep 2
check "the engine writes again" "[ \"\$(rows)\" -gt $before ]"
check "the app is up" "curl -fsS -m 2 http://127.0.0.1:$APP_PORT/api/healthz >/dev/null"
check "the retired service (Corsac's backup) is gone, not restarted" "[ -z \"\$(dc ps -aq backup)\" ]"
expect_rc "a second --apply has nothing to do" 0 upgrade --apply --yes
check "  and says so" "grep -q 'nothing to do' '$WORK/last.log'"
expect_rc "guard: 19 data, a 19 compose file passes" 0 upgrade --check-major 19
expect_rc "guard: 19 data, a 17 compose file is refused" 3 upgrade --check-major 17

echo "== --rollback"
sql "INSERT INTO calls (note) VALUES ('written on 19')" >/dev/null
expect_rc "--rollback" 0 upgrade --rollback --yes
check "the server is 17 again" "[ \"\$(sql 'SHOW server_version_num')\" -lt 190000 ]"
check "the compose file runs the 17 image again" "[ \"\$('$UPGRADE' --compose-db-image '$DIR/docker-compose.deploy.yml')\" = '$PG17_IMAGE' ]"
check "the data is the pre-upgrade data (the 19 write is not in it)" "[ \"\$(sql \"SELECT count(*) FROM calls WHERE note = 'written on 19'\")\" = 0 ]"
ASIDE=$(docker volume ls -q | grep "^${VOLUME}-pg19-" | head -1 || true)
check "the 19 data was set aside, not deleted" "[ -n '$ASIDE' ] && [ \"\$(pg_version $ASIDE)\" = 19 ]"
check "the held 17 copy is still there" "docker volume inspect '$HELD' >/dev/null"
check "cape_app logs in on the rolled-back server" "as_app 'SELECT 1' >/dev/null"
before=$(rows); sleep 2
check "the engine writes after the rollback" "[ \"\$(rows)\" -gt $before ]"
check "the retired service is back with the rest of the old stack" "running backup"
expect_rc "a second --rollback is refused" 2 upgrade --rollback --yes

echo
echo "pg-major-upgrade e2e: $PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
