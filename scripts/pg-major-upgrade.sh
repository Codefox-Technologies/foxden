#!/usr/bin/env bash
# Move one product's own Postgres to a new major (17 to 19), by dump and
# restore, on the box it runs on. A product on the box's shared server
# (BOX_POSTGRES in its .env) has no database of its own to move: that server is
# moved whole, by packages/postgres/box/box-postgres.sh upgrade.
#
#   deploy/pg-major-upgrade.sh --product <id>                         dry run
#   deploy/pg-major-upgrade.sh --product <id> --apply                      do it
#   deploy/pg-major-upgrade.sh --product <id> --rollback                   undo it
#   deploy/pg-major-upgrade.sh --product <id> --check-major <N>            deploy guard
#   pg-major-upgrade.sh --compose-db-image <compose file>                  print the db image
#
# It reaches each box as `<install dir>/deploy/pg-major-upgrade.sh`: the
# product's deploy/ holds a symlink to this file and every deploy workflow
# copies deploy/ with `rsync -aL`, as it does monitor-generic.sh. Run it on the
# box from that directory, as a user who may run docker (`sudo` is fine).
#
# WHY A SCRIPT AND NOT A DEPLOY. A routine deploy that brought the 17 image
# would recreate `db`, the new major would refuse the old data directory, and the
# updater's rollback (which runs psql inside that same `db`) would end in
# rollback_failed with the app stopped. So the image moves only here, with the
# data, and the deploy workflows refuse to ship a compose file whose db major
# differs from the box's data (`--check-major`, .github/actions/pg-major-guard).
#
# WHAT --apply DOES, in order (a refusal in step 1 changes nothing):
#   1. Preconditions: the db runs and its data is on the old major; automatic
#      updates are off (UPDATER_AUTO_UPDATE in .env) and the updater is not in
#      the middle of an update; a local backup under 26 hours old; the restore
#      drill follows the compose image (M0a.4); free disk for a dump and a copy
#      of the volume; Cape: no container paused, no call live.
#   2. Fingerprint the live database (to time it), hold the updater, stop the
#      writers in the product's stop order (Corsac's retired `backup` container
#      is stopped and removed), refuse if any other session is still connected,
#      fingerprint again. That second fingerprint is the one compared.
#   3. Dump with the NEW major's client from a one-off container on the
#      product's network: the database (`pg_dump -Fc --create`, so locale,
#      database settings and database ACLs travel) to the work directory, and
#      the roles (`pg_dumpall --globals-only`, password hashes included) into
#      memory only, never to disk.
#   4. Stop and remove `db`. Copy its volume into a held volume
#      `<volume>-pg<old>-<stamp>` and check the copy file by file. Docker cannot
#      rename a volume, so the held copy is the old data, and this script never
#      deletes it.
#   5. Empty the volume (recreated under the same name and labels, so the
#      compose file still names it), point the box's compose file at the new
#      image, start `db`, load the roles, restore, ANALYZE as the owner.
#   6. Compare: every table's row count and checksum, every sequence's
#      (last_value, is_called), the roles, the database settings and ACL, the
#      extensions, the five locale fields, and the schema-only dump. Any
#      difference stops here and prints the rollback command.
#   7. Start the product (compose runs `migrate`, which must apply nothing;
#      Cape's re-asserts cape_app through scripts/runtime-role.mjs), wait for
#      health, restart the updater, and print what to check next.
#
# --rollback copies the current (new major) volume aside as well, puts the held
# copy back under the volume's name, points compose at the old image again and
# checks the data matches the fingerprint taken in step 2. Writes made after
# the upgrade are not in the held copy: they stay in `<volume>-pg<new>-<stamp>`.
#
# The fingerprint session pins TimeZone, DateStyle, IntervalStyle,
# extra_float_digits and bytea_output, so text forms compare across servers.
#
# Cape's rules (its engine stop proof): never restart
# `db` while an engine is paused, so a paused container refuses the run; the
# engine stops first (its witness session ends with it), then the app; the
# deploy's live-call gate (D39) is asked the same way here.
#
# Environment overrides, for the end-to-end test (scripts/check-pg-major-
# upgrade.sh) and unusual installs: PGU_COMPOSE_FILE, PGU_WRITERS (stop order),
# PGU_RETIRE, PGU_HEALTH_URL (empty: no health or live-call check),
# PGU_BACKUP_MAX_AGE_H.
#
# Exit codes: 0 done (or nothing to do), 2 refused with nothing changed,
# 3 --check-major found a different major, 1 a step failed (the message says
# what state the box is in and what to run).
set -euo pipefail
umask 077

# postgres:19-alpine (19.0), the digest every product's compose file pins;
# scripts/check-pg-major-guard.sh fails when they drift apart. Library runs the
# suite's own image instead (packages/postgres: the same server with pgvector),
# named in its own arm below.
TARGET_IMAGE='postgres@sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8'

PGDATA_PATH=/var/lib/postgresql/data

log()    { printf '%s pg-major-upgrade: %s\n' "$(date -u +%FT%TZ)" "$*" >&2; }
refuse() { log "REFUSED: $*"; log "nothing was changed."; exit 2; }
die()    { log "FAILED: $*"; exit 1; }

usage() { sed -n '6,10p' "$0" | sed 's/^# \{0,1\}//'; }

# --- compose file parsing -----------------------------------------------------
# The db service's image line. Two-space indentation under `services:`, as every
# compose file in this repo is written; anything else prints nothing, and the
# callers refuse on an empty answer rather than guess.
compose_db_image() {
  awk -v svc="$2" '
    /^services:[[:space:]]*$/ { in_s = 1; next }
    in_s && /^[^[:space:]#]/ { in_s = 0 }
    in_s && $0 ~ "^  " svc ":[[:space:]]*$" { in_db = 1; next }
    in_db && /^  [^[:space:]#]/ { in_db = 0 }
    in_db && /^    image:/ {
      sub(/^    image:[[:space:]]*/, ""); sub(/[[:space:]]+#.*$/, ""); gsub(/"/, ""); print; exit
    }' "$1"
}

# 1 when the db service already names PGDATA, else 0.
compose_db_has_pgdata() {
  awk -v svc="$2" '
    /^services:[[:space:]]*$/ { in_s = 1; next }
    in_s && /^[^[:space:]#]/ { in_s = 0 }
    in_s && $0 ~ "^  " svc ":[[:space:]]*$" { in_db = 1; next }
    in_db && /^  [^[:space:]#]/ { in_db = 0 }
    in_db && /^      PGDATA:/ { found = 1 }
    END { print found + 0 }' "$1"
}

# Rewrite that one line in place (tmp file and mv), keeping the file's mode. Since 18 the official image keeps its data in
# /var/lib/postgresql/<major>/docker unless PGDATA says otherwise, and refuses a volume mounted at the old path without
# it, so a compose file from before 18 also gets the PGDATA line the repo's own files carry. It is harmless on 17.
set_compose_db_image() {
  local file=$1 svc=$2 image=$3 tmp
  tmp=$(mktemp "$file.pgu.XXXXXX")
  awk -v svc="$svc" -v image="$image" '
    /^services:[[:space:]]*$/ { in_s = 1; print; next }
    in_s && /^[^[:space:]#]/ { in_s = 0 }
    in_s && $0 ~ "^  " svc ":[[:space:]]*$" { in_db = 1; print; next }
    in_db && /^  [^[:space:]#]/ { in_db = 0 }
    in_db && !done && /^    image:/ { print "    image: " image; done = 1; next }
    in_db && has == 0 && /^    environment:[[:space:]]*$/ { print; print "      PGDATA: '"$PGDATA_PATH"'"; next }
    { print }
    END { if (!done) exit 1 }' has="$(compose_db_has_pgdata "$file" "$svc")" "$file" > "$tmp" || { rm -f "$tmp"; return 1; }
  [ "$(compose_db_has_pgdata "$tmp" "$svc")" = 1 ] || { rm -f "$tmp"; return 1; }
  chmod --reference="$file" "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$file"
  [ "$(compose_db_image "$file" "$svc")" = "$image" ]
}

# --- arguments ------------------------------------------------------------------
MODE=dry-run PRODUCT="" DIR="" TO_IMAGE="" YES=0 CHECK_MAJOR=""
while [ $# -gt 0 ]; do
  case $1 in
    --product) PRODUCT=${2:?--product needs a value}; shift 2 ;;
    --dir) DIR=${2:?--dir needs a value}; shift 2 ;;
    --apply) MODE=apply; shift ;;
    --rollback) MODE=rollback; shift ;;
    --check-major) MODE=check; CHECK_MAJOR=${2:?--check-major needs a value}; shift 2 ;;
    --to-image) TO_IMAGE=${2:?--to-image needs a value}; shift 2 ;;
    --yes) YES=1; shift ;;
    --compose-db-image)
      img=$(compose_db_image "${2:?--compose-db-image needs a file}" "${3:-db}")
      [ -n "$img" ] || { echo "no image line for service ${3:-db} in $2" >&2; exit 2; }
      printf '%s\n' "$img"; exit 0 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done
[ -n "$PRODUCT" ] || { usage >&2; exit 2; }
# The install dir is the one this script was staged into (deploy/ sits one level
# below the compose file), as backup.sh and restore.sh find theirs.
DIR=${DIR:-$(cd "$(dirname "$0")/.." && pwd)}
[ -d "$DIR" ] || refuse "no install directory $DIR"
DIR=$(cd "$DIR" && pwd)

env_value() {  # the last assignment of $1 in the install's .env, quotes stripped
  [ -r "$DIR/.env" ] || return 0
  sed -n "s/^[[:space:]]*$1=//p" "$DIR/.env" | tail -1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

# --- the product's constants ------------------------------------------------------
# Stop order is the updater's UPDATER_STOP_FIRST where the compose file sets one
# (Cape), else every writer. Health is the loopback port compose publishes.
d_retire="" d_target=$TARGET_IMAGE d_backup="${PRODUCT}-[0-9]*.dump*"
# A product goes by its folder here and by its manifest id in the foxden CLI; both name it.
case $PRODUCT in
  admin|management) d_compose=docker-compose.deploy.yml; d_writers="app"
          d_health="http://127.0.0.1:3020/api/health"; d_backup="codefox_auth-[0-9]*.dump*" ;;
  arctic|recall) d_compose=docker-compose.yml; d_writers="app"
          d_health="http://127.0.0.1:3000/api/health"; d_backup="recall-*.pgdump*" ;;
  communications) d_compose=docker-compose.deploy.yml; d_writers="app worker"
          comms_port=$(env_value COMMUNICATIONS_PORT)
          d_health="http://127.0.0.1:${comms_port:-3024}/api/healthz" ;;
  corsac) d_compose=compose.prod.yaml; d_writers="app worker"; d_retire="backup"
          d_health="http://127.0.0.1:3400/api/healthz" ;;
  cape)   d_compose=docker-compose.deploy.yml; d_writers="engine app"
          cape_port=$(env_value CAPE_PORT)
          d_health="http://127.0.0.1:${cape_port:-3430}/api/healthz" ;;
  crm|fennec) d_compose=docker-compose.deploy.yml; d_writers="app worker"
          d_health="http://127.0.0.1:3010/api/health"; d_backup="codefox_crm-[0-9]*.dump*" ;;
  growth) d_compose=docker-compose.deploy.yml; d_writers="app worker sender"
          growth_port=$(env_value GROWTH_PORT)
          d_health="http://127.0.0.1:${growth_port:-3440}/api/health" ;;
  library) d_compose=docker-compose.deploy.yml; d_writers="app extractor"
          library_port=$(env_value LIBRARY_PORT)
          d_health="http://127.0.0.1:${library_port:-3480}/api/health"; d_target='ghcr.io/codefox-technologies/foxden-suite/codefox-postgres@sha256:18c698471c1732d7d6444bc564465912eeba58239c60197243fba4799ceefccd' ;;
  pampas) d_compose=docker-compose.deploy.yml; d_writers="app worker"
          d_health="http://127.0.0.1:3410/api/healthz" ;;
  sechura) d_compose=docker-compose.deploy.yml; d_writers="app worker"
          sechura_port=$(env_value SECHURA_PORT)
          d_health="http://127.0.0.1:${sechura_port:-3443}/api/health" ;;
  *) refuse "unknown product '$PRODUCT'" ;;
esac
TO_IMAGE=${TO_IMAGE:-$d_target}
COMPOSE_FILE=${PGU_COMPOSE_FILE:-$d_compose}
WRITERS=${PGU_WRITERS-$d_writers}
RETIRE=${PGU_RETIRE-$d_retire}
HEALTH_URL=${PGU_HEALTH_URL-$d_health}
BACKUP_MAX_AGE_H=${PGU_BACKUP_MAX_AGE_H:-26}
DB_SVC=db
# On the box's shared server the product's own db service is behind a profile nobody turns on, and the volume it left
# behind is on whatever major it had that day: neither says anything about the data the product runs on.
if [ -n "$(env_value BOX_POSTGRES)" ]; then
  [ "$MODE" != check ] || { echo "pg-major-guard: $PRODUCT's data is on the box's shared server ($(env_value BOX_POSTGRES)), which no deploy moves: ok"; exit 0; }
  refuse "$PRODUCT's data is on the box's shared server ($(env_value BOX_POSTGRES)); that server is moved whole: box-postgres.sh upgrade"
fi
if [ ! -f "$DIR/$COMPOSE_FILE" ]; then
  # The deploy guard runs before a first install's compose file is copied.
  [ "$MODE" != check ] || { echo "pg-major-guard: no $COMPOSE_FILE in $DIR yet: a first install"; exit 0; }
  refuse "no $DIR/$COMPOSE_FILE: is this the $PRODUCT install directory?"
fi

dc() { docker compose --project-directory "$DIR" -f "$DIR/$COMPOSE_FILE" "$@"; }
reverse() { local out="" w; for w in $1; do out="$w $out"; done; printf '%s' "${out% }"; }

STATE_DIR="$DIR/pg-major-upgrade"
STATE="$STATE_DIR/state"
state_get() { if [ -r "$STATE" ]; then sed -n "s/^$1=//p" "$STATE" | tail -1; fi; }
state_set() {
  local tmp; tmp=$(mktemp "$STATE.XXXXXX")
  { if [ -r "$STATE" ]; then grep -v "^$1=" "$STATE" || true; fi; printf '%s=%s\n' "$1" "$2"; } > "$tmp"
  mv -f "$tmp" "$STATE"
}

# --- reading the database container -------------------------------------------------
db_container() { dc ps -aq "$DB_SVC" | head -1; }
container_env() {  # container_env <id> <NAME>
  docker container inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$1" | sed -n "s/^$2=//p" | head -1
}
data_volume() {
  docker container inspect -f "{{range .Mounts}}{{if eq .Destination \"$PGDATA_PATH\"}}{{.Type}} {{.Name}}{{end}}{{end}}" "$1"
}
image_major() {  # the PG_MAJOR an official postgres image declares
  docker image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$1" | sed -n 's/^PG_MAJOR=//p' | head -1
}
volume_pg_version() {  # volume_pg_version <volume> <image>: PG_VERSION in it, empty if none
  docker run --rm --network none -v "$1:/d:ro" --entrypoint sh "$2" -c 'cat /d/PG_VERSION 2>/dev/null || true'
}
db_identity() {  # the owner, database and password the container was started with
  DB_USER=$(container_env "$1" POSTGRES_USER); DB_USER=${DB_USER:-postgres}
  DB_NAME=$(container_env "$1" POSTGRES_DB); DB_NAME=${DB_NAME:-$DB_USER}
  DB_PASSWORD=$(container_env "$1" POSTGRES_PASSWORD)
}
psql_db() {  # psql_db <container> <db> [psql args...]: as the owner, over the socket
  local id=$1 db=$2; shift 2
  docker exec -i "$id" psql -X -q -At -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$db" "$@"
}
wait_tcp_ready() {  # the image's init runs a socket-only server first; TCP means the real one
  local id=$1 _
  for _ in $(seq 1 90); do
    docker exec "$id" pg_isready -q -h 127.0.0.1 -U "$DB_USER" -d postgres >/dev/null 2>&1 && return 0
    sleep 2
  done
  return 1
}

# --- the fingerprint (section 9.6 step 2) -----------------------------------------
fingerprint() {  # fingerprint <container>: one line per fact, sorted
  psql_db "$1" "$DB_NAME" <<'SQL' | LC_ALL=C sort
SET TimeZone = 'UTC';
SET DateStyle = 'ISO, MDY';
SET IntervalStyle = 'postgres';
SET extra_float_digits = 1;
SET bytea_output = 'hex';
SELECT current_setting('server_version_num')::int >= 170000 AS v17 \gset
\if :v17
SELECT 'locale|' || datlocprovider::text || '|' || coalesce(datlocale, '') || '|' || datcollate || '|' || datctype || '|' || pg_encoding_to_char(encoding)
  FROM pg_database WHERE datname = current_database();
\else
SELECT 'locale|' || datlocprovider::text || '|' || coalesce(daticulocale, '') || '|' || datcollate || '|' || datctype || '|' || pg_encoding_to_char(encoding)
  FROM pg_database WHERE datname = current_database();
\endif
-- The grants sorted: a restore gives the same ones back in another order.
SELECT 'database|' || pg_get_userbyid(datdba) || '|' || coalesce((SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(datacl) a), '') || '|' || datconnlimit
  FROM pg_database WHERE datname = current_database();
SELECT 'setting|' || coalesce(r.rolname, '') || '|' || (s.setdatabase <> 0) || '|' || array_to_string(s.setconfig, ',')
  FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid = s.setrole
  WHERE s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()));
SELECT 'role|' || rolname || '|' || rolsuper || rolinherit || rolcreaterole || rolcreatedb || rolcanlogin || rolreplication || rolbypassrls
       || '|' || rolconnlimit || '|' || coalesce(md5(rolpassword), '') || '|' || coalesce(rolvaliduntil::text, '')
  FROM pg_authid WHERE rolname !~ '^pg_';
SELECT 'member|' || r.rolname || '|' || m.rolname || '|' || a.admin_option
  FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles m ON m.oid = a.member
  WHERE r.rolname !~ '^pg_';
-- By name: a dump names no version, so an extension comes back at the version the new image carries.
SELECT 'extension|' || extname FROM pg_extension;
SELECT format('SELECT %L || ''|'' || count(*) || ''|'' || coalesce(md5(string_agg(md5(t::text), '''' ORDER BY md5(t::text))), ''-'') FROM %s t',
              'table|' || n.nspname || '.' || c.relname, c.oid::regclass)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
    AND n.nspname NOT LIKE 'pg\_toast%' AND n.nspname NOT LIKE 'pg\_temp%'
  ORDER BY n.nspname, c.relname \gexec
SELECT format('SELECT %L || ''|'' || last_value || ''|'' || is_called FROM %s',
              'sequence|' || n.nspname || '.' || c.relname, c.oid::regclass)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind = 'S' AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  ORDER BY n.nspname, c.relname \gexec
SQL
}

# A one-off container of the NEW image on the product's network: what dumps,
# and what reads the schema on both sides, so both schema dumps come from the
# same client. The password goes in by name (-e PGPASSWORD), never as argv.
oneoff() {
  PGPASSWORD=$DB_PASSWORD docker run --rm --network "$DB_NET" -e PGPASSWORD \
    --user "$(id -u):$(id -g)" -v "$WORK:/work" "$TO_IMAGE" "$@"
}
schema_dump() {  # schema_dump <out file>: version banners, \restrict keys and NOT NULL names removed
  # Since 18 a NOT NULL has a name, which the dump prints where the restore had to choose another than the default;
  # before 18 it has none, so the name is no difference in the schema.
  oneoff pg_dump -h "$DB_SVC" -U "$DB_USER" --schema-only --no-owner --no-acl "$DB_NAME" \
    | grep -Ev '^(-- Dumped (from|by) |\\(un)?restrict )' \
    | sed -E 's/ CONSTRAINT [A-Za-z0-9_]+_not_null[0-9]* NOT NULL/ NOT NULL/' > "$1"
}

# --- volumes ------------------------------------------------------------------------
# A copy is checked by a per-file md5 manifest of both sides. Run with an image
# already on the box (the db image), no network.
volume_manifest() {
  docker run --rm --network none -v "$1:/d:ro" --entrypoint sh "$2" -c \
    'cd /d && find . -type f | LC_ALL=C sort | xargs md5sum | md5sum | cut -d" " -f1'
}
copy_volume() {  # copy_volume <from> <to> <image>
  docker run --rm --network none -v "$1:/from:ro" -v "$2:/to" --entrypoint sh "$3" -c 'cp -a /from/. /to/' || return 1
  local a b
  a=$(volume_manifest "$1" "$3") || return 1
  b=$(volume_manifest "$2" "$3") || return 1
  [ -n "$a" ] && [ "$a" = "$b" ]
}
hold_volume() {  # hold_volume <volume> <held name> <image>: copy aside, never delete
  docker volume create --label "codefox.pg-major-upgrade.held-from=$1" "$2" >/dev/null
  copy_volume "$1" "$2" "$3" || die "the copy of $1 into $2 does not match it; $1 is untouched"
}
save_volume_labels() {  # --label arguments that recreate the volume as compose made it
  docker volume inspect -f '{{range $k, $v := .Labels}}{{$k}}={{$v}}{{println}}{{end}}' "$1" \
    | sed '/^$/d' | while IFS= read -r kv; do printf -- '--label\n%s\n' "$kv"; done > "$2"
}
recreate_volume_empty() {  # recreate_volume_empty <name> <labels file>: same name and labels, no data
  local labels=()
  mapfile -t labels < "$2"
  if docker volume inspect "$1" >/dev/null 2>&1; then docker volume rm "$1" >/dev/null; fi
  docker volume create "${labels[@]}" "$1" >/dev/null
}

# --- the product around the database ---------------------------------------------
UPDATER_HELD=0
# The box updater (packages/updater/box/compose.yml): one container for every product on the box, so it is held as a
# whole, and only while no product's update is running. A box not yet moved to it still has this stack's own sidecar.
BOX_UPDATER=foxden-updater
box_updater_running() { [ "$(docker inspect --format '{{.State.Running}}' "$BOX_UPDATER" 2>/dev/null || true)" = true ]; }
updater_id() { dc ps -q updater 2>/dev/null | head -1 || true; }
check_updater() {  # refuse while an update is in the middle of running
  local id states state
  if box_updater_running; then
    states=$(docker exec "$BOX_UPDATER" sh -c 'cat /var/lib/updater/apps/*/journal.json 2>/dev/null' | grep -o '"state":"[^"]*"' || true)
  else
    id=$(updater_id)
    [ -n "$id" ] || return 0
    states=$(docker exec "$id" sh -c 'cat /var/lib/updater/journal.json 2>/dev/null' | grep -o '"state":"[^"]*"' || true)
  fi
  for state in $(printf '%s\n' "$states" | sed -n 's/"state":"\([^"]*\)"/\1/p'); do
    case $state in
      starting|pulling|snapshotting|applying|verifying|rolling-back|restoring-db)
        refuse "an update is running on this box (journal state $state); wait for it to finish" ;;
    esac
  done
}
hold_updater() {  # stop it for the duration; start_product starts it again
  if box_updater_running; then
    log "holding the box updater for the duration (docker stop $BOX_UPDATER: no product updates until it is back)"
    docker stop "$BOX_UPDATER" >/dev/null
    UPDATER_HELD=box
  elif [ -n "$(updater_id)" ]; then
    log "holding the updater for the duration (docker compose stop updater)"
    dc stop updater >/dev/null
    UPDATER_HELD=1
  else
    return 0
  fi
  state_set updater_held "$UPDATER_HELD"
}
stop_writers() {
  local w
  for w in $WRITERS; do log "stopping $w"; dc stop "$w" >/dev/null; done
  for w in $RETIRE; do
    if [ -n "$(dc ps -aq "$w" 2>/dev/null || true)" ]; then
      log "stopping and removing $w (retired: it is not started again)"
      dc stop "$w" >/dev/null; dc rm -f "$w" >/dev/null
    fi
  done
}
start_product() {  # start_product [with-retired]: the writers in reverse stop order, then the updater
  local svcs w
  svcs=$(reverse "$WRITERS")
  if [ "${1:-}" = with-retired ]; then
    # Back to the stack as it was: a retired service the compose file still names comes back.
    for w in $RETIRE; do if dc config --services | grep -qx "$w"; then svcs="$svcs $w"; fi; done
  fi
  log "starting $svcs (compose runs migrate first where the stack has one)"
  # shellcheck disable=SC2086 # the service list, split on purpose
  dc up -d $svcs >/dev/null
  case "$UPDATER_HELD" in
    box) docker start "$BOX_UPDATER" >/dev/null ;;
    1) dc start updater >/dev/null ;;
  esac
  if [ "$UPDATER_HELD" != 0 ]; then UPDATER_HELD=0; state_set updater_held 0; fi
}
other_sessions() {  # client sessions on the database other than ours, as text
  psql_db "$1" postgres -c "SELECT coalesce(application_name, '') || '@' || coalesce(client_addr::text, 'socket')
    FROM pg_stat_activity WHERE datname = '$DB_NAME' AND pid <> pg_backend_pid() AND backend_type = 'client backend'"
}
check_health() {
  [ -n "$HEALTH_URL" ] || { log "no health URL: check the product by hand"; return 0; }
  local _
  for _ in $(seq 1 60); do
    curl -fsS -m 5 -o /dev/null "$HEALTH_URL" 2>/dev/null && { log "healthy: $HEALTH_URL"; return 0; }
    sleep 3
  done
  return 1
}
ensure_image() {
  docker image inspect "$1" >/dev/null 2>&1 || { log "pulling $1"; docker pull -q "$1" >/dev/null; }
}

# =============================================================================
# --check-major: the deploy guard. Exit 0 when the box's data is on <N> or there
# is no data yet, 3 (with the remedy) when it is on another major.
# =============================================================================
if [ "$MODE" = check ]; then
  case $CHECK_MAJOR in ''|*[!0-9]*) refuse "--check-major takes a number" ;; esac
  id=$(db_container)
  if [ -z "$id" ]; then echo "pg-major-guard: no $DB_SVC container yet: a first install starts on $CHECK_MAJOR"; exit 0; fi
  read -r vtype vol <<<"$(data_volume "$id")"
  [ "${vtype:-}" = volume ] || { echo "pg-major-guard: $DB_SVC's data is not a named volume; cannot read its major" >&2; exit 3; }
  have=$(volume_pg_version "$vol" "$(docker container inspect -f '{{.Image}}' "$id")")
  if [ -z "$have" ] || [ "$have" = "$CHECK_MAJOR" ]; then
    echo "pg-major-guard: $PRODUCT data is on ${have:-nothing yet}, the compose file being deployed runs $CHECK_MAJOR: ok"; exit 0
  fi
  cat >&2 <<EOF
pg-major-guard: $PRODUCT's database data ($vol) is Postgres $have, and the compose file being deployed runs Postgres $CHECK_MAJOR.
A routine roll would recreate db on an image that cannot read this data, and the updater could not roll it back.
Nothing was deployed. On the box, as a user who may run docker:
  cd $DIR && deploy/pg-major-upgrade.sh --product $PRODUCT            # dry run: preconditions and plan
  cd $DIR && deploy/pg-major-upgrade.sh --product $PRODUCT --apply    # the upgrade (5 to 15 minutes down)
then dispatch this deploy again. (If the box was rolled back on purpose, deploy a commit whose compose file runs $have.)
EOF
  exit 3
fi

# =============================================================================
# --rollback: works from the state file alone, so it also recovers a run that
# stopped between removing the old db container and starting the new one.
# =============================================================================
if [ "$MODE" = rollback ]; then
  [ -r "$STATE" ] || refuse "no $STATE: this install was never upgraded by this script"
  HELD=$(state_get held_volume); FROM_IMAGE=$(state_get from_image); FROM_MAJOR=$(state_get from_major)
  WORK=$(state_get work_dir); VOLUME=$(state_get volume); STATUS=$(state_get status)
  [ "$STATUS" != rolled-back ] || refuse "$STATE says this install was rolled back already"
  [ -n "$HELD" ] || refuse "$STATE has no held volume: the run stopped before the old data was copied, so the data in place is the old data. Start it: cd $DIR && docker compose up -d"
  docker volume inspect "$HELD" >/dev/null 2>&1 || refuse "the held volume $HELD is gone"
  { [ -r "$WORK/fp-old.txt" ] && [ -r "$WORK/volume-labels" ]; } || refuse "the work directory $WORK is incomplete"
  ensure_image "$FROM_IMAGE"
  log "ROLLBACK $PRODUCT: put $HELD back as $VOLUME and run $FROM_IMAGE (Postgres $FROM_MAJOR)."
  log "Writes made since the upgrade are NOT in $HELD; the current data is copied aside first and kept."
  if [ "$YES" != 1 ]; then
    printf 'Type %s to roll back: ' "$PRODUCT" >&2; read -r answer
    [ "$answer" = "$PRODUCT" ] || refuse "not confirmed"
  fi
  case "$(state_get updater_held)" in 1|box) UPDATER_HELD=$(state_get updater_held) ;; esac
  check_updater
  hold_updater
  stop_writers
  if [ -n "$(db_container)" ]; then dc stop "$DB_SVC" >/dev/null; dc rm -f "$DB_SVC" >/dev/null; fi
  if docker volume inspect "$VOLUME" >/dev/null 2>&1; then
    now_major=$(volume_pg_version "$VOLUME" "$FROM_IMAGE")
    if [ -n "$now_major" ]; then
      aside="${VOLUME}-pg${now_major}-$(date -u +%Y%m%d%H%M%S)"
      log "copying the current data aside: $VOLUME -> $aside (kept)"
      hold_volume "$VOLUME" "$aside" "$FROM_IMAGE"
      state_set rollback_aside_volume "$aside"
    fi
  fi
  recreate_volume_empty "$VOLUME" "$WORK/volume-labels"
  copy_volume "$HELD" "$VOLUME" "$FROM_IMAGE" || die "copying $HELD back into $VOLUME did not verify; $HELD is untouched. Run --rollback again."
  set_compose_db_image "$DIR/$COMPOSE_FILE" "$DB_SVC" "$FROM_IMAGE" || die "could not point $COMPOSE_FILE back at $FROM_IMAGE"
  dc up -d --no-deps "$DB_SVC" >/dev/null
  DB_ID=$(db_container); db_identity "$DB_ID"
  wait_tcp_ready "$DB_ID" || die "$DB_SVC did not come up on $FROM_IMAGE; see docker compose logs $DB_SVC"
  fingerprint "$DB_ID" > "$WORK/fp-rollback.txt"
  diff -u "$WORK/fp-old.txt" "$WORK/fp-rollback.txt" >&2 \
    || die "the rolled-back data differs from the fingerprint taken before the upgrade ($WORK); the product is not started"
  start_product with-retired
  check_health || die "the product did not answer $HEALTH_URL after the rollback; see docker compose logs"
  state_set status rolled-back
  log "rolled back: $PRODUCT runs Postgres $FROM_MAJOR on its pre-upgrade data."
  log "Until the upgrade is run again, a deploy of a compose file on a newer major is refused (pg-major-guard)."
  exit 0
fi

# =============================================================================
# dry run and --apply
# =============================================================================
DB_ID=$(db_container)
[ -n "$DB_ID" ] || refuse "no $DB_SVC container in $DIR: nothing to upgrade (a fresh install starts on the compose file's major)"
db_identity "$DB_ID"
[ "$DB_NAME" != postgres ] || refuse "the database is called postgres; this script restores with --create and cannot drop it"
read -r vtype VOLUME <<<"$(data_volume "$DB_ID")"
{ [ "${vtype:-}" = volume ] && [ -n "${VOLUME:-}" ]; } || refuse "$DB_SVC's $PGDATA_PATH is not a named volume; only named volumes are supported"
DB_IMAGE_ID=$(docker container inspect -f '{{.Image}}' "$DB_ID")
DB_NET=$(docker container inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{println}}{{end}}' "$DB_ID" | sed '/^$/d' | head -1)
PROJECT=$(docker container inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$DB_ID")
FROM_MAJOR=$(volume_pg_version "$VOLUME" "$DB_IMAGE_ID")
COMPOSE_IMAGE=$(compose_db_image "$DIR/$COMPOSE_FILE" "$DB_SVC")
[ -n "$COMPOSE_IMAGE" ] || refuse "cannot read $DB_SVC's image line in $COMPOSE_FILE"
ensure_image "$TO_IMAGE"
TO_MAJOR=$(image_major "$TO_IMAGE")
[ -n "$TO_MAJOR" ] || refuse "$TO_IMAGE declares no PG_MAJOR: not an official postgres image"
[ -n "$FROM_MAJOR" ] || refuse "$VOLUME holds no PG_VERSION"
if [ "$FROM_MAJOR" = "$TO_MAJOR" ]; then
  log "$PRODUCT's data is already Postgres $TO_MAJOR: nothing to do"; exit 0
fi
[ "$FROM_MAJOR" -lt "$TO_MAJOR" ] || refuse "the data is Postgres $FROM_MAJOR, newer than $TO_IMAGE ($TO_MAJOR)"
[ "$(docker container inspect -f '{{.State.Running}}' "$DB_ID")" = true ] || refuse "$DB_SVC is not running; start it first (docker compose up -d $DB_SVC)"
case $(state_get status) in
  ''|rolled-back) ;;
  *) refuse "$STATE says '$(state_get status)': an earlier run did not finish. Read it, then --rollback, or move the directory aside" ;;
esac

# Automatic updates would roll a build mid-procedure; turning them off is
# `foxden update --auto off`, which writes this key.
[ "$(env_value UPDATER_AUTO_UPDATE)" != 1 ] \
  || refuse "automatic updates are on (UPDATER_AUTO_UPDATE=1). Turn them off first: foxden update --product $PRODUCT --auto off"
check_updater

# The last backup.sh dump, under BACKUP_MAX_AGE_H hours old. Off-site freshness
# is the operator's to confirm (scripts/fleet-backup-status.sh).
newest=$(find "$DIR/backups" -maxdepth 1 -type f -name "$d_backup" -mmin "-$((BACKUP_MAX_AGE_H * 60))" 2>/dev/null | head -1 || true)
[ -n "$newest" ] || refuse "no deploy/backup.sh dump in $DIR/backups younger than ${BACKUP_MAX_AGE_H}h. Take one: sudo $DIR/deploy/backup.sh"

# M0a.4: the restore drill must follow the compose image. A drill that falls
# back to a hard-coded 16 cannot read a 17 dump, so after the upgrade it would
# fail every week (or pass on the wrong image).
if [ -r "$DIR/deploy/restore-verify.sh" ] && grep -Eq 'PG_IMAGE:-postgres:1[0-9]' "$DIR/deploy/restore-verify.sh"; then
  refuse "deploy/restore-verify.sh still falls back to a hard-coded postgres image; deploy the change that derives it from the compose file (plan M0a.4) first"
fi

# Cape: never restart db while an engine is paused; never cut off a live call.
paused=$(docker ps --filter "label=com.docker.compose.project=$PROJECT" --filter status=paused --format '{{.Names}}' | tr '\n' ' ')
[ -z "${paused// /}" ] || refuse "paused containers in $PROJECT: $paused. Unpause (or stop) them first"
if [ "$PRODUCT" = cape ]; then
  if [ -z "$HEALTH_URL" ]; then
    log "WARNING: no health URL, so whether a call is live was not asked"
  else
    live=$(curl -fsS -m 10 "$HEALTH_URL" 2>/dev/null | sed -n 's/.*"liveCalls":\([0-9][0-9]*\).*/\1/p' || true)
    [ -n "$live" ] || refuse "the app did not answer $HEALTH_URL with a live-call count, so whether a call is live is unknown"
    [ "$live" = 0 ] || refuse "$live call(s) live on Cape. Wait for them to end"
  fi
fi

# Disk: a custom-format dump and one copy of the volume, three times over plus 1 GB.
size_kb=$(docker run --rm --network none -v "$VOLUME:/d:ro" --entrypoint du "$DB_IMAGE_ID" -sk /d | cut -f1)
need_kb=$((size_kb * 3 + 1048576))
for path in "$DIR" "$(docker info -f '{{.DockerRootDir}}' 2>/dev/null || echo /var/lib/docker)"; do
  [ -d "$path" ] || continue
  free_kb=$(df -Pk "$path" | awk 'NR == 2 { print $4 }')
  [ "$free_kb" -ge "$need_kb" ] || refuse "$path has $((free_kb / 1024)) MB free; the upgrade wants $((need_kb / 1024)) MB (volume $((size_kb / 1024)) MB)"
done

STAMP=$(date -u +%Y%m%d%H%M%S)
HELD="${VOLUME}-pg${FROM_MAJOR}-${STAMP}"
WORK="$STATE_DIR/$STAMP"

# Read-only, and timed: how long the real one will hold the product down.
fp_live=$(mktemp)
t0=$(date +%s)
fingerprint "$DB_ID" > "$fp_live" || { rm -f "$fp_live"; die "the fingerprint query failed on the live database; nothing was changed"; }
fp_secs=$(( $(date +%s) - t0 ))
cat >&2 <<EOF

  product      $PRODUCT ($DIR, project $PROJECT)
  database     $DB_NAME, owner $DB_USER, volume $VOLUME ($((size_kb / 1024)) MB)
  now          Postgres $FROM_MAJOR, image $COMPOSE_IMAGE
  after        Postgres $TO_MAJOR, image $TO_IMAGE
  stop order   $WRITERS${RETIRE:+, then retire: $RETIRE}
  held copy    $HELD (the $FROM_MAJOR data, kept until a person removes it)
  work dir     $WORK (fingerprints, schema dumps, the database dump)
  fingerprint  $(wc -l < "$fp_live") facts in ${fp_secs}s on the live database

EOF

if [ "$MODE" = dry-run ]; then
  rm -f "$fp_live"
  log "dry run: preconditions pass. Nothing was changed. To upgrade (the product is down for the dump, copy and restore):"
  log "  cd $DIR && deploy/pg-major-upgrade.sh --product $PRODUCT --apply"
  exit 0
fi

if [ "$YES" != 1 ]; then
  printf 'This stops %s, moves its database to Postgres %s and starts it again. Type %s to go on: ' "$PRODUCT" "$TO_MAJOR" "$PRODUCT" >&2
  read -r answer
  [ "$answer" = "$PRODUCT" ] || { rm -f "$fp_live"; refuse "not confirmed"; }
fi
mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"
mkdir -p "$WORK"; mv "$fp_live" "$WORK/fp-live.txt"

PHASE=stopping
# shellcheck disable=SC2317,SC2329 # run by the EXIT trap below (SC2317 on older shellcheck, SC2329 on newer)
on_exit() {
  local rc=$?
  [ "$rc" -ne 0 ] || return 0
  case $PHASE in
    stopping)
      log "the database data was not touched; starting the product again"
      start_product with-retired || log "could not start it: cd $DIR && docker compose up -d"
      state_set status rolled-back ;;
    swapped)
      log "the box is mid-upgrade and the product is stopped. The $FROM_MAJOR data is safe in $HELD. To go back:"
      log "  cd $DIR && deploy/pg-major-upgrade.sh --product $PRODUCT --rollback" ;;
  esac
}
trap on_exit EXIT

state_set stamp "$STAMP"; state_set work_dir "$WORK"; state_set status started; state_set held_volume ""
state_set from_major "$FROM_MAJOR"; state_set from_image "$COMPOSE_IMAGE"
state_set to_major "$TO_MAJOR"; state_set to_image "$TO_IMAGE"; state_set volume "$VOLUME"
save_volume_labels "$VOLUME" "$WORK/volume-labels"

hold_updater
stop_writers
left=$(other_sessions "$DB_ID")
[ -z "$left" ] || die "sessions are still connected to $DB_NAME after the writers stopped: $(echo "$left" | tr '\n' ' '). Stop whatever holds them"
fingerprint "$DB_ID" > "$WORK/fp-old.txt"
log "fingerprint taken with the writers stopped: $(wc -l < "$WORK/fp-old.txt") facts"
schema_dump "$WORK/schema-old.sql"

log "dumping $DB_NAME with the Postgres $TO_MAJOR client"
oneoff pg_dump -h "$DB_SVC" -U "$DB_USER" -Fc --create -f /work/db.dump "$DB_NAME"
oneoff pg_restore -l /work/db.dump >/dev/null || die "the dump does not list its contents"
GLOBALS=$(oneoff pg_dumpall -h "$DB_SVC" -U "$DB_USER" --globals-only)
[ -n "$GLOBALS" ] || die "pg_dumpall --globals-only printed nothing"

log "stopping $DB_SVC and holding its data as $HELD"
dc stop "$DB_SVC" >/dev/null; dc rm -f "$DB_SVC" >/dev/null
hold_volume "$VOLUME" "$HELD" "$DB_IMAGE_ID"
PHASE=swapped
state_set held_volume "$HELD"; state_set status held

recreate_volume_empty "$VOLUME" "$WORK/volume-labels"
set_compose_db_image "$DIR/$COMPOSE_FILE" "$DB_SVC" "$TO_IMAGE" || die "could not point $COMPOSE_FILE at $TO_IMAGE"
log "starting $DB_SVC on $TO_IMAGE"
dc up -d --no-deps "$DB_SVC" >/dev/null
DB_ID=$(db_container)
wait_tcp_ready "$DB_ID" || die "$DB_SVC did not come up on $TO_IMAGE; see docker compose logs $DB_SVC"
[ "$(docker exec "$DB_ID" cat "$PGDATA_PATH/PG_VERSION")" = "$TO_MAJOR" ] || die "the new data directory is not Postgres $TO_MAJOR"

log "loading the roles, then restoring"
# The owner exists already (the image made it); every other role is created.
printf '%s\n' "$GLOBALS" | grep -vxF -e "CREATE ROLE $DB_USER;" -e "CREATE ROLE \"$DB_USER\";" \
  | psql_db "$DB_ID" postgres >/dev/null
psql_db "$DB_ID" postgres -c "DROP DATABASE \"$DB_NAME\"" >/dev/null
docker exec -i "$DB_ID" pg_restore -U "$DB_USER" --create --exit-on-error -d postgres < "$WORK/db.dump"
psql_db "$DB_ID" "$DB_NAME" -c ANALYZE >/dev/null

fingerprint "$DB_ID" > "$WORK/fp-new.txt"
schema_dump "$WORK/schema-new.sql"
mismatch=0
diff -u "$WORK/fp-old.txt" "$WORK/fp-new.txt" >&2 || mismatch=1
diff -u "$WORK/schema-old.sql" "$WORK/schema-new.sql" >&2 || mismatch=1
[ "$mismatch" = 0 ] || die "the restored database differs from the original (diff above); the product is not started"
state_set status restored
log "fingerprints match: $(wc -l < "$WORK/fp-new.txt") facts, schema dump identical"

migrations_before=$(sed -n 's/^table|public\.schema_migrations|\([0-9]*\)|.*/\1/p' "$WORK/fp-old.txt")
start_product
if [ -n "$migrations_before" ]; then
  after=$(psql_db "$DB_ID" "$DB_NAME" -c 'SELECT count(*) FROM public.schema_migrations')
  [ "$after" = "$migrations_before" ] || die "migrate applied $((after - migrations_before)) migration(s) on start; expected none"
fi
check_health || die "the product did not answer $HEALTH_URL; see docker compose logs"
trap - EXIT
state_set status applied

cat >&2 <<EOF

Done: $PRODUCT runs Postgres $TO_MAJOR ($TO_IMAGE), $(( $(date +%s) - t0 ))s from the first fingerprint.
Next, in this order (plan section 9.3 step 6):
  1. smoke the product (sign in, read, write, read back)
  2. sudo $DIR/deploy/restore-verify.sh            the drill, on the new major
  3. roll one build through the updater (dispatch the deploy, or foxden update --product $PRODUCT)
  4. turn automatic updates back on if they were on (foxden update --product $PRODUCT --auto on)
To go back (writes made from now on stay only in the copy it sets aside):
  cd $DIR && deploy/pg-major-upgrade.sh --product $PRODUCT --rollback
The held $FROM_MAJOR data is $HELD. Once 2 and 3 have passed, a person removes it:
  docker volume rm $HELD
EOF
if [ "$PRODUCT" = corsac ]; then
  echo "Corsac's retired backup container left its dumps in $DIR/backups/corsac-YYYY-MM-DD.sql.gz; nothing prunes them now." >&2
fi
exit 0
