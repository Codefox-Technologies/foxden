#!/bin/sh
# End-to-end test of the Postgres driver against a real daemon: no stubs.
#
# contract.sh proves the call sequence with a fake docker CLI. It cannot prove
# that the dump is restorable, that DROP DATABASE … WITH (FORCE) runs while
# the writers are stopped, or that a table a failed migration created is gone
# afterwards — which is the whole reason a rollback restores the database.
# This does, on a throwaway stack:
#
#   registry:2 on localhost   the sidecar pulls, so the images must be pullable
#   db                        postgres:$PG_MAJOR-alpine (16 by default; Culpeo
#                             runs 17: PG_MAJOR=17), named volume
#   app                       migrates on boot (creates migrated_<sha>) and
#                             reports a version on /api/health; mounts
#                             ./marker, a relative bind, which must still be
#                             the host's directory once the sidecar has
#                             recreated it (Arctic's ./brand, ./bot-debug)
#   worker                    the same image, no version to report: only its
#                             heartbeat healthcheck says it is working, and
#                             UPDATER_HEALTHY_SERVICES=worker puts that in the
#                             gate, which is Culpeo's shape (CLI-31)
#   writer                    the same image in a loop of inserts, standing in
#                             for Cape's engine (UPDATER_STOP_FIRST, below)
#   migrate                   the same image as a one-shot that app waits for
#                             (service_completed_successfully), Cape's shape
#   updater                   this directory's image, driven by signed /apply
#
# The project is named with -p on the host and deliberately NOT in .env, so
# the sidecar has to find it from its own container label: get that wrong and
# the update rolls a second stack called `stack` and every check below fails.
#
# Six builds: A (the starting point), B (reports the wrong version, so its
# health gate fails and the updater must roll back and restore), C (good), D
# (the app is fine, the worker never beats: the same rollback, back to C), E
# (good, applied with UPDATER_STOP_FIRST), F (its one-shot migration commits a
# table and then fails, so `up -d` fails with the writers already stopped: with
# UPDATER_STOP_FIRST that must roll back to E, not leave the stack down).
#
# `writer` keeps writing until compose replaces it. Without UPDATER_STOP_FIRST
# it is still writing after the snapshot is taken, so what it writes in that
# window is in no snapshot (lost if the update rolls back), and whether it is
# gone before the new build migrates is up to compose's own recreate order
# (compose v5 happens to stop dependents first; nothing in the sidecar
# promised it). C shows the window is real; E, with the setting, shows both
# closed.
#
# Needs docker with compose. Run from anywhere: packages/updater/tests/pg-e2e.sh
# shellcheck disable=SC2016 # each check is a string eval'd later, on purpose.
set -eu

UPDATER_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
WORK=$(mktemp -d)
PROJECT="updater-pg-e2e-$$"
REGISTRY_PORT=${REGISTRY_PORT:-5055}
REG="localhost:$REGISTRY_PORT"
SECRET=e2e-secret
APP_ID=e2e-updater
TAG_A=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
TAG_B=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
TAG_C=cccccccccccccccccccccccccccccccccccccccc
TAG_D=dddddddddddddddddddddddddddddddddddddddd
TAG_E=eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee
TAG_F=ffffffffffffffffffffffffffffffffffffffff
PG_MAJOR=${PG_MAJOR:-16}

PASS=0
FAIL=0
ok()  { PASS=$((PASS + 1)); echo "PASS: $1"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

cleanup() {
  ( cd "$WORK/stack" 2>/dev/null && docker compose -p "$PROJECT" --profile updater down -v --remove-orphans >/dev/null 2>&1 ) || true
  docker rm -f "$PROJECT-registry" >/dev/null 2>&1 || true
  for t in $TAG_A $TAG_B $TAG_C $TAG_D $TAG_E $TAG_F; do docker rmi "$REG/e2e-app:$t" >/dev/null 2>&1 || true; done
  docker rmi "$REG/e2e-updater:test" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

echo "== registry"
docker run -d --name "$PROJECT-registry" -p "$REGISTRY_PORT:5000" registry:2 >/dev/null

echo "== images"
mkdir -p "$WORK/app" "$WORK/stack"
cat > "$WORK/app/Dockerfile" <<EOF
FROM postgres:$PG_MAJOR-alpine
RUN apk add --no-cache busybox-extras
ARG GIT_SHA
ARG REPORTED
ARG WORKER_BEATS=1
ARG MIGRATE_FAILS=0
ENV GIT_SHA=\$GIT_SHA REPORTED=\$REPORTED WORKER_BEATS=\$WORKER_BEATS MIGRATE_FAILS=\$MIGRATE_FAILS
COPY run.sh hb-check.sh /
ENTRYPOINT ["sh", "/run.sh"]
EOF
# The worker's healthcheck, the shape of Culpeo's: a heartbeat file touched
# within the last ten seconds.
cat > "$WORK/app/hb-check.sh" <<'EOF'
[ -f /tmp/hb ] && [ $(( $(date +%s) - $(stat -c %Y /tmp/hb) )) -lt 10 ]
EOF
cat > "$WORK/app/run.sh" <<'EOF'
# shellcheck disable=SC2016 # each check is a string eval'd later, on purpose.
set -eu
if [ "${1:-}" = worker ]; then
  # WORKER_BEATS=0 is a worker that starts and never does its job: up, and
  # never healthy.
  while :; do
    [ "$WORKER_BEATS" = 1 ] && touch /tmp/hb
    sleep 2
  done
fi
export PGPASSWORD=pw
until psql -h db -U app -d appdb -c 'select 1' >/dev/null 2>&1; do sleep 1; done
# The one-shot: one migration commits (its own transaction, as Cape's runner
# does per file), then MIGRATE_FAILS=1 is the next file erroring.
if [ "${ROLE:-app}" = migrate ]; then
  psql -h db -U app -d appdb -c "create table if not exists oneshot_$GIT_SHA (at timestamptz default now())" >/dev/null
  [ "$MIGRATE_FAILS" = 1 ] && { echo "migration 2 of 2 failed" >&2; exit 1; }
  exit 0
fi
if [ "${ROLE:-app}" = writer ]; then
  psql -h db -U app -d appdb -c "create table if not exists writes (tag text, at timestamptz)" >/dev/null 2>&1 || true
  while :; do psql -h db -U app -d appdb -c "insert into writes values ('$GIT_SHA', clock_timestamp())" >/dev/null 2>&1 || true; sleep 0.2; done
fi
# The migration this build applies on boot, the way every product migrates:
# slow enough (2 s) that a writer left running would write inside it. `at` is
# the migration's own start (now() is its transaction's).
psql -h db -U app -d appdb -c "begin; create table if not exists migrated_$GIT_SHA (at timestamptz default now()); select pg_sleep(2); insert into migrated_$GIT_SHA default values; commit;"
mkdir -p /www/cgi-bin
{
  echo '#!/bin/sh'
  echo 'printf "Content-Type: application/json\r\n\r\n"'
  echo "printf '{\"ok\":true,\"version\":\"%s\"}' '$REPORTED'"
} > /www/cgi-bin/health
chmod +x /www/cgi-bin/health
exec httpd -f -p 3000 -h /www
EOF
build_app() { # <tag> <reported version> [worker beats: 1|0] [migrate fails: 0|1]
  docker build -q --build-arg GIT_SHA="$1" --build-arg REPORTED="$2" --build-arg WORKER_BEATS="${3:-1}" --build-arg MIGRATE_FAILS="${4:-0}" \
    -t "$REG/e2e-app:$1" "$WORK/app" >/dev/null
  docker push -q "$REG/e2e-app:$1" >/dev/null
}
build_app $TAG_A $TAG_A
build_app $TAG_B deadbeefdeadbeefdeadbeefdeadbeefdeadbeef
build_app $TAG_C $TAG_C
build_app $TAG_D $TAG_D 0
build_app $TAG_E $TAG_E
build_app $TAG_F $TAG_F 1 1
docker build -q -t "$REG/e2e-updater:test" "$UPDATER_DIR" >/dev/null

echo "== stack at $TAG_A"
cat > "$WORK/stack/docker-compose.yml" <<EOF
services:
  db:
    image: postgres:$PG_MAJOR-alpine
    environment: { POSTGRES_USER: app, POSTGRES_PASSWORD: pw, POSTGRES_DB: appdb }
    volumes: [ "pgdata:/var/lib/postgresql/data" ]
    healthcheck: { test: ["CMD", "pg_isready", "-U", "app"], interval: 2s, retries: 30 }
  migrate:
    image: $REG/e2e-app:\${TAG:-latest}
    environment: { ROLE: migrate }
    depends_on: { db: { condition: service_healthy } }
  app:
    image: $REG/e2e-app:\${TAG:-latest}
    depends_on: { db: { condition: service_healthy }, migrate: { condition: service_completed_successfully } }
    volumes: [ "./marker:/marker:ro" ]
    healthcheck: { test: ["CMD", "test", "-f", "/www/cgi-bin/health"], interval: 1s, retries: 60 }
  writer:
    image: $REG/e2e-app:\${TAG:-latest}
    environment: { ROLE: writer }
    depends_on: { app: { condition: service_healthy } }
  worker:
    image: $REG/e2e-app:\${TAG:-latest}
    command: ["worker"]
    depends_on: { db: { condition: service_healthy } }
    healthcheck: { test: ["CMD", "sh", "/hb-check.sh"], interval: 2s, retries: 3 }
  updater:
    image: $REG/e2e-updater:test
    profiles: ["updater"]
    env_file: .env
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - .:/stack
      - updater-state:/var/lib/updater
volumes: { pgdata: {}, updater-state: {} }
EOF
cat > "$WORK/stack/.env" <<EOF
TAG=$TAG_A
COMPOSE_PROFILES=updater
UPDATER_APP_ID=$APP_ID
UPDATER_SECRET=$SECRET
UPDATER_SNAPSHOT=pg:db
UPDATER_HEALTH_URL=http://app:3000/cgi-bin/health
UPDATER_POLL_SEC=2
UPDATER_HEALTHY_SERVICES=worker
EOF
mkdir -p "$WORK/stack/marker"
echo "from the host" > "$WORK/stack/marker/hello"
cd "$WORK/stack"
docker compose -p "$PROJECT" up -d >/dev/null 2>&1
psql_q() { docker compose -p "$PROJECT" exec -T db psql -U app -d appdb -tAc "$1"; }
i=0; until [ "$(psql_q "select to_regclass('migrated_$TAG_A') is not null" 2>/dev/null)" = t ] || [ $i -ge 60 ]; do i=$((i+1)); sleep 1; done
psql_q "create table customers (name text); insert into customers values ('kept across the rollback')" >/dev/null

apply() { # <tag> [restart] — signs and posts /apply from inside the sidecar, then waits for a terminal state
  docker compose -p "$PROJECT" exec -T -e TAG="$1" -e RESTART="${2:-}" -e SECRET="$SECRET" -e APP_ID="$APP_ID" updater sh -c '
    body="{\"tag\":\"$TAG\"}"
    [ -z "$RESTART" ] || body="{\"tag\":\"$TAG\",\"restart\":true}"
    ts=$(( $(date +%s) * 1000 ))
    sig="sha256=$(printf "%s" "$ts.$APP_ID./apply.$body" | openssl dgst -sha256 -hmac "$SECRET" | sed "s/^.* //")"
    printf "%s" "$body" > /tmp/body
    wget -qO- --header "x-codefox-timestamp: $ts" --header "x-codefox-signature: $sig" \
      --header "content-type: application/json" --post-file /tmp/body http://127.0.0.1:9010/cgi-bin/apply
    echo
    n=0
    while [ $n -lt 150 ]; do
      j=$(wget -qO- --header "x-$APP_ID-secret: $SECRET" http://127.0.0.1:9010/cgi-bin/status)
      case "$j" in *"\"state\":\"succeeded\""*|*"\"state\":\"rolled-back\""*|*"\"state\":\"rollback-failed\""*|*"\"state\":\"failed\""*) echo "$j"; exit 0 ;; esac
      n=$((n+1)); sleep 2
    done
    echo "$j"'
}
served() { docker compose -p "$PROJECT" exec -T updater wget -qO- http://app:3000/cgi-bin/health; }
env_tag() { sed -n 's/^TAG=//p' .env; }

echo "== apply $TAG_B (reports the wrong version: must roll back and restore)"
out=$(apply $TAG_B)
echo "$out"
check "B: journal ends rolled-back" 'case "$out" in *"\"state\":\"rolled-back\""*) true ;; *) false ;; esac'
check "B: A serves again" 'case "$(served)" in *"$TAG_A"*) true ;; *) false ;; esac'
check "B: the failed build's migration is gone" '[ "$(psql_q "select to_regclass('"'"'migrated_$TAG_B'"'"') is null")" = t ]'
check "B: A's own migration is still there" '[ "$(psql_q "select to_regclass('"'"'migrated_$TAG_A'"'"') is not null")" = t ]'
check "B: data written before the update survived" '[ "$(psql_q "select name from customers")" = "kept across the rollback" ]'
check "B: .env still pins A" '[ "$(env_tag)" = "$TAG_A" ]'

echo "== apply $TAG_C (good)"
out=$(apply $TAG_C)
echo "$out"
check "C: journal ends succeeded" 'case "$out" in *"\"state\":\"succeeded\""*) true ;; *) false ;; esac'
check "C: C serves" 'case "$(served)" in *"$TAG_C"*) true ;; *) false ;; esac'
check "C: C migrated" '[ "$(psql_q "select to_regclass('"'"'migrated_$TAG_C'"'"') is not null")" = t ]'
check "C: data still there" '[ "$(psql_q "select name from customers")" = "kept across the rollback" ]'
check "C: .env pins C" '[ "$(env_tag)" = "$TAG_C" ]'
# Compose resolves ./marker against its project directory and the daemon reads
# the result on the host: run from /stack, the recreated app gets an empty
# /stack/marker the daemon made, and this file is gone.
marker() { docker compose -p "$PROJECT" exec -T app cat /marker/hello 2>/dev/null; }
check "C: the app's relative bind is still the host directory" '[ "$(marker)" = "from the host" ]'
worker_health() { docker inspect "$(docker compose -p "$PROJECT" ps -q worker)" --format '{{.State.Health.Status}}'; }
worker_image() { docker inspect "$(docker compose -p "$PROJECT" ps -q worker)" --format '{{.Config.Image}}'; }
check "C: the worker is healthy on C" '[ "$(worker_health)" = healthy ] && case "$(worker_image)" in *"$TAG_C") true ;; *) false ;; esac'

# Writes by a build other than <tag> made after <tag>'s migration started.
late_writes() { psql_q "select count(*) from writes where tag <> '$1' and at >= (select at from migrated_$1)"; }
# Writes by build <tag> that the newest pre-update snapshot does not hold.
after_snapshot() {
  dump=$(docker compose -p "$PROJECT" exec -T updater sh -c 'ls -1t /var/lib/updater/pre-update-*.pgdump | head -1')
  in_dump=$(docker compose -p "$PROJECT" exec -T updater cat "$dump" \
    | docker compose -p "$PROJECT" exec -T db pg_restore --data-only -t writes -f - | grep -c "^$1	" || true)
  echo $(( $(psql_q "select count(*) from writes where tag = '$1'") - in_dump ))
}
# Checked here, while C's pre-update snapshot is still the newest one.
check "C: without UPDATER_STOP_FIRST the old writer wrote after the snapshot (the window is real)" '[ "$(after_snapshot $TAG_A)" -gt 0 ]'

echo "== apply $TAG_D (the app reports D, the worker never beats: must roll back to C)"
out=$(apply $TAG_D)
echo "$out"
check "D: journal ends rolled-back" 'case "$out" in *"\"state\":\"rolled-back\""*) true ;; *) false ;; esac'
check "D: the journal names the worker" 'case "$out" in *"worker health"*) true ;; *) false ;; esac'
check "D: C serves again" 'case "$(served)" in *"$TAG_C"*) true ;; *) false ;; esac'
check "D: the worker is back on C, and healthy" '[ "$(worker_health)" = healthy ] && case "$(worker_image)" in *"$TAG_C") true ;; *) false ;; esac'
check "D: the failed build's migration is gone" '[ "$(psql_q "select to_regclass('"'"'migrated_$TAG_D'"'"') is null")" = t ]'
check "D: data still there" '[ "$(psql_q "select name from customers")" = "kept across the rollback" ]'
check "D: .env still pins C" '[ "$(env_tag)" = "$TAG_C" ]'

echo "== apply $TAG_E with UPDATER_STOP_FIRST=writer app"
echo "UPDATER_STOP_FIRST=writer app" >> .env
docker compose -p "$PROJECT" up -d updater >/dev/null 2>&1
i=0; until docker compose -p "$PROJECT" exec -T updater wget -qO- http://127.0.0.1:9010/cgi-bin/status >/dev/null 2>&1 || [ $i -ge 30 ]; do i=$((i+1)); sleep 1; done
out=$(apply $TAG_E)
echo "$out"
check "E: journal ends succeeded" 'case "$out" in *"\"state\":\"succeeded\""*) true ;; *) false ;; esac'
check "E: E serves" 'case "$(served)" in *"$TAG_E"*) true ;; *) false ;; esac'
check "E: every write the old build made is in the snapshot" '[ "$(after_snapshot $TAG_C)" = 0 ]'
check "E: no write by the old build after E's migration started" '[ "$(late_writes $TAG_E)" = 0 ]'
check "E: the new writer writes" '[ "$(psql_q "select count(*) from writes where tag = '"'"'$TAG_E'"'"'")" -gt 0 ] || { sleep 3; [ "$(psql_q "select count(*) from writes where tag = '"'"'$TAG_E'"'"'")" -gt 0 ]; }'
check "E: data still there" '[ "$(psql_q "select name from customers")" = "kept across the rollback" ]'

echo "== apply $TAG_F (its migration fails after committing one table: must roll back to E, review F2 C2)"
out=$(apply $TAG_F)
echo "$out"
check "F: journal ends rolled-back" 'case "$out" in *"\"state\":\"rolled-back\""*) true ;; *) false ;; esac'
check "F: the journal says it failed to start" 'case "$out" in *"failed to start"*) true ;; *) false ;; esac'
check "F: E serves again" 'case "$(served)" in *"$TAG_E"*) true ;; *) false ;; esac'
check "F: the table F's migration committed is gone" '[ "$(psql_q "select to_regclass('"'"'oneshot_$TAG_F'"'"') is null")" = t ]'
check "F: E's own is still there" '[ "$(psql_q "select to_regclass('"'"'oneshot_$TAG_E'"'"') is not null")" = t ]'
check "F: data still there" '[ "$(psql_q "select name from customers")" = "kept across the rollback" ]'
check "F: the writer runs E again" 'n=$(psql_q "select count(*) from writes where tag = '"'"'$TAG_E'"'"'"); sleep 2; [ "$(psql_q "select count(*) from writes where tag = '"'"'$TAG_E'"'"'")" -gt "$n" ]'
check "F: .env still pins E" '[ "$(env_tag)" = "$TAG_E" ]'

# ---- G: a restart of the running build -------------------------------------
# E is running. `up -d` on its own would leave E's containers where they are,
# so a restart recreates them, behind the same snapshot and the same gate.
app_container() { docker compose -p "$PROJECT" ps -q app; }
before_restart=$(app_container)
echo "== restart $TAG_E (the running build: every container recreated)"
out=$(apply "$TAG_E" restart)
check "G: journal ends succeeded" 'case "$out" in *"\"state\":\"succeeded\""*) true ;; *) false ;; esac'
restarted=$(app_container)
if [ -n "$restarted" ] && [ "$restarted" != "$before_restart" ]; then ok "G: the app is a new container"; else bad "G: the app is a new container"; fi
check "G: E still serves" 'case "$(served)" in *"$TAG_E"*) true ;; *) false ;; esac'
check "G: data still there" '[ "$(psql_q "select name from customers")" = "kept across the rollback" ]'
check "G: .env still pins E" '[ "$(env_tag)" = "$TAG_E" ]'
check "G: the worker is healthy on E" '[ "$(worker_health)" = healthy ] && case "$(worker_image)" in *"$TAG_E") true ;; *) false ;; esac'
# A restart names the running build. Asked for another one it is refused before
# anything starts: it would be an update that skipped an update's questions.
after_restart=$(app_container)
echo "== restart naming $TAG_C while E runs (must be refused)"
apply "$TAG_C" restart >/dev/null 2>&1
if [ "$(app_container)" = "$after_restart" ]; then ok "G: a restart naming another build starts nothing"; else bad "G: a restart naming another build starts nothing"; fi
check "G: E still serves after the refusal" 'case "$(served)" in *"$TAG_E"*) true ;; *) false ;; esac'
check "G: .env still pins E after the refusal" '[ "$(env_tag)" = "$TAG_E" ]'

echo
echo "== $PASS passed, $FAIL failed =="
[ "$FAIL" -eq 0 ]
