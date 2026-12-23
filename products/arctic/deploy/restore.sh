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
#   <snapshot>  from deploy/backup.sh — a complete, self-contained database,
#               not a delta:
#                 recall-<stamp>.pgdump[.gpg]  pg_dump -Fc of the `db` service
#               A SQLite snapshot (recall-<stamp>.db[.gpg], from before the move
#               to Postgres) is refused: the importer that read it is gone.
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
#      holds Arctic's tables). Nothing is replaced before it exists. It is
#      itself a valid argument to this script, so an unwanted restore is one
#      command to undo. Retention never prunes them (backup.sh's glob is
#      `recall-*`).
#   4. put the snapshot in: drop and recreate the `arctic` database,
#      pg_restore into it (not `pg_restore --clean`, which leaves behind any
#      table the dump does not name — the updater's restore leg, for the same
#      reason).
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
on_exit() {
  local rc=$?
  [ -n "$work" ] && rm -rf "$work"
  if [ "$rc" -ne 0 ]; then
    if [ "$touched" = yes ]; then
      echo "$(date -Is) restore: the live database was REPLACED and app is STOPPED." >&2
      echo "$(date -Is) restore: the data as it was before this run: $pre_db" >&2
      echo "$(date -Is) restore: to go back: $0 $pre_db" >&2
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
      BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|BACKUP_RCLONE_REMOTE|BACKUP_KEEP_DAYS|BACKUP_ALERT_CMD|BACKUP_HEARTBEAT_CMD|STACK_NAME|BOX_POSTGRES)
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

# Only this product's artifacts: `recall-<stamp>.pgdump[.gpg]` from backup.sh,
# or `recall.pre-restore-<stamp>.pgdump[.gpg]` from a previous run of this script.
base=$(basename "$src")
case "$base" in
  recall[-.]*.pgdump|recall[-.]*.pgdump.gpg) ;;
  recall[-.]*.db|recall[-.]*.db.gpg) refuse "$base is a SQLite snapshot from before Arctic moved to Postgres, and nothing imports one any more. Restore it with a release that still has the importer, then update." ;;
  *) refuse "$base is not an Arctic snapshot — expected recall-<stamp>.pgdump[.gpg] (from deploy/backup.sh)" ;;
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
  if [ -n "${BOX_POSTGRES:-}" ]; then
    log "  database       Postgres: database $PG_DB on the box server $BOX_POSTGRES"
  else
    log "  database       Postgres: database $PG_DB in the $PG_SERVICE service of project $STACK"
  fi
  log "  1. decrypt into a private workdir; $(basename "$VERIFY") must pass it"
  if [ -n "${BOX_POSTGRES:-}" ]; then
    log "  2. stop: $APP_SERVICES ($BOX_POSTGRES must be running; it is never started here)"
  else
    log "  2. stop: $APP_SERVICES (start $PG_SERVICE if it is not running)"
  fi
  log "  3. copy the live data aside: backups/recall.pre-restore-$STAMP.pgdump$gpg_ext (when Postgres holds Arctic's tables)"
  log "  4. drop and recreate database $PG_DB, pg_restore the snapshot into it"
  log "  5. docker compose start $APP_SERVICES (the entrypoint migrates forward on boot)"
  log "dry-run: nothing was changed."
  exit 0
fi

# ── 1. decrypt, then restore-verify.sh on the decrypted file ────────────────
work=$(mktemp -d)
snap="$work/recall-$STAMP.pgdump"
case "$src" in
  *.gpg)
    printf '%s' "$PASSPHRASE" | gpg --batch --quiet --passphrase-fd 0 --decrypt -o "$snap" "$src" \
      || fail "decryption of $base failed (wrong passphrase or corrupt file)"
    ;;
  *) cp "$src" "$snap" ;;
esac
head -c5 "$snap" | grep -q '^PGDMP' || fail "$base is not a custom-format pg_dump (no PGDMP header)"
# The drill's own script on the decrypted copy — one set of checks, not two
# that drift. Its alert is silenced: a refused snapshot is this run's failure
# to report, once.
BACKUP_ALERT_CMD="" bash "$VERIFY" "$snap" > "$work/verify.log" 2>&1 \
  || { sed 's/^/    /' "$work/verify.log" | tail -12; fail "$base did not pass $(basename "$VERIFY") — nothing was touched"; }
summary=$(sed -n 's/.*OK: [^ ]* ([^)]*): \(.*\), restored in [0-9]*s\. Backup is restorable\./\1/p' "$work/verify.log" | tail -1)
log "verified $base: ${summary:-passed}"

mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
cd "$COMPOSE_DIR"

# ── 2. stop the one writer; the database stays up ───────────────────────────
log "stopping $APP_SERVICES"
# shellcheck disable=SC2086
$COMPOSE stop $APP_SERVICES || fail "could not stop $APP_SERVICES"
stopped=yes

# The db container, found by its compose labels (backup.sh does the same).
# On the box's one Postgres (BOX_POSTGRES) it is that server, by name, and is never started here.
pg_cid() {
  if [ -n "${BOX_POSTGRES:-}" ]; then
    $DOCKER ps -q --filter "name=^/${BOX_POSTGRES}\$" --filter status=running | head -1
  else
    $DOCKER ps -q --filter "label=com.docker.compose.project=$STACK" \
      --filter "label=com.docker.compose.service=$PG_SERVICE" --filter status=running | head -1
  fi
}
pg=$(pg_cid)
if [ -z "$pg" ] && [ -n "${BOX_POSTGRES:-}" ]; then
  fail "BOX_POSTGRES=$BOX_POSTGRES is not running: Arctic's database is on that server; nothing was replaced"
fi
if [ -z "$pg" ]; then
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
# Postgres, when it holds Arctic's tables: a restore replaces
# it. A database with no tables yet (a fresh install) has nothing in it to keep.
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

[ -n "$pre_db" ] || pre_db="(none — the box had no Arctic data)"

# empty_pg — drop and recreate the database, owned by its user. WITH (FORCE)
# ends any session still attached (app is stopped; a psql someone left open
# is not).
empty_pg() {
  if [ -n "${BOX_POSTGRES:-}" ]; then
    # On the box server an owner has no CREATEDB and no CONNECT on postgres, so the superuser does it over the
    # container's socket; the database is shut to the other tenants again and the extensions it had are put back.
    local exts e
    # shellcheck disable=SC2016
    exts=$($DOCKER exec -i "$pg" sh -c 'exec psql -X -U "$POSTGRES_USER" -d "$1" -tAc "SELECT quote_ident(extname) FROM pg_extension WHERE extname <> '"'"'plpgsql'"'"'"' sh "$PG_DB" 2>/dev/null || true)
    # shellcheck disable=SC2016
    $DOCKER exec -i "$pg" sh -c 'exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres "$@"' sh \
      -c "DROP DATABASE IF EXISTS \"$PG_DB\" WITH (FORCE)" \
      -c "CREATE DATABASE \"$PG_DB\" OWNER \"$PG_USER\"" \
      -c "REVOKE CONNECT, TEMPORARY ON DATABASE \"$PG_DB\" FROM PUBLIC" \
      -c "GRANT CONNECT ON DATABASE \"$PG_DB\" TO \"$PG_USER\"" || return 1
    for e in $exts; do
      # shellcheck disable=SC2016
      $DOCKER exec -i "$pg" sh -c 'exec psql -X -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "CREATE EXTENSION IF NOT EXISTS $2"' sh "$PG_DB" "$e" || return 1
    done
    return 0
  fi
  $DOCKER exec -i "$pg" psql -X -q -v ON_ERROR_STOP=1 -U "$PG_USER" -d postgres \
    -c "DROP DATABASE IF EXISTS \"$PG_DB\" WITH (FORCE)" \
    -c "CREATE DATABASE \"$PG_DB\" OWNER \"$PG_USER\""
}

# ── 4. put the snapshot in ──────────────────────────────────────────────────
touched=yes
log "replacing database $PG_DB with $base"
empty_pg || fail "could not recreate database $PG_DB"
if [ -n "${BOX_POSTGRES:-}" ]; then
  # The extension entries are the superuser's (made in empty_pg); the owner restores the rest.
  # shellcheck disable=SC2016
  $DOCKER exec -i "$pg" sh -c 'f=$(mktemp) && l=$(mktemp) || exit 1; trap "rm -f \"$f\" \"$l\"" EXIT; cat > "$f" &&
    pg_restore -l "$f" | grep -Ev "^[0-9]+; [0-9]+ [0-9]+ (EXTENSION|COMMENT - EXTENSION) " > "$l" &&
    exec pg_restore -U "$1" -d "$2" --no-owner --no-privileges --exit-on-error -L "$l" "$f"' sh "$PG_USER" "$PG_DB" < "$snap" \
    || fail "pg_restore of $base failed"
else
  $DOCKER exec -i "$pg" pg_restore -U "$PG_USER" -d "$PG_DB" --no-owner --exit-on-error < "$snap" \
    || fail "pg_restore of $base failed"
fi

# ── 5. start ────────────────────────────────────────────────────────────────
log "docker compose start $APP_SERVICES"
# shellcheck disable=SC2086
$COMPOSE start $APP_SERVICES || fail "docker compose start $APP_SERVICES failed after the restore — check docker compose ps"

log "OK: restored $base — ${summary:-verified}. Previous data kept at $(basename "$pre_db")."
