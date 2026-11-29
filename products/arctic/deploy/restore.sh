#!/usr/bin/env bash
# Restore Arctic from one of deploy/backup.sh's snapshots — the half of the
# backup design that `foxden restore` runs. The CLI verifies the snapshot
# with restore-verify.sh first, then hands the SAME path to this script and
# treats exit 0 as "the product now runs on this box with that data".
#
# The sibling of products/{crm,admin,pampas}/deploy/restore.sh: one restore
# design across the fleet, the way backup.sh is.
#
# Usage:
#   restore.sh <snapshot> [--dry-run]
#
#   <snapshot>  from deploy/backup.sh, either kind — a complete, self-contained
#               database, not a delta:
#                 recall-<stamp>.pgdump[.gpg]  pg_dump -Fc of the `db` service
#                 recall-<stamp>.db[.gpg]      the SQLite file, from a box that
#                                              had not moved to Postgres yet
#   --dry-run   print the plan and exit 0 without running docker at all.
#
# Exit codes:
#   0  restored, and the snapshot passed restore-verify.sh's checks first.
#   2  refused before anything was touched: no/unreadable snapshot, not this
#      product's artifact, no passphrase for a .gpg.
#   1  a step failed after that. The message names the step and — once the
#      live data has been replaced — the pre-restore copy to go back to.
#
# In order, and why in that order:
#   1. decrypt into a private workdir and run restore-verify.sh on it (a
#      throwaway container, never the live database). A bad snapshot is
#      refused here, before the product goes down.
#   2. stop `app` — the only service that opens the database. bot-service
#      and stt talk to app over HTTP. Postgres (`db`) keeps running: it is
#      what gets written to. It is started if it is not up.
#   3. copy the LIVE data aside, encrypted with the same passphrase, into
#      backups/recall.pre-restore-<stamp>.pgdump[.gpg] (Postgres, when it
#      holds Arctic's tables) and, for a SQLite snapshot, ….db[.gpg] (the
#      file it replaces). Nothing is replaced before they exist. Each is
#      itself a valid argument to this script, so an unwanted restore is one
#      command to undo. Retention never prunes them (backup.sh's glob is
#      `recall-*`).
#   4. put the snapshot in:
#        .pgdump  drop and recreate the `arctic` database, pg_restore into it
#                 (not `pg_restore --clean`, which leaves behind any table the
#                 dump does not name — the updater's restore leg, for the same
#                 reason).
#        .db      swap the file into recall-data (stale -wal/-shm removed, it
#                 is chowned to what the app expects), then — when `db` exists
#                 — empty the `arctic` database, so the app's first boot
#                 imports the restored file into it (scripts/migrate.mjs does
#                 that once, into an empty database only).
#   5. `docker compose start app` — start, not up: the container is resumed
#      as it was, so whatever compose file set (single-bot overlay, deploy
#      overrides) created it is not a question this script has to answer.
#      docker-entrypoint.sh migrates the restored database forward on boot.
set -euo pipefail
umask 077   # the decrypted snapshot holds every transcript in the clear.

# The install dir this script was staged into (deploy/ sits one level below
# the compose file), so the same file is right at /opt/codefox-recall on the
# fleet box and at /opt/recall under `foxden init`. An explicit COMPOSE_DIR
# in the environment still wins.
COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}

log()    { echo "$(date -Is) restore: $*"; }
notify() { [ -n "${BACKUP_ALERT_CMD:-}" ] && BACKUP_ALERT_MSG="$*" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true; }
# Two exits, two meanings: `refuse` fires before docker has been asked to do
# anything (2); `fail` after (1). `foxden restore` reports the code verbatim.
refuse() { echo "$(date -Is) restore: refusing: $*" >&2; exit 2; }
fail()   { echo "$(date -Is) restore: FATAL: $*" >&2; exit 1; }

work=""
stopped=no   # app has been stopped
touched=no   # the live file has been replaced (the point of no return)
pre_db=""
pre_sqlite=""
on_exit() {
  local rc=$?
  [ -n "$work" ] && rm -rf "$work"
  if [ "$rc" -ne 0 ]; then
    if [ "$touched" = yes ]; then
      echo "$(date -Is) restore: the live database was REPLACED and app is STOPPED." >&2
      echo "$(date -Is) restore: the data as it was before this run: $pre_db" >&2
      echo "$(date -Is) restore: to go back: $0 $pre_db" >&2
      [ -n "$pre_sqlite" ] && [ "$pre_sqlite" != "$pre_db" ] \
        && echo "$(date -Is) restore: the SQLite file it replaced: $pre_sqlite" >&2
    elif [ "$stopped" = yes ]; then
      # Nothing in the live data changed, so the product goes straight back
      # up — a refused snapshot must not cost an outage.
      echo "$(date -Is) restore: the live data was not changed; starting app again." >&2
      # shellcheck disable=SC2086
      $COMPOSE start $APP_SERVICES >/dev/null 2>&1 || true
    fi
    echo "$(date -Is) restore: run FAILED (rc=$rc) on $(hostname)" >&2
    # A refusal (2) changed nothing and is the operator's own typo to fix; the
    # alert channel is for a restore that started and did not finish.
    if [ "$rc" -ne 2 ]; then notify "$(basename "$COMPOSE_DIR") restore FAILED rc=$rc host=$(hostname)"; fi
  fi
}
trap on_exit EXIT

# Same .env loader as backup.sh (a bare environment; real env wins).
load_backup_env() {
  local f="$COMPOSE_DIR/.env" k v
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    case "$k" in
      BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|BACKUP_RCLONE_REMOTE|BACKUP_KEEP_DAYS|BACKUP_ALERT_CMD|BACKUP_HEARTBEAT_CMD|STACK_NAME)
        [ -n "${!k:-}" ] && continue
        v=${v%%$'\r'}
        v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
        v=${v#\"}; v=${v%\"}; v=${v#\'}; v=${v%\'}
        export "$k=$v" ;;
    esac
  done < "$f"
}
load_backup_env

BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
# The volume name is namespaced by the compose project — backup.sh's comment
# on STACK_NAME vs. the directory basename applies here verbatim.
STACK=${STACK_NAME:-$(basename "$COMPOSE_DIR")}
DATA_VOLUME=${BACKUP_DATA_VOLUME:-${STACK}_recall-data}
DB_NAME=${BACKUP_DB_NAME:-recall.db}
SQLITE_IMAGE=${BACKUP_SQLITE_IMAGE:-alpine:3.22}
APP_SERVICES=${APP_SERVICES:-app}
# The Postgres side, as backup.sh names it.
PG_SERVICE=${BACKUP_PG_SERVICE:-db}
PG_USER=${BACKUP_PG_USER:-arctic}
PG_DB=${BACKUP_PG_DB:-arctic}
# restore-verify.sh's floors (MIN_TABLES, MIN_MIGRATIONS, MIN_USERS,
# MIN_MEETINGS) reach it from this environment unchanged.
VERIFY=${RESTORE_VERIFY:-$(dirname "$0")/restore-verify.sh}

# The two seams, unquoted on purpose so the words split into argv, so a
# self-test can point them at stubs. Bare `docker compose`: run from
# COMPOSE_DIR it reads the same .env (COMPOSE_PROFILES, COMPOSE_FILE) the
# installer left, whichever installer that was.
COMPOSE=${RESTORE_COMPOSE:-docker compose}
DOCKER=${RESTORE_DOCKER:-docker}

# ── 0. the argument ─────────────────────────────────────────────────────────
src=""; dry_run=no
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=yes ;;
    --*)       refuse "unknown flag $arg (usage: restore.sh <snapshot> [--dry-run])" ;;
    *)         [ -z "$src" ] || refuse "one snapshot at a time (got '$src' and '$arg')"; src=$arg ;;
  esac
done
[ -n "$src" ] || refuse "no snapshot given (usage: restore.sh <snapshot> [--dry-run])"
[ -e "$src" ] || refuse "snapshot not found: $src"
{ [ -f "$src" ] && [ -r "$src" ]; } || refuse "snapshot is not a readable file: $src"
[ -s "$src" ] || refuse "snapshot is empty: $src"

# Only this product's artifacts: `recall-<stamp>.{pgdump,db}[.gpg]` from
# backup.sh, or `recall.pre-restore-<stamp>.{pgdump,db}[.gpg]` from a previous
# run of this script.
base=$(basename "$src")
case "$base" in
  recall[-.]*.pgdump|recall[-.]*.pgdump.gpg) kind=pg ;;
  recall[-.]*.db|recall[-.]*.db.gpg)         kind=sqlite ;;
  *) refuse "$base is not an Arctic snapshot — expected recall-<stamp>.pgdump[.gpg] or recall-<stamp>.db[.gpg] (from deploy/backup.sh)" ;;
esac

# The passphrase: needed to open a .gpg, and used to encrypt the pre-restore
# copy either way. Same fail-closed rule as backup.sh — a plaintext copy of
# the live database is written only when BACKUP_ALLOW_PLAINTEXT=1 says so.
PASSPHRASE=""
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ]; then
  PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE")
elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  PASSPHRASE=$BACKUP_PASSPHRASE
fi
case "$src" in
  *.gpg) [ -n "$PASSPHRASE" ] || refuse "encrypted snapshot but no BACKUP_PASSPHRASE[_FILE] to decrypt it (put the passphrase the snapshot was made with in $COMPOSE_DIR/.env first)" ;;
esac
if [ -z "$PASSPHRASE" ] && [ "${BACKUP_ALLOW_PLAINTEXT:-0}" != "1" ]; then
  refuse "no BACKUP_PASSPHRASE_FILE or BACKUP_PASSPHRASE is set — the pre-restore copy of the live database would be written unencrypted (set BACKUP_ALLOW_PLAINTEXT=1 if that is really what you want)"
fi

[ -f "$COMPOSE_DIR/docker-compose.yml" ] || refuse "$COMPOSE_DIR/docker-compose.yml not found — is $COMPOSE_DIR the install dir?"

STAMP=$(date +%Y%m%d-%H%M%S)
gpg_ext=""; [ -n "$PASSPHRASE" ] && gpg_ext=".gpg"

if [ "$dry_run" = yes ]; then
  log "dry-run: plan for restoring $base into $COMPOSE_DIR (nothing will be run)"
  log "  snapshot       $src"
  if [ "$kind" = pg ]; then
    log "  database       Postgres: database $PG_DB in the $PG_SERVICE service of project $STACK"
  else
    log "  database       SQLite: $DB_NAME in volume $DATA_VOLUME (image $SQLITE_IMAGE), then imported into Postgres ($PG_DB in $PG_SERVICE) on the app's next boot"
  fi
  log "  1. decrypt into a private workdir; $(basename "$VERIFY") must pass it"
  log "  2. stop: $APP_SERVICES (start $PG_SERVICE if it is not running)"
  log "  3. copy the live data aside: backups/recall.pre-restore-$STAMP.pgdump$gpg_ext (when Postgres holds Arctic's tables)"
  [ "$kind" = sqlite ] && log "     and backups/recall.pre-restore-$STAMP.db$gpg_ext (the SQLite file being replaced)"
  if [ "$kind" = pg ]; then
    log "  4. drop and recreate database $PG_DB, pg_restore the snapshot into it"
  else
    log "  4. remove $DB_NAME-wal/-shm, copy the snapshot in as $DB_NAME, empty database $PG_DB so the next boot imports it"
  fi
  log "  5. docker compose start $APP_SERVICES (the entrypoint migrates forward on boot)"
  log "dry-run: nothing was changed."
  exit 0
fi

# ── 1. decrypt, then restore-verify.sh on the decrypted file ────────────────
work=$(mktemp -d)
if [ "$kind" = pg ]; then snap="$work/recall-$STAMP.pgdump"; else snap="$work/recall-$STAMP.db"; fi
case "$src" in
  *.gpg)
    printf '%s' "$PASSPHRASE" | gpg --batch --quiet --passphrase-fd 0 --decrypt -o "$snap" "$src" \
      || fail "decryption of $base failed (wrong passphrase or corrupt file)"
    ;;
  *) cp "$src" "$snap" ;;
esac
if [ "$kind" = pg ]; then
  head -c5 "$snap" | grep -q '^PGDMP' || fail "$base is not a custom-format pg_dump (no PGDMP header)"
else
  head -c15 "$snap" | grep -q '^SQLite format 3' || fail "$base is not a SQLite database (no 'SQLite format 3' header)"
fi
# The drill's own script on the decrypted copy — one set of checks, not two
# that drift. Its alert is silenced: a refused snapshot is this run's failure
# to report, once.
BACKUP_ALERT_CMD="" bash "$VERIFY" "$snap" > "$work/verify.log" 2>&1 \
  || { sed 's/^/    /' "$work/verify.log" | tail -12; fail "$base did not pass $(basename "$VERIFY") — nothing was touched"; }
summary=$(sed -n 's/.*OK: \(.*\)\. Backup is restorable\./\1/p' "$work/verify.log" | tail -1)
log "verified $base: ${summary:-passed}"

mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
cd "$COMPOSE_DIR"

# ── 2. stop the one writer; the database stays up ───────────────────────────
log "stopping $APP_SERVICES"
# shellcheck disable=SC2086
$COMPOSE stop $APP_SERVICES || fail "could not stop $APP_SERVICES"
stopped=yes

# The db container, found by its compose labels (backup.sh does the same).
pg_cid() {
  $DOCKER ps -q --filter "label=com.docker.compose.project=$STACK" \
    --filter "label=com.docker.compose.service=$PG_SERVICE" --filter status=running | head -1
}
pg=$(pg_cid)
if [ -z "$pg" ] && [ "$kind" = pg ]; then
  log "$PG_SERVICE is not running; starting it"
  $COMPOSE up -d --wait "$PG_SERVICE" || fail "could not start $PG_SERVICE — nothing was replaced"
  pg=$(pg_cid)
  [ -n "$pg" ] || fail "$PG_SERVICE started but no running container was found for project $STACK — nothing was replaced"
fi
pg_q() { $DOCKER exec -i "$pg" psql -X -q -t -A -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$PG_DB" -c "$1"; }
# encrypt_aside <plain> <final> — the pre-restore copy, encrypted in place.
encrypt_aside() {
  if [ -n "$PASSPHRASE" ]; then
    printf '%s' "$PASSPHRASE" | gpg --batch --quiet --yes \
      --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$2.part" "$1" \
      || { rm -f "$2.part"; return 1; }
    mv -f "$2.part" "$2" || return 1
    shred -u "$1" 2>/dev/null || rm -f "$1"
  fi
}

# ── 3. the live data, copied aside before anything is replaced ──────────────
# Postgres, when it holds Arctic's tables: a restore of either kind replaces
# it. A database with no tables yet (a fresh install, or a box whose app still
# runs on SQLite) has nothing in it to keep.
if [ -n "$pg" ] && [ "$(pg_q "select to_regclass('public.meetings') is not null" || echo error)" = t ]; then
  raw_pre="$BACKUP_DIR/recall.pre-restore-$STAMP.pgdump"
  $DOCKER exec "$pg" pg_dump -U "$PG_USER" -Fc "$PG_DB" > "$raw_pre.part" \
    && [ -s "$raw_pre.part" ] && head -c5 "$raw_pre.part" | grep -q '^PGDMP' \
    || { rm -f "$raw_pre.part"; fail "could not copy the live Postgres database aside — nothing was replaced"; }
  mv "$raw_pre.part" "$raw_pre"
  pre_db="$raw_pre$gpg_ext"
  encrypt_aside "$raw_pre" "$pre_db" \
    || fail "could not encrypt the pre-restore copy — nothing was replaced"
  log "live Postgres database copied aside: $(basename "$pre_db")"
elif [ -n "$pg" ]; then
  log "$PG_DB holds no Arctic tables — no Postgres data to copy aside"
fi

# The SQLite file, when that is what this snapshot replaces. `.backup`, not
# `cp`, for the reason backup.sh exists; integrity-checked so the thing this
# run promises to fall back to is known good; chowned to the caller so a
# manual run does not leave root-owned files in backups/. A box with no file
# (a fresh install being ejected onto) has nothing to copy, and says so.
if [ "$kind" = sqlite ]; then
  pre_name="recall.pre-restore-$STAMP.db"
  $DOCKER run --rm -v "$DATA_VOLUME:/data" -v "$BACKUP_DIR:/out" \
    -e OWNER="$(id -u):$(id -g)" -e DB_NAME="$DB_NAME" -e PRE="$pre_name" "$SQLITE_IMAGE" sh -c '
      set -eu
      [ -f "/data/$DB_NAME" ] || { echo "no /data/$DB_NAME on this box yet — nothing to copy aside"; exit 0; }
      apk add --no-cache sqlite >/dev/null
      sqlite3 "/data/$DB_NAME" ".backup /out/$PRE.part"
      r=$(sqlite3 "/out/$PRE.part" "PRAGMA integrity_check;")
      [ "$r" = ok ] || { echo "pre-restore copy integrity_check said: $r" >&2; exit 1; }
      chown "$OWNER" "/out/$PRE.part"
      mv "/out/$PRE.part" "/out/$PRE"
    ' || fail "could not copy the live SQLite file aside — nothing was replaced"
  if [ -f "$BACKUP_DIR/$pre_name" ]; then
    pre_sqlite="$BACKUP_DIR/$pre_name$gpg_ext"
    encrypt_aside "$BACKUP_DIR/$pre_name" "$pre_sqlite" \
      || fail "could not encrypt the pre-restore copy — nothing was replaced"
    log "live SQLite file copied aside: $(basename "$pre_sqlite")"
  fi
fi
[ -n "$pre_db" ] || pre_db=${pre_sqlite:-"(none — the box had no Arctic data)"}

# empty_pg — drop and recreate the database, owned by its user. WITH (FORCE)
# ends any session still attached (app is stopped; a psql someone left open
# is not).
empty_pg() {
  $DOCKER exec -i "$pg" psql -X -q -v ON_ERROR_STOP=1 -U "$PG_USER" -d postgres \
    -c "DROP DATABASE IF EXISTS \"$PG_DB\" WITH (FORCE)" \
    -c "CREATE DATABASE \"$PG_DB\" OWNER \"$PG_USER\""
}

# ── 4. put the snapshot in ──────────────────────────────────────────────────
touched=yes
if [ "$kind" = pg ]; then
  log "replacing database $PG_DB with $base"
  empty_pg || fail "could not recreate database $PG_DB"
  $DOCKER exec -i "$pg" pg_restore -U "$PG_USER" -d "$PG_DB" --no-owner --exit-on-error < "$snap" \
    || fail "pg_restore of $base failed"
else
  # Owner read off the old file (or the volume root when there is none) and
  # put back on the new one: the app runs unprivileged and must be able to
  # open what a root one-off just wrote. No apk here — cp/mv/stat are busybox.
  log "replacing $DB_NAME in $DATA_VOLUME with $base"
  $DOCKER run --rm -v "$DATA_VOLUME:/data" -v "$work:/in:ro" -e DB_NAME="$DB_NAME" \
    -e SNAP="$(basename "$snap")" "$SQLITE_IMAGE" sh -c '
      set -eu
      d="/data/$DB_NAME"
      if [ -f "$d" ]; then o=$(stat -c %u:%g "$d"); else o=$(stat -c %u:%g /data); fi
      rm -f "$d-wal" "$d-shm"
      cp "/in/$SNAP" "$d.part"
      chown "$o" "$d.part"
      mv -f "$d.part" "$d"
    ' || fail "could not put the snapshot in place"
  # The app reads Postgres, and imports the file only into an empty database:
  # without this, it would boot on the data it had and ignore the restore.
  if [ -n "$pg" ]; then
    log "emptying database $PG_DB so the app imports the restored file on its next boot"
    empty_pg || fail "could not empty database $PG_DB"
  fi
fi

# ── 5. start ────────────────────────────────────────────────────────────────
log "docker compose start $APP_SERVICES"
# shellcheck disable=SC2086
$COMPOSE start $APP_SERVICES || fail "docker compose start $APP_SERVICES failed after the restore — check docker compose ps"

log "OK: restored $base — ${summary:-verified}. Previous data kept at $(basename "$pre_db")."
