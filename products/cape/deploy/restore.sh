#!/usr/bin/env bash
# Restore Cape Calls from one of deploy/backup.sh's database dumps, and the
# recordings those rows point at from CAPE_RECORDINGS_REMOTE: the half of the
# backup design that `foxden restore` runs. The CLI verifies the archive with
# restore-verify.sh first, then hands the SAME path to this script (as
# `restore.sh <archive>`, COMPOSE_DIR set to the install dir) and treats exit 0
# as "Cape now runs on this box with that data".
#
# The sibling of products/{crm,pampas}/deploy/restore.sh: the same argument
# contract, exit codes, pre-restore copy and floors. Where Cape differs:
#   - the files are not a tar beside the dump. backup.sh copies recordings and
#     uploads file by file to an rclone crypt remote that never deletes, so
#     this copies back only the files the RESTORED rows reference (every
#     non-null `storage_key`), with --ignore-existing: a file already on the
#     volume is never overwritten, nothing on the volume is ever deleted, and a
#     recording retention removed is not brought back from the remote. That is
#     why there is no pre-restore copy of the volume: nothing on it changes.
#   - the runtime login. Roles are not in a -Fc dump and the restore is
#     --no-privileges (on a new box `cape_app` does not exist yet, and a GRANT
#     to it would stop --exit-on-error), so cape_app and every grant come from
#     the `migrate` service AFTER pg_restore (scripts/db-migrate.mjs ->
#     runtime-role.mjs), and are checked before this exits 0.
#
# Usage:
#   restore.sh <archive> [--dry-run]
#
#   <archive>   cape-YYYYmmdd-HHMMSS.dump.gpg from backup.sh (or a hand-decrypted
#               .dump), or cape.pre-restore-<stamp>.dump.gpg from an earlier
#               run of this script. `foxden restore --from-remote` pulls an
#               off-box dump into backups/ first; this takes the path it gives.
#   --dry-run   print the plan and exit 0 without running docker or rclone.
#
# Exit codes:
#   0  restored: the LIVE database passes restore-verify.sh's floors, cape_app
#      can read and cannot TRUNCATE, and the stack is up.
#   2  refused before anything was touched: no/unreadable archive, not Cape's,
#      no passphrase, no compose file, recordings volume not mounted.
#   1  a step failed after that. The message names the step and — once the
#      live database has been replaced — the pre-restore copy to go back to.
#
# In order:
#   1. decrypt into a private workdir and check the PGDMP header.
#   2. stop app and engine (every writer; the engine's lease session too).
#      `db` stays up, the updater is left alone (foxden restore refuses while
#      an update is in flight).
#   3. copy the LIVE database aside, encrypted:
#      backups/cape.pre-restore-<stamp>.dump.gpg. backup.sh's retention glob
#      (cape-*) and restore-verify.sh's newest-dump glob never pick it up.
#   4. drop + recreate `cape`, pg_restore --no-owner --no-privileges
#      --exit-on-error, as restore-verify.sh does into its throwaway.
#   5. recordings: with CAPE_RECORDINGS_REMOTE and CAPE_DATA_DIR set, rclone
#      the referenced files back (see above), chowned to the volume's owner.
#      Otherwise the log says they were not restored, and why.
#   6. `docker compose run migrate`: forward over the restored schema, then
#      cape_app made (or narrowed back) with its grants. Then `up -d`.
#   7. the floors (MIN_MIGRATIONS, the engine's tables) and cape_app's grants,
#      read off the LIVE database.
#
# What it does not do: re-key secrets or repoint the carrier's webhooks
# (foxden restore does the first and lists the second), restore files no row
# references, or restore a volume backup.sh never copied (CAPE_DATA_DIR unset).
set -euo pipefail
umask 077   # the decrypted dump holds the whole database in the clear.

COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}

log()    { echo "$(date -Is) restore: $*"; }
notify() { if [ -n "${BACKUP_ALERT_CMD:-}" ]; then BACKUP_ALERT_MSG="$*" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true; fi; }
# `refuse` fires before docker has been asked to do anything (2); `fail` after (1).
refuse() { echo "$(date -Is) restore: refusing: $*" >&2; exit 2; }
fail()   { echo "$(date -Is) restore: FATAL: $*" >&2; exit 1; }

work=""
stopped=no   # app and engine have been stopped
touched=no   # the live database has been dropped (the point of no return)
up=no        # the stack is back up on the restored database
pre_db=""
# shellcheck disable=SC2317,SC2329  # invoked by the EXIT trap
on_exit() {
  local rc=$?
  [ -n "$work" ] && rm -rf "$work"
  if [ "$rc" -ne 0 ]; then
    if [ "$up" = yes ]; then
      echo "$(date -Is) restore: the database WAS restored and the stack is up; the step above did not finish." >&2
    elif [ "$touched" = yes ]; then
      echo "$(date -Is) restore: the live database was REPLACED and app and engine are STOPPED." >&2
      echo "$(date -Is) restore: the database as it was before this run: $pre_db" >&2
      if [ -f "$pre_db" ]; then echo "$(date -Is) restore: to go back: $0 $pre_db" >&2; fi
    elif [ "$stopped" = yes ]; then
      echo "$(date -Is) restore: the live data was not changed; starting app and engine again." >&2
      # shellcheck disable=SC2086
      $COMPOSE up -d $APP_SERVICES >/dev/null 2>&1 || true
    fi
    echo "$(date -Is) restore: run FAILED (rc=$rc) on $(hostname)" >&2
    if [ "$rc" -ne 2 ]; then notify "cape restore FAILED rc=$rc host=$(hostname)"; fi
  fi
}
trap on_exit EXIT

# backup.sh's .env loader (parsed, never executed; the real environment wins),
# plus COMPOSE_FILE and restore-verify.sh's MIN_MIGRATIONS floor.
load_env() {
  local f="$COMPOSE_DIR/.env" k v
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    case "$k" in
      BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|BACKUP_ALERT_CMD|CAPE_RECORDINGS_REMOTE|CAPE_DATA_DIR|COMPOSE_FILE|MIN_MIGRATIONS|BOX_POSTGRES)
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

DB_SERVICE=db PGUSER=cape PGDATABASE=cape
BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.deploy.yml}
compose_flags=""
IFS=: read -ra compose_files <<< "$COMPOSE_FILE"
for f in "${compose_files[@]}"; do compose_flags="$compose_flags -f $f"; done
# Every service that holds a connection. `migrate` is a one-shot; `db` stays up.
APP_SERVICES="app engine"
MIN_MIGRATIONS=${MIN_MIGRATIONS:-70}   # restore-verify.sh's floor
# Seams, unquoted on purpose so the words split into argv (backup.sh's
# BACKUP_DB_EXEC shape), so a test can point them at a throwaway container.
COMPOSE=${RESTORE_COMPOSE:-docker compose$compose_flags}
if [ -n "${BOX_POSTGRES:-}" ]; then
  DB_EXEC=${RESTORE_DB_EXEC:-docker exec -i $BOX_POSTGRES}
else
  DB_EXEC=${RESTORE_DB_EXEC:-$COMPOSE exec -T $DB_SERVICE}
fi
# The login that may drop and create this database: on its own server the owner (that server's superuser); on the box
# server its superuser, over the container's socket, since an owner there has no CREATEDB and no CONNECT on postgres.
admin_psql() {
  # shellcheck disable=SC2086,SC2016
  if [ -n "${BOX_POSTGRES:-}" ]; then $DB_EXEC sh -c 'exec psql -U "$POSTGRES_USER" "$@"' sh "$@"
  else $DB_EXEC psql -U "$PGUSER" "$@"; fi
}

# ── 0. the argument, and every refusal that needs no docker ─────────────────
# A product the suite container runs (packages/suite/box/adopt.sh parks its updater row) has no app container to
# stop: the suite would keep writing while the database is replaced, and `up -d` would start a second copy beside it.
if grep -qsxF "UPDATER_STACK_DIR=$COMPOSE_DIR" "${SUITE_DIR:-/opt/foxden-suite}"/parked-updater-rows/*.env; then
  refuse "this product runs in the suite container, which this script cannot stop: run ${SUITE_DIR:-/opt/foxden-suite}/adopt.sh back (every product leaves it), restore, then adopt.sh env and adopt.sh move <image>"
fi
src=""; dry_run=no
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=yes ;;
    -*)        refuse "unknown flag $arg (usage: restore.sh <archive> [--dry-run])" ;;
    *)         [ -z "$src" ] || refuse "one archive at a time (got '$src' and '$arg')"; src=$arg ;;
  esac
done
[ -n "$src" ] || refuse "no archive given (usage: restore.sh <archive> [--dry-run])"
[ -e "$src" ] || refuse "archive not found: $src"
{ [ -f "$src" ] && [ -r "$src" ]; } || refuse "archive is not a readable file: $src"
[ -s "$src" ] || refuse "archive is empty: $src"
base=$(basename "$src")
case "$base" in
  cape[-.]*.dump|cape[-.]*.dump.gpg) ;;
  *) refuse "$base is not a Cape archive — expected cape-<stamp>.dump.gpg (from deploy/backup.sh)" ;;
esac

# backup.sh never writes an unencrypted dump, so neither does this: the
# passphrase opens the archive and encrypts the pre-restore copy.
PASSPHRASE=""
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ]; then
  PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE")
elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  PASSPHRASE=$BACKUP_PASSPHRASE
fi
[ -n "$PASSPHRASE" ] || refuse "BACKUP_PASSPHRASE_FILE (${BACKUP_PASSPHRASE_FILE:-not set in $COMPOSE_DIR/.env}) is missing or empty — put the passphrase the archive was made with in place first"

for f in "${compose_files[@]}"; do
  [ -f "$COMPOSE_DIR/$f" ] || refuse "$COMPOSE_DIR/$f not found — is $COMPOSE_DIR the install dir?"
done

# Recordings: decided here so a volume that is not mounted refuses before
# anything stops (rclone into a bare mountpoint fills the root disk).
recordings=yes; recordings_why=""
if [ -z "${CAPE_RECORDINGS_REMOTE:-}" ]; then
  recordings=no; recordings_why="CAPE_RECORDINGS_REMOTE is unset, so backup.sh never copied them off a box; whatever is on this box's volume is left as it is"
elif [ -z "${CAPE_DATA_DIR:-}" ]; then
  recordings=no; recordings_why="CAPE_DATA_DIR is unset (the cape-data named volume), which backup.sh does not copy either; set CAPE_DATA_DIR to the mounted recordings disk and rerun to fetch them"
else
  [ -f "$CAPE_DATA_DIR/.cape-volume" ] || refuse "$CAPE_DATA_DIR/.cape-volume is missing — the recordings volume is not mounted (deploy/preflight.sh says how to provision it)"
  command -v rclone >/dev/null || refuse "rclone is not installed, and CAPE_RECORDINGS_REMOTE is where the recordings are"
fi

STAMP=$(date +%Y%m%d-%H%M%S)
pre_db="$BACKUP_DIR/cape.pre-restore-$STAMP.dump.gpg"

if [ "$dry_run" = yes ]; then
  log "dry-run: plan for restoring $base into $COMPOSE_DIR (nothing will be run)"
  log "  archive        $src"
  if [ -n "${BOX_POSTGRES:-}" ]; then
    log "  database       $PGDATABASE (owner $PGUSER, on the box server $BOX_POSTGRES, $COMPOSE_FILE)"
  else
    log "  database       $PGDATABASE (user $PGUSER, service $DB_SERVICE, $COMPOSE_FILE)"
  fi
  log "  1. decrypt into a private workdir and check the header"
  log "  2. stop: $APP_SERVICES"
  log "  3. copy the live database aside: $pre_db"
  log "  4. drop + recreate $PGDATABASE, pg_restore --no-owner --no-privileges --exit-on-error"
  if [ "$recordings" = yes ]; then
    log "  5. copy every referenced storage_key from $CAPE_RECORDINGS_REMOTE to $CAPE_DATA_DIR (--ignore-existing; nothing deleted)"
  else
    log "  5. recordings NOT restored: $recordings_why"
  fi
  log "  6. docker compose$compose_flags run migrate (cape_app + grants), then up -d"
  log "  7. require >= $MIN_MIGRATIONS migrations, the engine's tables, cape_app reads and cannot TRUNCATE"
  log "dry-run: nothing was changed."
  exit 0
fi

# ── 1. decrypt + header check (nothing on the box changes yet) ──────────────
work=$(mktemp -d)
dump="$work/restore.dump"
case "$src" in
  *.gpg) printf '%s' "$PASSPHRASE" | gpg --batch --quiet --passphrase-fd 0 --decrypt -o "$dump" "$src" \
           || fail "decryption of $base failed (wrong passphrase or corrupt file)" ;;
  *)     cp "$src" "$dump" ;;
esac
head -c5 "$dump" | grep -q '^PGDMP' || fail "$base is not a custom-format pg_dump archive (no PGDMP header)"
log "opened $base ($(du -h "$dump" | cut -f1))"

mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
cd "$COMPOSE_DIR"

# ── 2. stop the writers; make sure the database server is up ───────────────
log "stopping $APP_SERVICES"
# shellcheck disable=SC2086
$COMPOSE stop $APP_SERVICES || fail "could not stop $APP_SERVICES"
stopped=yes
if [ -z "${BOX_POSTGRES:-}" ]; then
  $COMPOSE up -d "$DB_SERVICE" || fail "could not start the $DB_SERVICE service"
fi
ready=""
for _ in $(seq 1 60); do
  # `postgres`, not cape: on a fresh box the target may not exist yet.
  if admin_psql -d postgres -tAc 'select 1' >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[ -n "$ready" ] || fail "the $DB_SERVICE service never became ready"

# ── 3. the live database, copied aside before anything is dropped ──────────
q() { $DB_EXEC psql -U "$PGUSER" -d "$PGDATABASE" -tAc "$1"; }
if [ "$(q "select 1" 2>/dev/null || true)" = 1 ]; then
  raw_pre="$work/pre-restore.dump"
  $DB_EXEC pg_dump -U "$PGUSER" --format=custom "$PGDATABASE" > "$raw_pre" \
    || fail "could not copy the live database aside (pg_dump failed) — nothing was dropped"
  head -c5 "$raw_pre" | grep -q '^PGDMP' || fail "the pre-restore copy is not a valid dump — nothing was dropped"
  printf '%s' "$PASSPHRASE" | gpg --batch --quiet --yes --passphrase-fd 0 --cipher-algo AES256 \
      --symmetric -o "$pre_db.part" "$raw_pre" \
    || { rm -f "$pre_db.part"; fail "could not encrypt the pre-restore copy — nothing was dropped"; }
  mv -f "$pre_db.part" "$pre_db" || fail "could not move the pre-restore copy into place — nothing was dropped"
  log "live database copied aside: $(basename "$pre_db")"
else
  pre_db="(none: there was no $PGDATABASE database on this box)"
  log "no live $PGDATABASE database to copy aside (a new box)"
fi

# ── 4. the database ─────────────────────────────────────────────────────────
touched=yes
log "dropping and recreating $PGDATABASE"
box_exts=""
if [ -n "${BOX_POSTGRES:-}" ]; then
  box_exts=$(admin_psql -d "$PGDATABASE" -tAc "SELECT quote_ident(extname) FROM pg_extension WHERE extname <> 'plpgsql'" 2>/dev/null || true)
fi
admin_psql -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS \"$PGDATABASE\" WITH (FORCE);" \
  -c "CREATE DATABASE \"$PGDATABASE\" OWNER \"$PGUSER\";" >/dev/null \
  || fail "drop/recreate of $PGDATABASE failed"
if [ -n "${BOX_POSTGRES:-}" ]; then
  # Shut to the other tenants again, and the extensions it had put back by the superuser (pgvector is untrusted).
  admin_psql -d postgres -v ON_ERROR_STOP=1 -c "REVOKE CONNECT, TEMPORARY ON DATABASE \"$PGDATABASE\" FROM PUBLIC;" -c "GRANT CONNECT ON DATABASE \"$PGDATABASE\" TO \"$PGUSER\";" >/dev/null \
    || fail "could not shut $PGDATABASE to PUBLIC"
  for e in $box_exts; do
    admin_psql -d "$PGDATABASE" -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS $e;" >/dev/null || fail "could not recreate extension $e"
  done
fi
log "pg_restore $base"
if [ -n "${BOX_POSTGRES:-}" ]; then
  # The extension entries are the superuser's (made just above); the owner restores the rest.
  # shellcheck disable=SC2016
  restore_cmd() { $DB_EXEC sh -c 'f=$(mktemp) && l=$(mktemp) || exit 1; trap "rm -f \"$f\" \"$l\"" EXIT; cat > "$f" &&
    pg_restore -l "$f" | grep -Ev "^[0-9]+; [0-9]+ [0-9]+ (EXTENSION|COMMENT - EXTENSION) " > "$l" &&
    exec pg_restore -U "$1" -d "$2" --no-owner --no-privileges --exit-on-error -L "$l" "$f"' sh "$PGUSER" "$PGDATABASE"; }
else
  restore_cmd() { $DB_EXEC pg_restore -U "$PGUSER" -d "$PGDATABASE" --no-owner --no-privileges --exit-on-error; }
fi
if ! restore_cmd < "$dump" 2>"$work/restore.err"; then
  log "pg_restore errors:"; sed 's/^/    /' "$work/restore.err" | head -20
  fail "pg_restore did not complete — the database is partially restored"
fi

# ── 5. the recordings the restored rows reference ──────────────────────────
recordings_note="recordings NOT restored: $recordings_why"
if [ "$recordings" = yes ]; then
  # Every non-null storage_key, in every table that has one (recordings, prompt
  # audio, uploads): \gexec runs one SELECT per such column.
  $DB_EXEC psql -U "$PGUSER" -d "$PGDATABASE" -tA -v ON_ERROR_STOP=1 > "$work/keys.all" <<'SQL' \
    || fail "could not list the storage keys the restored database references"
SELECT format('SELECT %I FROM public.%I WHERE %I IS NOT NULL', c.column_name, c.table_name, c.column_name)
  FROM information_schema.columns c
  JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
 WHERE c.table_schema = 'public' AND c.column_name = 'storage_key' AND t.table_type = 'BASE TABLE'
\gexec
SQL
  # restore-verify.sh's rule: a key that escapes the volume is never followed.
  grep -v -e '^$' -e '^/' -e '\.\.' "$work/keys.all" | sort -u > "$work/keys" || true
  wanted=$(wc -l < "$work/keys"); escaped=$(grep -c -e '^/' -e '\.\.' "$work/keys.all" || true)
  [ "$escaped" -eq 0 ] || log "WARNING: skipped $escaped storage keys that escape the volume (a leading / or ..)"
  log "copying $wanted referenced files from $CAPE_RECORDINGS_REMOTE to $CAPE_DATA_DIR (existing files kept, nothing deleted)"
  rclone copy "$CAPE_RECORDINGS_REMOTE" "$CAPE_DATA_DIR" --files-from-raw "$work/keys" \
      --ignore-existing --no-traverse --stats-one-line --stats 0 \
    || fail "rclone copy from $CAPE_RECORDINGS_REMOTE failed — the database is restored; rerun this to fetch the recordings"
  # The engine runs as the volume's owner (uid 10420, deploy/preflight.sh);
  # rclone ran as whoever runs this.
  chown -R "$(stat -c %u:%g "$CAPE_DATA_DIR")" "$CAPE_DATA_DIR" || fail "could not give the restored files to the volume's owner"
  missing=0
  while IFS= read -r key; do [ -f "$CAPE_DATA_DIR/$key" ] || missing=$((missing + 1)); done < "$work/keys"
  recordings_note="$((wanted - missing)) of $wanted referenced files on the volume (from $CAPE_RECORDINGS_REMOTE)"
  [ "$missing" -eq 0 ] || log "WARNING: $missing referenced files are on neither the volume nor $CAPE_RECORDINGS_REMOTE"
fi
log "$recordings_note"

# ── 6. migrate (and cape_app), then the stack ───────────────────────────────
log "migrate: forward over the restored schema, then cape_app and its grants"
$COMPOSE run --rm -T --no-deps migrate || fail "migrate failed on the restored database (it also makes cape_app)"
log "docker compose$compose_flags up -d"
$COMPOSE up -d || fail "docker compose up -d failed after the restore — check docker compose ps"
up=yes

# ── 7. the floors and the runtime login, on the live database ──────────────
migrations=$(q "SELECT count(*) FROM schema_migrations" 2>/dev/null) || fail "schema_migrations missing — not a migrated Cape database"
[ "${migrations:-0}" -ge "$MIN_MIGRATIONS" ] || fail "schema_migrations has ${migrations:-0} rows (< $MIN_MIGRATIONS)"
for t in interactions recording_segments engine_leases executor_leases users; do
  [ "$(q "SELECT to_regclass('public.$t') IS NOT NULL")" = t ] || fail "table $t is missing from the restore"
done
calls=$(q "SELECT count(*) FROM interactions")
grants=$(q "SELECT (SELECT rolcanlogin FROM pg_roles WHERE rolname = 'cape_app')
  AND has_database_privilege('cape_app', current_database(), 'CONNECT')
  AND has_table_privilege('cape_app', 'interactions', 'SELECT')
  AND NOT has_table_privilege('cape_app', 'engine_leases', 'TRUNCATE')" 2>/dev/null || true)
[ "$grants" = t ] || fail "cape_app is missing or wrongly granted after migrate — app and engine cannot run as it"

log "OK: restored $base — $migrations migrations, $calls calls, cape_app reads and cannot TRUNCATE; $recordings_note. Previous database kept at $(basename "$pre_db")."
