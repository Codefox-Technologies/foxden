#!/usr/bin/env bash
# Prove Cape's backup restores (plan 08 P5): the newest database dump into a
# THROWAWAY Postgres (never the live one), the runtime login made on it and
# used, and a sample of recordings compared byte for byte with the hash each
# one was imported with. Exits non-zero, saying why, on a bad backup — and
# BACKUP_ALERT_CMD fires — so cron surfaces it instead of an outage.
#
# Cron (root), weekly, installed by cape-deploy.yml:
#   30 3 * * 0  /opt/cape/deploy/restore-verify.sh >> /var/log/cape-restore-verify.log 2>&1
#
#   restore-verify.sh [PATH | --offsite | --local]
# With BACKUP_RCLONE_REMOTE set it verifies the OFF-BOX dump by default (the one
# a lost box depends on); --local forces the newest local dump; PATH a file.
# Recordings come from CAPE_RECORDINGS_REMOTE when set (the copy that matters),
# else from the volume itself, and the log says which.
#
# What it proves: the dump restores with --exit-on-error; the schema is there
# (schema_migrations, the tables the engine cannot run without); this build's
# `migrate` makes `cape_app` on it and `cape_app` can read but not TRUNCATE
# (roles are not in a -Fc dump: database review I4); the newest 20 and 20
# random kept recordings have the sha256 the import stored. What it does not
# (owed, plan 08 P5/F3): a retention pass before the hash check, and the list
# of files no row references. A missing file IS a failure here.
set -euo pipefail
export LC_ALL=C

COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}
log()    { echo "$(date -Is) restore-verify: $*"; }
notify() { if [ -n "${BACKUP_ALERT_CMD:-}" ]; then BACKUP_ALERT_MSG="$*" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true; fi; }

work=""; cname="cape-verify-$$"
# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() {
  local rc=$?
  docker rm -f -v "$cname" >/dev/null 2>&1 || true
  [ -n "$work" ] && rm -rf "$work"
  [ "$rc" -ne 0 ] && notify "cape restore-verify FAILED rc=$rc host=$(hostname)"
  return 0
}
trap cleanup EXIT
fail() { log "FAIL: $*"; stamp "failed" "$*"; exit 1; }

load_env() {
  local f="$COMPOSE_DIR/.env" k v
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    case "$k" in
      BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|BACKUP_RCLONE_REMOTE|BACKUP_ALERT_CMD|CAPE_RECORDINGS_REMOTE|CAPE_DATA_DIR|TAG|CAPE_REGISTRY)
        [ -n "${!k:-}" ] && continue
        v=${v%%$'\r'}
        v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
        case "$v" in '#'*) v="" ;; esac
        v=${v#\"}; v=${v%\"}; v=${v#\'}; v=${v%\'}
        export "$k=$v" ;;
    esac
  done < "$f"
}
load_env

stamp() { # stamp <result> <detail>: the drill's stamp on the volume, best effort
  local dir="${CAPE_DATA_DIR:-}/.backup" detail=${2//\"/\'}
  [ -n "${CAPE_DATA_DIR:-}" ] && [ -f "$CAPE_DATA_DIR/.cape-volume" ] || return 0
  if mkdir -p "$dir" 2>/dev/null && printf '{"at":"%s","result":"%s","detail":"%s","restoreSeconds":%s}\n' \
    "$(date -Is)" "$1" "$detail" "${restore_s:-null}" > "$dir/drill.json" 2>/dev/null; then
    chmod 644 "$dir/drill.json" 2>/dev/null || true
  fi
}

BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
# The throwaway Postgres runs the image the stack's database service runs, read
# from the compose file on every run, digest included (suite DB plan §8.5). No
# fallback tag: a drill on a guessed image proves something adjacent to the
# question, and the old greps each matched one form of image line, so a digest
# pin quietly sent them to their fallback. PG_IMAGE in the environment still
# wins (the tests, an operator drilling on purpose). This block is the same in
# every product's restore-verify.sh; scripts/check-drill-image.sh holds them to
# it and to their compose files.
PG_COMPOSE=docker-compose.deploy.yml PG_SERVICE=db
compose_service_image() { # <compose file> <service>: that service's image, as written
  awk -v svc="$2" -v q="'" '
    function indent(s) { match(s, /^ */); return RLENGTH }
    /^[[:space:]]*(#|$)/ { next }
    BEGIN { depth = -1 }
    /^services:/ { in_services = 1; next }
    in_services && indent($0) == 0 { exit }
    in_services && !level { level = indent($0) }
    in_services && depth < 0 && indent($0) == level && $0 ~ ("^ +" svc ":[[:space:]]*(#.*)?$") { depth = indent($0); next }
    depth >= 0 && indent($0) <= depth { exit }
    depth >= 0 && /^ +image:/ {
      v = $0; sub(/^ +image:[[:space:]]*/, "", v); sub(/[[:space:]]+#.*$/, "", v)
      gsub(/"/, "", v); gsub(q, "", v); print v; exit
    }' "$1"
}
if [ -z "${PG_IMAGE:-}" ]; then
  [ -f "$COMPOSE_DIR/$PG_COMPOSE" ] || fail "no $COMPOSE_DIR/$PG_COMPOSE to read the $PG_SERVICE image from"
  PG_IMAGE=$(compose_service_image "$COMPOSE_DIR/$PG_COMPOSE" "$PG_SERVICE")
  # A registry the box may set (`${LIBRARY_REGISTRY:-ghcr.io/...}/codefox-postgres@...`), resolved the way compose
  # resolves it: the stack's .env, else the default written in the line.
  # shellcheck disable=SC2016  # the pattern matches a literal ${, never expanded
  case "$PG_IMAGE" in
    '${'*':-'*'}/'*)
      reg_key=${PG_IMAGE#??} reg_key=${reg_key%%:-*}
      case "$reg_key" in
        '' | *[!A-Z0-9_]*) ;;
        *)
          reg_default=${PG_IMAGE#*:-} reg_default=${reg_default%%\}*}
          reg_value=$(sed -n "s/^$reg_key=//p" "$COMPOSE_DIR/.env" 2>/dev/null | tail -n 1 | tr -d "\"'" || true)
          PG_IMAGE=${reg_value:-$reg_default}/${PG_IMAGE#*\}/} ;;
      esac ;;
  esac
  case "$PG_IMAGE" in
    '') fail "no image: line under the $PG_SERVICE service in $COMPOSE_DIR/$PG_COMPOSE" ;;
    *'$'* | *[[:space:]]*) fail "the $PG_SERVICE image in $PG_COMPOSE ($PG_IMAGE) needs compose to resolve it: set PG_IMAGE" ;;
  esac
fi
# --print-pg-image: name the image a drill would run, and stop.
[ "${1:-}" != "--print-pg-image" ] || { printf '%s\n' "$PG_IMAGE"; exit 0; }
CAPE_IMAGE="${CAPE_REGISTRY:-ghcr.io/codefox-technologies/foxden-suite}/codefox-cape:${TAG:-}"
MIN_MIGRATIONS=${MIN_MIGRATIONS:-70}   # 74 migration files when this was written; only ever grows
SAMPLE=${SAMPLE:-20}

# Plan 08 P5: never read an unmounted mountpoint as "no recordings".
if [ -n "${CAPE_DATA_DIR:-}" ] && [ ! -f "$CAPE_DATA_DIR/.cape-volume" ]; then
  fail "$CAPE_DATA_DIR/.cape-volume is missing — the recordings volume is not mounted"
fi

work=$(mktemp -d)

# 1. The dump.
src=""; mode=auto
case "${1:-}" in
  --offsite) mode=offsite ;;
  --local) mode=local ;;
  "") ;;
  *) src=$1 ;;
esac
if [ -z "$src" ]; then
  if [ "$mode" = local ] || { [ "$mode" = auto ] && [ -z "${BACKUP_RCLONE_REMOTE:-}" ]; }; then
    src=$(find "$BACKUP_DIR" -maxdepth 1 -name 'cape-*.dump.gpg' -printf '%T@ %p\n' 2>/dev/null | sort -rn | head -1 | cut -d' ' -f2- || true)
    [ -n "$src" ] || fail "no local dump in $BACKUP_DIR"
    [ -n "${BACKUP_RCLONE_REMOTE:-}" ] || log "BACKUP_RCLONE_REMOTE unset: verifying the LOCAL dump (R2 not configured yet)"
  else
    newest=$(rclone lsf "$BACKUP_RCLONE_REMOTE" --include 'cape-*.dump.gpg' 2>/dev/null | sort | tail -1 || true)
    [ -n "$newest" ] || fail "no off-box dump at $BACKUP_RCLONE_REMOTE"
    rclone copy "$BACKUP_RCLONE_REMOTE/$newest" "$work" --no-traverse
    src="$work/$newest"
    log "pulled off-box $newest"
  fi
fi
[ -f "$src" ] || fail "dump not found: $src"
log "verifying $(basename "$src") (database image $PG_IMAGE)"

dump=$src
case "$src" in
  *.gpg)
    PASSPHRASE=""
    if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ]; then PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE")
    elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then PASSPHRASE=$BACKUP_PASSPHRASE; fi
    [ -n "$PASSPHRASE" ] || fail "encrypted dump but no BACKUP_PASSPHRASE_FILE to decrypt it"
    dump="$work/restore.dump"
    printf '%s' "$PASSPHRASE" | gpg --batch --quiet --passphrase-fd 0 --decrypt -o "$dump" "$src" \
      || fail "decryption failed (wrong passphrase or corrupt file)"
    ;;
esac

# 2. A throwaway Postgres, torn down (with its volume) on exit.
docker run -d --name "$cname" -e POSTGRES_USER=cape -e POSTGRES_PASSWORD=verify -e POSTGRES_DB=cape "$PG_IMAGE" >/dev/null
ready=""
for _ in $(seq 1 60); do
  # A real query against the named database, not pg_isready (Pampas'
  # restore-verify explains the initdb temporary server it would answer for).
  if docker exec "$cname" psql -U cape -d cape -tAc 'select 1' >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[ -n "$ready" ] || fail "throwaway database never became ready"

t0=$(date +%s)
if ! docker exec -i "$cname" pg_restore -U cape -d cape --no-owner --no-privileges --exit-on-error \
      < "$dump" 2>"$work/restore.err"; then
  log "pg_restore errors:"; sed 's/^/    /' "$work/restore.err" | head -20
  fail "pg_restore did not complete cleanly — the dump is incomplete or corrupt"
fi
restore_s=$(( $(date +%s) - t0 ))
q() { docker exec "$cname" psql -U cape -d cape -tAc "$1"; }

# 3. The schema the engine cannot run without.
migrations=$(q "SELECT count(*) FROM schema_migrations" 2>/dev/null) || fail "schema_migrations missing — not a migrated Cape database"
[ "${migrations:-0}" -ge "$MIN_MIGRATIONS" ] || fail "schema_migrations has ${migrations:-0} rows (< $MIN_MIGRATIONS)"
for t in interactions recording_segments engine_leases executor_leases users; do
  [ "$(q "SELECT to_regclass('public.$t') IS NOT NULL")" = t ] || fail "table $t is missing from the restore"
done
calls=$(q "SELECT count(*) FROM interactions")
log "restored in ${restore_s}s: $migrations migrations, $calls calls"

# 4. The runtime login: roles are not in a -Fc dump, so a restore that cannot
# make cape_app again is a restore the engine refuses to run on. Its password is
# the throwaway's, but runtime-role.mjs refuses one under 16 characters (CC-22:
# "verify" failed the 25 Oct drill before it reached the login).
app_pw=throwaway-cape-app-verify
if [ -n "${TAG:-}" ] && docker image inspect "$CAPE_IMAGE" >/dev/null 2>&1; then
  docker run --rm --network "container:$cname" --cap-drop ALL --security-opt no-new-privileges:true \
      -e DATABASE_URL=postgres://cape:verify@127.0.0.1:5432/cape -e CAPE_DB_APP_PASSWORD="$app_pw" \
      "$CAPE_IMAGE" npm run --silent db:migrate > "$work/migrate.log" 2>&1 \
    || { sed 's/^/    /' "$work/migrate.log" | tail -20; fail "this build's migrate could not run on the restored database (and make cape_app)"; }
  app() { docker exec -e PGPASSWORD="$app_pw" "$cname" psql -h 127.0.0.1 -U cape_app -d cape -tAc "$1"; }
  [ "$(app "SELECT count(*) FROM interactions" 2>/dev/null)" = "$calls" ] || fail "cape_app cannot read the restored calls"
  if app "TRUNCATE engine_leases" >/dev/null 2>&1; then fail "cape_app may TRUNCATE engine_leases on the restore — the lease guard means nothing"; fi
  log "cape_app made by $(basename "$CAPE_IMAGE"): reads, cannot TRUNCATE"
else
  fail "the running build's image ($CAPE_IMAGE) is not on this box — cannot make cape_app on the restore"
fi

# 5. Recordings: the newest and a random sample, against the hash the import stored.
mapfile -t rows < <(q "(SELECT storage_key, sha256 FROM recording_segments WHERE deleted_at IS NULL AND storage_key IS NOT NULL AND sha256 IS NOT NULL ORDER BY created_at DESC LIMIT $SAMPLE)
  UNION (SELECT storage_key, sha256 FROM recording_segments WHERE deleted_at IS NULL AND storage_key IS NOT NULL AND sha256 IS NOT NULL ORDER BY random() LIMIT $SAMPLE)" | tr '|' ' ')
from=volume; [ -n "${CAPE_RECORDINGS_REMOTE:-}" ] && from=$CAPE_RECORDINGS_REMOTE
checked=0; bad=0
for row in ${rows+"${rows[@]}"}; do
  key=${row%% *}; want=${row##* }
  [ -n "$key" ] || continue
  case "$key" in *..*|/*) fail "a storage_key escapes the volume: $key" ;; esac
  if [ "$from" = volume ]; then
    [ -n "${CAPE_DATA_DIR:-}" ] || fail "neither CAPE_RECORDINGS_REMOTE nor CAPE_DATA_DIR is set — nowhere to read recordings from"
    got=$(sha256sum "$CAPE_DATA_DIR/$key" 2>/dev/null | cut -d' ' -f1 || true)
  else
    got=$(rclone cat "$CAPE_RECORDINGS_REMOTE/$key" 2>/dev/null | sha256sum | cut -d' ' -f1)
    [ "$got" = "$(printf '' | sha256sum | cut -d' ' -f1)" ] && got=""
  fi
  checked=$((checked + 1))
  if [ "$got" != "$want" ]; then
    bad=$((bad + 1)); log "MISMATCH $key: ${got:-missing} (imported as $want)"
  fi
done
[ "$bad" -eq 0 ] || fail "$bad of $checked recordings are missing or differ in $from"
[ -n "${CAPE_RECORDINGS_REMOTE:-}" ] || log "WARNING: recordings checked on the VOLUME, not off-box (CAPE_RECORDINGS_REMOTE unset)"

stamp ok "$migrations migrations, $calls calls, $checked recordings from $from"
log "OK: $migrations migrations, $calls calls, cape_app works, $checked recordings match (from $from), restore ${restore_s}s. Backup is restorable."
