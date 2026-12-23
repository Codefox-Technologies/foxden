#!/usr/bin/env bash
# Restore Sechura Work from one of deploy/backup.sh's artifacts, the half of the
# backup design that `foxden restore` runs. The CLI verifies the archive with
# restore-verify.sh first, then hands the SAME path to this script and treats
# exit 0 as "the product now runs on this box with that data".
#
# The sibling of products/{crm,admin,recall}/deploy/restore.sh: one restore
# design across the fleet, the way backup.sh is. Read one and you have read
# them all; the Postgres three differ only in names and in which services
# hold a connection.
#
# Usage:
#   restore.sh <archive> [--dry-run]
#
#   <archive>   sechura-YYYYmmdd-HHMMSS.dump[.gpg], the database half of a
#               backup.sh run. Its uploads sibling
#               (sechura-data-<stamp>.tar[.gpg]) must sit beside it: a
#               dump alone restores rows that point at files which are not
#               there, which is why restore-verify.sh
#               refuses the same pair.
#   --dry-run   print the plan and exit 0 without running docker at all.
#
# Exit codes:
#   0  restored, and the LIVE database passes restore-verify.sh's own floors.
#   2  refused before anything was touched: no/unreadable archive, not this
#      product's artifact, no passphrase for a .gpg, no uploads sibling.
#   1  a step failed after that. The message names the step and, once the
#      live data has been replaced, the pre-restore copy to go back to.
#
# In order, and why in that order:
#   1. decrypt into a private workdir and check the headers: cheap refusals
#      first, and nothing on the box has changed if they fire.
#   2. stop every service holding a connection (app, worker). A DROP under
#      live connections either fails or strands a writer mid-transaction.
#      `db` stays up: pg_restore needs it.
#   3. copy the LIVE data aside, encrypted with the same passphrase:
#      backups/sechura.pre-restore-<stamp>.dump.gpg plus the uploads tar.
#      Nothing is dropped before both exist. The pair is itself a valid
#      argument to this script, so an unwanted restore is one command to undo.
#      Retention never prunes them (backup.sh's glob is `sechura-*`).
#   4. drop + recreate the database, make the four database roles if this box
#      has none yet, and pg_restore with --exit-on-error and the dump's
#      privileges, exactly what restore-verify.sh does into its throwaway
#      container.
#   5. replace the uploads volume's contents through a one-off app container
#      (it is a named volume, backup.sh's header says why not the host path).
#   6. `docker compose up -d`: migrate runs forward over the restored schema
#      (an older archive on a newer image is the normal case), then the rest.
#   7. read restore-verify.sh's floors (MIN_TABLES / MIN_MIGRATIONS /
#      MIN_USERS / MIN_UPLOAD_FILES) back off the LIVE stack, and refuse to
#      exit 0 below them.
set -euo pipefail
umask 077   # the decrypted dump holds the whole database in the clear.

# The install dir this script was staged into (deploy/ sits one level below
# the compose file), so the same file is right wherever it is staged, the
# fleet box's /opt/sechura or a `foxden init` install dir. An explicit
# COMPOSE_DIR in the environment still wins.
COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}

log()    { echo "$(date -Is) restore: $*"; }
notify() { [ -n "${BACKUP_ALERT_CMD:-}" ] && BACKUP_ALERT_MSG="$*" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true; }
# Two exits, two meanings: `refuse` fires before docker has been asked to do
# anything (2); `fail` after (1). `foxden restore` reports the code verbatim.
refuse() { echo "$(date -Is) restore: refusing: $*" >&2; exit 2; }
fail()   { echo "$(date -Is) restore: FATAL: $*" >&2; exit 1; }

work=""
stopped=no   # app services have been stopped
touched=no   # the live database has been dropped (the point of no return)
pre_db=""; pre_files=""
on_exit() {
  local rc=$?
  [ -n "$work" ] && rm -rf "$work"
  if [ "$rc" -ne 0 ]; then
    if [ "$touched" = yes ]; then
      echo "$(date -Is) restore: the live database was REPLACED and the app services are STOPPED." >&2
      echo "$(date -Is) restore: the data as it was before this run: $pre_db + $pre_files" >&2
      echo "$(date -Is) restore: to go back: $0 $pre_db" >&2
    elif [ "$stopped" = yes ]; then
      # Nothing in the live data changed, so the product goes straight back
      # up, a refused archive must not cost an outage.
      echo "$(date -Is) restore: the live data was not changed; starting the app services again." >&2
      # shellcheck disable=SC2086
      $COMPOSE up -d $APP_SERVICES >/dev/null 2>&1 || true
    fi
    echo "$(date -Is) restore: run FAILED (rc=$rc) on $(hostname)" >&2
    # A refusal (2) changed nothing and is the operator's own typo to fix; the
    # alert channel is for a restore that started and did not finish.
    if [ "$rc" -ne 2 ]; then notify "sechura restore FAILED rc=$rc host=$(hostname)"; fi
  fi
}
trap on_exit EXIT

# Same .env loader as backup.sh (a bare environment; real env wins), plus
# COMPOSE_FILE, the one key compose itself reads from .env, honoured here
# for the same reason (below).
load_backup_env() {
  local f="$COMPOSE_DIR/.env" k v
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    case "$k" in
      BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|BACKUP_RCLONE_REMOTE|BACKUP_KEEP_DAYS|BACKUP_ALERT_CMD|BACKUP_HEARTBEAT_CMD|COMPOSE_FILE)
        [ -n "${!k:-}" ] && continue
        v=${v%%$'\r'}
        v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
        v=${v#\"}; v=${v%\"}; v=${v#\'}; v=${v%\'}
        export "$k=$v" ;;
    esac
  done < "$f"
}
load_backup_env

DB_SERVICE=${DB_SERVICE:-db}
PGUSER=${PGUSER:-sechura}
PGDATABASE=${PGDATABASE:-sechura}
BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
# Which compose files created this stack, and therefore what `up -d` must
# be told, or it recreates every container against a different config.
# COMPOSE_FILE is compose's own variable (colon-separated, read from the
# environment or the project .env), so an installer that sets it is obeyed
# as-is; the deploy file alone is the default, and is what both the GitHub
# deploy and `foxden init` run this stack from.
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.deploy.yml}
compose_flags=""
IFS=: read -ra compose_files <<< "$COMPOSE_FILE"
for f in "${compose_files[@]}"; do compose_flags="$compose_flags -f $f"; done
APP_SERVICE=${APP_SERVICE:-app}
UPLOADS_PATH=${UPLOADS_PATH:-/data}
# Every service that opens a connection to the database. `migrate` is a
# one-shot that has already exited; `db` must stay up.
APP_SERVICES=${APP_SERVICES:-app worker}
# The same floors restore-verify.sh applies to its throwaway restore, applied
# here to the live one. Same names, same defaults, same override.
MIN_TABLES=${MIN_TABLES:-80}
MIN_MIGRATIONS=${MIN_MIGRATIONS:-30}
MIN_USERS=${MIN_USERS:-2}
MIN_UPLOAD_FILES=${MIN_UPLOAD_FILES:-0}

# The three seams, unquoted on purpose so the words split into argv, the
# same shape as backup.sh's BACKUP_DB_EXEC, so a self-test can point them at
# a throwaway container. FILES_RUN is a one-off container on the uploads
# volume rather than an exec into `app`, because the app is stopped while
# its files are replaced; `--entrypoint sh` so `-c` is the whole command.
COMPOSE=${RESTORE_COMPOSE:-docker compose$compose_flags}
DB_EXEC=${RESTORE_DB_EXEC:-$COMPOSE exec -T $DB_SERVICE}
FILES_RUN=${RESTORE_FILES_RUN:-$COMPOSE run --rm --no-deps -T -u root --entrypoint sh $APP_SERVICE}

# ── 0. the argument ─────────────────────────────────────────────────────────
src=""; dry_run=no
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=yes ;;
    --*)       refuse "unknown flag $arg (usage: restore.sh <archive> [--dry-run])" ;;
    *)         [ -z "$src" ] || refuse "one archive at a time (got '$src' and '$arg')"; src=$arg ;;
  esac
done
[ -n "$src" ] || refuse "no archive given (usage: restore.sh <archive> [--dry-run])"
[ -e "$src" ] || refuse "archive not found: $src"
{ [ -f "$src" ] && [ -r "$src" ]; } || refuse "archive is not a readable file: $src"
[ -s "$src" ] || refuse "archive is empty: $src"

# Only this product's artifacts: `sechura-<stamp>.dump[.gpg]` from
# backup.sh, or `sechura.pre-restore-<stamp>.dump[.gpg]` from a previous
# run of this script. A CRM or Admin dump would pg_restore without
# complaint and leave Sechura running on somebody else's rows.
base=$(basename "$src")
case "$base" in
  sechura[-.]*.dump|sechura[-.]*.dump.gpg) ;;
  *) refuse "$base is not a Sechura archive: expected sechura-<stamp>.dump[.gpg] (from deploy/backup.sh)" ;;
esac

# The uploads sibling from the same run: the same stem with `sechura-`
# swapped for `sechura-data-` and `.dump` for `.tar`, encrypted or
# not. Required, for the reason in the header.
stem=${base#sechura}; stem=${stem%.gpg}; stem=${stem%.dump}
srcdir=$(cd "$(dirname "$src")" && pwd)
uploads=""
for cand in "$srcdir/sechura-data$stem.tar.gpg" "$srcdir/sechura-data$stem.tar"; do
  [ -f "$cand" ] && { uploads="$cand"; break; }
done
[ -n "$uploads" ] || refuse "no uploads archive beside $base (expected sechura-data$stem.tar[.gpg]): a restore from the dump alone would lose every file on every record"
[ -r "$uploads" ] || refuse "uploads archive is not readable: $uploads"

# The passphrase: needed to open a .gpg, and used to encrypt the pre-restore
# copy either way. Same fail-closed rule as backup.sh, a plaintext copy of
# the live database is written only when BACKUP_ALLOW_PLAINTEXT=1 says so.
PASSPHRASE=""
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ]; then
  PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE")
elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  PASSPHRASE=$BACKUP_PASSPHRASE
fi
case "$src$uploads" in
  *.gpg*) [ -n "$PASSPHRASE" ] || refuse "encrypted archive but no BACKUP_PASSPHRASE[_FILE] to decrypt it (put the passphrase the archive was made with in $COMPOSE_DIR/.env first)" ;;
esac
if [ -z "$PASSPHRASE" ] && [ "${BACKUP_ALLOW_PLAINTEXT:-0}" != "1" ]; then
  refuse "no BACKUP_PASSPHRASE_FILE or BACKUP_PASSPHRASE is set: the pre-restore copy of the live database would be written unencrypted (set BACKUP_ALLOW_PLAINTEXT=1 if that is really what you want)"
fi

for f in "${compose_files[@]}"; do
  [ -f "$COMPOSE_DIR/$f" ] || refuse "$COMPOSE_DIR/$f not found: is $COMPOSE_DIR the install dir?"
done

STAMP=$(date +%Y%m%d-%H%M%S)
pre_db="$BACKUP_DIR/sechura.pre-restore-$STAMP.dump"
pre_files="$BACKUP_DIR/sechura-data.pre-restore-$STAMP.tar"
if [ -n "$PASSPHRASE" ]; then pre_db="$pre_db.gpg"; pre_files="$pre_files.gpg"; fi

if [ "$dry_run" = yes ]; then
  log "dry-run: plan for restoring $base into $COMPOSE_DIR (nothing will be run)"
  log "  archive        $src"
  log "  uploads        $uploads"
  log "  database       $PGDATABASE (user $PGUSER, service $DB_SERVICE, $COMPOSE_FILE)"
  log "  1. decrypt both artifacts into a private workdir and check the headers"
  log "  2. stop: $APP_SERVICES"
  log "  3. copy the live data aside: $pre_db + $pre_files"
  log "  4. drop + recreate $PGDATABASE, pg_restore --exit-on-error"
  log "  5. replace $UPLOADS_PATH in the uploads volume from the tar"
  log "  6. docker compose$compose_flags up -d (migrate runs forward, then the rest)"
  log "  7. require >= $MIN_TABLES tables, >= $MIN_MIGRATIONS migrations, >= $MIN_USERS users, >= $MIN_UPLOAD_FILES files on the live stack"
  log "dry-run: nothing was changed."
  exit 0
fi

# ── 1. decrypt + header-check (nothing on the box changes yet) ──────────────
work=$(mktemp -d)
decrypt() {   # <artifact> <plaintext-out>
  case "$1" in
    *.gpg)
      printf '%s' "$PASSPHRASE" | gpg --batch --quiet --passphrase-fd 0 --decrypt -o "$2" "$1" \
        || fail "decryption of $(basename "$1") failed (wrong passphrase or corrupt file)"
      ;;
    *) cp "$1" "$2" ;;
  esac
}
dump="$work/restore.dump"; tarball="$work/uploads.tar"
decrypt "$src" "$dump"
decrypt "$uploads" "$tarball"
head -c5 "$dump" | grep -q '^PGDMP' || fail "$(basename "$src") is not a custom-format pg_dump archive (no PGDMP header)"
tar -tf "$tarball" > "$work/uploads.list" 2>/dev/null || fail "$(basename "$uploads") is not a readable tar (truncated or an error body)"
files_in_tar=$(grep -cv '/$' "$work/uploads.list" || true)
log "opened $base ($(du -h "$dump" | cut -f1)) + $(basename "$uploads") ($files_in_tar files)"

mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
cd "$COMPOSE_DIR"

# ── 2. stop the writers; make sure the database server is up ───────────────
log "stopping $APP_SERVICES"
# shellcheck disable=SC2086
$COMPOSE stop $APP_SERVICES || fail "could not stop the app services"
stopped=yes
# shellcheck disable=SC2086
$COMPOSE up -d $DB_SERVICE || fail "could not start the $DB_SERVICE service"
ready=""
# `postgres`, not $PGDATABASE: on a fresh box the target may not exist yet,
# and a real query rather than pg_isready, restore-verify.sh says why.
for _ in $(seq 1 60); do
  # shellcheck disable=SC2086
  if $DB_EXEC psql -U "$PGUSER" -d postgres -tAc 'select 1' >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[ -n "$ready" ] || fail "the $DB_SERVICE service never became ready"

# ── 3. the live data, copied aside before anything is dropped ──────────────
encrypt() {   # <plaintext>, in place, to <plaintext>.gpg; a no-op without a passphrase
  local plain=$1
  [ -n "$PASSPHRASE" ] || return 0
  printf '%s' "$PASSPHRASE" | gpg --batch --quiet --yes \
    --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$plain.gpg.part" "$plain" \
    || { rm -f "$plain.gpg.part"; return 1; }
  mv -f "$plain.gpg.part" "$plain.gpg" || return 1
  shred -u "$plain" 2>/dev/null || rm -f "$plain"
}
raw_pre_db=${pre_db%.gpg}; raw_pre_files=${pre_files%.gpg}
# shellcheck disable=SC2086
$DB_EXEC pg_dump -U "$PGUSER" --format=custom "$PGDATABASE" > "$raw_pre_db" \
  || fail "could not copy the live database aside (pg_dump failed): nothing was dropped"
head -c5 "$raw_pre_db" | grep -q '^PGDMP' || fail "the pre-restore copy is not a valid dump: nothing was dropped"
# shellcheck disable=SC2086,SC2016  # $1 expands in the container's shell, on purpose.
$FILES_RUN -c 'tar -cf - -C "$1" .' sh "$UPLOADS_PATH" > "$raw_pre_files" \
  || fail "could not copy the live uploads aside: nothing was dropped"
tar -tf "$raw_pre_files" >/dev/null 2>&1 || fail "the pre-restore uploads copy is not a readable tar: nothing was dropped"
encrypt "$raw_pre_db"    || fail "could not encrypt the pre-restore database copy: nothing was dropped"
encrypt "$raw_pre_files" || fail "could not encrypt the pre-restore uploads copy: nothing was dropped"
log "live data copied aside: $(basename "$pre_db") + $(basename "$pre_files")"

# ── 4. the database ─────────────────────────────────────────────────────────
touched=yes
log "dropping and recreating $PGDATABASE"
# shellcheck disable=SC2086
$DB_EXEC psql -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS \"$PGDATABASE\" WITH (FORCE);" \
  -c "CREATE DATABASE \"$PGDATABASE\" OWNER \"$PGUSER\";" >/dev/null \
  || fail "drop/recreate of $PGDATABASE failed"
# The roles (PRD §6.10) are cluster-wide, so on this box they normally exist;
# on a new box they don't until migrate first runs. The schema names them (the
# policies are `TO wl_app`) and its privileges are what let the app and the
# portal in, so they are made first (NOLOGIN; migrate sets the passwords at
# step 6) and the dump's privileges are restored, not dropped (restore-verify.sh
# does the same). roles.sql then hands everything --no-owner left to the
# superuser over to wl_owner, on migrate.
# shellcheck disable=SC2086
$DB_EXEC psql -U "$PGUSER" -d "$PGDATABASE" -v ON_ERROR_STOP=1 >/dev/null <<'SQL' || fail "could not make the database roles"
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wl_owner') THEN CREATE ROLE wl_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wl_ddl') THEN CREATE ROLE wl_ddl NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wl_app') THEN CREATE ROLE wl_app NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wl_portal') THEN CREATE ROLE wl_portal NOLOGIN; END IF;
END $$;
SQL
log "pg_restore $base"
# shellcheck disable=SC2086
if ! $DB_EXEC pg_restore -U "$PGUSER" -d "$PGDATABASE" \
      --no-owner --exit-on-error < "$dump" 2>"$work/restore.err"; then
  log "pg_restore errors:"; sed 's/^/    /' "$work/restore.err" | head -20
  fail "pg_restore did not complete: the database is partially restored"
fi

# ── 5. the uploaded files ───────────────────────────────────────────────────
# Owner read off the mount point before the sweep, put back after the untar:
# the volume was chowned to the image's unprivileged user on first start and
# the app must still be able to write what a root one-off just unpacked.
log "replacing $UPLOADS_PATH from $(basename "$uploads")"
# shellcheck disable=SC2086,SC2016  # $1 expands in the container's shell, on purpose.
$FILES_RUN -c 'set -e; d=$1; o=$(stat -c %u:%g "$d"); find "$d" -mindepth 1 -delete; tar -xf - -C "$d"; chown -R "$o" "$d"' sh "$UPLOADS_PATH" < "$tarball" \
  || fail "unpacking the uploads archive into the volume failed"

# ── 6. up ───────────────────────────────────────────────────────────────────
log "docker compose$compose_flags up -d"
$COMPOSE up -d || fail "docker compose up -d failed after the restore: check docker compose ps"

# ── 7. restore-verify.sh's floors, on the live stack ────────────────────────
# shellcheck disable=SC2086
q() { $DB_EXEC psql -U "$PGUSER" -d "$PGDATABASE" -tAc "$1"; }
tables=$(q "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'") || fail "cannot query the restored database"
migrations=$(q "SELECT count(*) FROM schema_migrations" 2>/dev/null) || fail "schema_migrations missing: the restore did not produce a migrated schema"
users=$(q "SELECT count(*) FROM principal" 2>/dev/null) || fail "principal table missing, restore incomplete"
# shellcheck disable=SC2086,SC2016  # $1 expands in the container's shell, on purpose.
files=$($FILES_RUN -c 'find "$1" -type f | wc -l' sh "$UPLOADS_PATH" | tr -d '[:space:]') || fail "cannot count the restored uploads"

[ "${tables:-0}"     -ge "$MIN_TABLES" ]       || fail "only ${tables:-0} tables (< $MIN_TABLES): the restore is incomplete or the wrong database"
[ "${migrations:-0}" -ge "$MIN_MIGRATIONS" ]   || fail "schema_migrations has ${migrations:-0} rows (< $MIN_MIGRATIONS): schema not fully applied"
[ "${users:-0}"      -ge "$MIN_USERS" ]        || fail "principal has ${users:-0} rows (< $MIN_USERS): data did not restore"
[ "${files:-0}"      -ge "$MIN_UPLOAD_FILES" ] || fail "uploads holds ${files:-0} files (< $MIN_UPLOAD_FILES)"

log "OK: restored $base: $tables tables, $migrations migrations applied, $users users, $files uploaded files. Previous data kept at $(basename "$pre_db") + $(basename "$pre_files")."
