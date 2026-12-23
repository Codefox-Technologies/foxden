#!/usr/bin/env bash
# Restore Library from one of deploy/backup.sh's backups: the database and the file store together
# (design §15.3), the half of the backup design `foxden restore` runs.
#
# Usage:
#   restore.sh <library-<stamp>.dump.gpg> [--dry-run]
#
# Exit codes: 0 restored; 2 refused before anything was touched (no such backup, no passphrase, or a
# copy that does not hold every file the dump refers to); 1 a step failed after that, and the message
# names the pre-restore copy of the live database to go back to.
#
# In order, and why in that order:
#   0. when LIBRARY_FILES_REMOTE is set (the off-site copy backup.sh pushes), fetch what the local copy lacks
#      into BACKUP_DIR/files with `rclone copy --ignore-existing`, so a new server needs no hand copy. It
#      needs rclone: the restore is refused without it. Nothing is read from the remote when it is unset.
#   1. decrypt into a private run directory, read the dump's manifest out of it (as backup.sh does),
#      and check every file it names is in BACKUP_DIR/files and hashes to its name. A backup that
#      cannot be restored whole is refused here, before anything stops.
#   2. stop app (collab and, by default, the extractor run inside it) and the extractor's own service where its
#      profile runs it (compose passes over it where not): every writer (RESTORE_SERVICES; the drill has none).
#   3. copy the live database aside (encrypted), when there is one, so an unwanted restore is one
#      command to undo: restore.sh <that file>.
#   4. the files first: each one the dump names and the store lacks, staged, verified and renamed into
#      place, owned like the store. Bytes before references (rule 1), on the way back too. Nothing in
#      the store is removed: it is content-addressed, so a file the restored database does not name is
#      unreferenced, and the sweeper deals with it.
#   5. the database: dropped, created, and the dump restored into it with --exit-on-error (not
#      `pg_restore --clean`, which leaves behind any table the dump does not name; the updater's rule),
#      and without its grants (--no-privileges): the runtime login library_app may not exist on this
#      server yet, and a GRANT to a missing role would stop the restore.
#   6. the runtime login: this build's `migrate` one-shot, as the owner, makes library_app (or sets its
#      password again) and re-asserts every grant, the database-level ones included, which a dropped and
#      recreated database has lost. The services connect as library_app, so without this they could
#      not read what was just restored.
#   7. start what was stopped.
#
# Overridable like backup.sh's (the restore drill points them at a test database and a fresh store):
#   RESTORE_DB_EXEC, RESTORE_DB_USER, RESTORE_DB_NAME, RESTORE_FILES_DIR, RESTORE_SERVICES, BACKUP_DIR,
#   LIBRARY_FILES_REMOTE (read from .env like backup.sh does), RESTORE_GRANTS (the command that makes the runtime login and its grants; blank skips step 6)
set -euo pipefail
umask 077
export LC_ALL=C

COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}
log()    { echo "$(date -Is) restore: $*"; }
refuse() { echo "$(date -Is) restore: REFUSED: $*" >&2; exit 2; }
fail()   { echo "$(date -Is) restore: FATAL: $*" >&2; exit 1; }

run_dir=""; touched=no; stopped=no; pre=""
# invoked by the EXIT trap: SC2329 on shellcheck >=0.10, SC2317 on 0.9
# shellcheck disable=SC2317,SC2329
on_exit() {
  local rc=$?
  if [ -n "$run_dir" ] && [ -d "$run_dir" ]; then
    find "$run_dir" -type f -exec shred -u {} + 2>/dev/null || true
    rm -rf "$run_dir"
  fi
  if [ "$rc" -ne 0 ] && [ "$rc" -ne 2 ]; then
    if [ "$touched" = yes ]; then
      echo "$(date -Is) restore: the live database was REPLACED part way and the services are STOPPED." >&2
      [ -n "$pre" ] && echo "$(date -Is) restore: to go back: $0 $pre" >&2
    elif [ "$stopped" = yes ]; then
      echo "$(date -Is) restore: nothing in the live database changed; starting the services again." >&2
      if [ -n "$SERVICES" ]; then
        # shellcheck disable=SC2086
        $COMPOSE start $SERVICES >/dev/null 2>&1 || true
      fi
    fi
    echo "$(date -Is) restore: run FAILED (rc=$rc) on $(hostname)" >&2
  fi
}
trap on_exit EXIT
trap 'exit 143' TERM INT

load_backup_env() {
  local f="$COMPOSE_DIR/.env" k v
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    case "$k" in
      BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|LIBRARY_FILES_REMOTE|LIBRARY_S3_BUCKET|BOX_POSTGRES)
        [ -n "${!k:-}" ] && continue
        v=${v%%$'\r'}
        v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
        v=${v#\"}; v=${v%\"}; v=${v#\'}; v=${v%\'}
        export "$k=$v" ;;
    esac
  done < "$f"
}
load_backup_env

# On the box's one Postgres the overlay (deploy/shared-db.compose.yml) is in COMPOSE_FILE, which compose reads from
# .env only when no -f is given; this script always gives one, so it reads the line itself and gives every file.
if [ -n "${BOX_POSTGRES:-}" ] && [ -z "${COMPOSE_FILE:-}" ] && [ -f "$COMPOSE_DIR/.env" ]; then
  COMPOSE_FILE=$(sed -n 's/^COMPOSE_FILE=//p' "$COMPOSE_DIR/.env" | tail -n 1 | tr -d "\"'\r" || true)
fi
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.deploy.yml}
if [ -n "${BOX_POSTGRES:-}" ]; then
  COMPOSE="docker compose"
  IFS=: read -ra compose_files <<< "$COMPOSE_FILE"
  for f in "${compose_files[@]}"; do COMPOSE="$COMPOSE -f $COMPOSE_DIR/$f"; done
  DB_EXEC=${RESTORE_DB_EXEC:-docker exec -i $BOX_POSTGRES}
else
  COMPOSE="docker compose -f $COMPOSE_DIR/$COMPOSE_FILE"
  DB_EXEC=${RESTORE_DB_EXEC:-$COMPOSE exec -T db}
fi
DB_USER=${RESTORE_DB_USER:-library}
DB_NAME=${RESTORE_DB_NAME:-library}
BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
COPY_DIR=$BACKUP_DIR/files
SERVICES=${RESTORE_SERVICES-app extractor}
GRANTS=${RESTORE_GRANTS-$COMPOSE run --rm --no-deps -T migrate}
# The login that may drop and create the database: on its own server the owner (that server's superuser); on the box
# server its superuser, over the container's socket, since an owner there has no CREATEDB and no CONNECT on postgres.
admin_psql() {
  # shellcheck disable=SC2086,SC2016
  if [ -n "${BOX_POSTGRES:-}" ]; then $DB_EXEC sh -c 'exec psql -U "$POSTGRES_USER" "$@"' sh "$@"
  else $DB_EXEC psql -U "$DB_USER" "$@"; fi
}

# A product the suite container runs (packages/suite/box/adopt.sh parks its updater row) has no app container to
# stop: the suite would keep writing while the database is replaced, and `up -d` would start a second copy beside it.
if grep -qsxF "UPDATER_STACK_DIR=$COMPOSE_DIR" "${SUITE_DIR:-/opt/foxden-suite}"/parked-updater-rows/*.env; then
  refuse "this product runs in the suite container, which this script cannot stop: run ${SUITE_DIR:-/opt/foxden-suite}/adopt.sh back (every product leaves it), restore, then adopt.sh env and adopt.sh move <image>"
fi

src=""; dry_run=no
for arg in "$@"; do
  case "$arg" in
    --dry-run) dry_run=yes ;;
    --*) refuse "unknown flag $arg (usage: restore.sh <library-<stamp>.dump.gpg> [--dry-run])" ;;
    *) [ -z "$src" ] || refuse "one backup at a time"; src=$arg ;;
  esac
done
[ -n "$src" ] || refuse "no backup given (usage: restore.sh <library-<stamp>.dump.gpg> [--dry-run])"
{ [ -f "$src" ] && [ -s "$src" ]; } || refuse "not a readable backup: $src"
case "$(basename "$src")" in
  library-*.dump.gpg|library-*.dump|library.pre-restore-*.dump.gpg) ;;
  *) refuse "$(basename "$src") is not a Library backup: expected library-<stamp>.dump.gpg (from deploy/backup.sh)" ;;
esac
[ -z "${LIBRARY_S3_BUCKET:-}" ] || refuse "the file store is S3 (LIBRARY_S3_BUCKET): copy BACKUP_DIR/files/blobs to the bucket's blobs/ first, then restore the database with RESTORE_FILES_DIR pointing at that copy"

PASSPHRASE=""
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ]; then
  PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE")
elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  PASSPHRASE=$BACKUP_PASSPHRASE
fi
[ -n "$PASSPHRASE" ] || refuse "no BACKUP_PASSPHRASE[_FILE]: the backup cannot be decrypted, and the live database would be copied aside unencrypted"

if [ -z "${RESTORE_FILES_DIR:-}" ]; then
  RESTORE_FILES_DIR=$(docker volume inspect "$(basename "$COMPOSE_DIR")_library-files" --format '{{ .Mountpoint }}') \
    || refuse "cannot find the file store's volume; set RESTORE_FILES_DIR"
fi
[ -d "$RESTORE_FILES_DIR" ] || refuse "the file store $RESTORE_FILES_DIR is not a directory"
if [ -n "${LIBRARY_FILES_REMOTE:-}" ]; then
  command -v rclone >/dev/null 2>&1 || refuse "LIBRARY_FILES_REMOTE is set but rclone is not installed: install rclone, or unset LIBRARY_FILES_REMOTE and copy the files into $COPY_DIR/blobs yourself"
fi

if [ "$dry_run" = yes ]; then
  log "dry-run: restoring $(basename "$src") (nothing will be run)"
  if [ -n "${LIBRARY_FILES_REMOTE:-}" ]; then
    log "  0. fetch the files $COPY_DIR/blobs lacks from $LIBRARY_FILES_REMOTE/blobs (rclone copy --ignore-existing)"
  fi
  log "  1. decrypt, read its manifest, and verify every file it names in $COPY_DIR"
  log "  2. stop: ${SERVICES:-nothing}"
  [ -z "${BOX_POSTGRES:-}" ] || log "     (the database is on the box server $BOX_POSTGRES; it is never started here)"
  log "  3. copy database $DB_NAME aside into $BACKUP_DIR/library.pre-restore-<stamp>.dump.gpg"
  log "  4. copy the files it names into $RESTORE_FILES_DIR"
  log "  5. drop and recreate database $DB_NAME, pg_restore the dump into it (without its grants)"
  log "  6. the runtime login and its grants: ${GRANTS:-skipped}"
  log "  7. start: ${SERVICES:-nothing}"
  trap - EXIT
  exit 0
fi

mkdir -p "$BACKUP_DIR"
run_dir=$(mktemp -d "$BACKUP_DIR/.restore.XXXXXX")
dump="$run_dir/restore.dump"
case "$src" in
  *.gpg) printf '%s' "$PASSPHRASE" | gpg --batch --quiet --yes --passphrase-fd 0 -o "$dump" --decrypt "$src" || refuse "cannot decrypt $src with this passphrase" ;;
  *) cp -- "$src" "$dump" ;;
esac
head -c5 "$dump" | grep -q '^PGDMP' || refuse "$(basename "$src") is not a custom-format dump"

# ── 0. the off-site files, when there is an off-site copy ────────────────────
# The layout backup.sh pushes: BACKUP_DIR/files/blobs -> $LIBRARY_FILES_REMOTE/blobs. Copy, never sync, and
# never over a file already here; step 1 then proves every file the dump names, whatever its source.
if [ -n "${LIBRARY_FILES_REMOTE:-}" ]; then
  mkdir -p "$COPY_DIR/blobs"
  log "fetching the files $COPY_DIR/blobs lacks from $LIBRARY_FILES_REMOTE/blobs"
  rclone copy "$LIBRARY_FILES_REMOTE/blobs" "$COPY_DIR/blobs" --ignore-existing || refuse "rclone copy from $LIBRARY_FILES_REMOTE/blobs failed: nothing was touched"
  log "fetched the off-site files into $COPY_DIR/blobs"
fi

# The same as backup.sh's: every hash the dump refers to.
referenced_hashes() {
  # shellcheck disable=SC2086  # DB_EXEC is a word list on purpose
  $DB_EXEC pg_restore --data-only --table=blob_refs --table=versions --table=suite_objects --file=- | awk '
    /^COPY / { line = $0; sub(/^COPY [^(]*\(/, "", line); sub(/\) FROM stdin;$/, "", line)
               n = split(line, cols, ", "); col = 0
               for (i = 1; i <= n; i++) if (cols[i] == "hash" || cols[i] == "blob_hash") col = i
               if (col) blocks++
               copying = 1; next }
    copying && $0 == "\\." { copying = 0; next }
    copying && col { split($0, f, "\t"); h = f[col]; if (length(h) == 64 && h !~ /[^0-9a-f]/) print h }
    END { if (blocks < 2) { print "no blob_refs and versions data in the dump" > "/dev/stderr"; exit 1 } }
  ' | sort -u
}

# ── 1. every file it needs, there and whole ──────────────────────────────────
manifest="$run_dir/manifest"
referenced_hashes < "$dump" > "$manifest" || refuse "cannot read the dump's manifest"
bad=0
while IFS= read -r h; do
  f="$COPY_DIR/blobs/${h:0:2}/$h"
  if [ ! -f "$f" ]; then echo "$(date -Is) restore: missing from the copy: $h" >&2; bad=$((bad + 1)); continue; fi
  sum=$(sha256sum < "$f")
  [ "${sum%% *}" = "$h" ] || { echo "$(date -Is) restore: the copy of $h does not hash to its name" >&2; bad=$((bad + 1)); }
done < "$manifest"
[ "$bad" -eq 0 ] || refuse "$bad file(s) the dump refers to are not in $COPY_DIR whole: restoring would leave rows without their bytes"
log "verified the $(wc -l < "$manifest") file(s) the dump refers to"

# ── 2. stop every writer ─────────────────────────────────────────────────────
if [ -n "$SERVICES" ]; then
  # shellcheck disable=SC2086
  $COMPOSE stop $SERVICES
  stopped=yes
  log "stopped: $SERVICES"
fi

# ── 3. the live database, aside ──────────────────────────────────────────────
# shellcheck disable=SC2086
exists=$(admin_psql -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$DB_NAME'")
if [ "$exists" = 1 ]; then
  pre="$BACKUP_DIR/library.pre-restore-$(date +%Y%m%d-%H%M%S).dump.gpg"
  # shellcheck disable=SC2086
  $DB_EXEC pg_dump -U "$DB_USER" --format=custom "$DB_NAME" > "$run_dir/pre.dump" || fail "could not copy the live database aside; nothing was changed"
  printf '%s' "$PASSPHRASE" | gpg --batch --quiet --yes --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$pre" "$run_dir/pre.dump" \
    || fail "could not encrypt the copy of the live database; nothing was changed"
  log "the live database, as it was: $pre"
fi

# ── 4. the files ─────────────────────────────────────────────────────────────
owner=$(stat -c '%u:%g' "$RESTORE_FILES_DIR")
# A Library with no uploaded file yet has no blobs folder (soft-launch test, 24 Nov 2026).
mkdir -p "$RESTORE_FILES_DIR/staging" "$RESTORE_FILES_DIR/blobs"
placed=0
while IFS= read -r h; do
  dest="$RESTORE_FILES_DIR/blobs/${h:0:2}/$h"
  [ -f "$dest" ] && continue
  tmp="$RESTORE_FILES_DIR/staging/restore-$h"
  cp -- "$COPY_DIR/blobs/${h:0:2}/$h" "$tmp"
  sum=$(sha256sum < "$tmp")
  [ "${sum%% *}" = "$h" ] || { rm -f -- "$tmp"; fail "$h changed while it was copied into the store"; }
  mkdir -p "${dest%/*}"
  chmod 644 "$tmp"
  mv -f -- "$tmp" "$dest"
  placed=$((placed + 1))
done < "$manifest"
# Everything under the store goes to the store's owner, the user the app runs as (the image's `library`, which
# owns /data/files): this runs as root under umask 077, so a folder it made would otherwise be root's alone. Only
# blobs was handed over, and a staging folder the restore made refused every upload after it (test server,
# 26 Nov 2026).
chown -R "$owner" "$RESTORE_FILES_DIR" 2>/dev/null || [ "$(id -u)" != 0 ] || fail "could not give the restored files to $owner"
chmod -R u+rwX,go+rX "$RESTORE_FILES_DIR/blobs"
log "placed $placed file(s) in the store"

# ── 5. the database ──────────────────────────────────────────────────────────
touched=yes
if [ -n "${BOX_POSTGRES:-}" ]; then
  # The extensions the live database had (pgvector is untrusted, so the superuser puts it back) and the owner it
  # keeps; the database is shut to the other tenants again.
  box_exts=$(admin_psql -d "$DB_NAME" -tAc "SELECT quote_ident(extname) FROM pg_extension WHERE extname <> 'plpgsql'" 2>/dev/null || true)
  admin_psql -d postgres -v ON_ERROR_STOP=1 -qc "DROP DATABASE IF EXISTS \"$DB_NAME\" WITH (FORCE)" -c "CREATE DATABASE \"$DB_NAME\" OWNER \"$DB_USER\"" \
    -c "REVOKE CONNECT, TEMPORARY ON DATABASE \"$DB_NAME\" FROM PUBLIC" -c "GRANT CONNECT ON DATABASE \"$DB_NAME\" TO \"$DB_USER\""
  for e in $box_exts; do
    admin_psql -d "$DB_NAME" -v ON_ERROR_STOP=1 -qc "CREATE EXTENSION IF NOT EXISTS $e" || fail "could not recreate extension $e"
  done
  # The extension entries are the superuser's (made just above); the owner restores the rest.
  # shellcheck disable=SC2016,SC2086
  $DB_EXEC sh -c 'f=$(mktemp) && l=$(mktemp) || exit 1; trap "rm -f \"$f\" \"$l\"" EXIT; cat > "$f" &&
    pg_restore -l "$f" | grep -Ev "^[0-9]+; [0-9]+ [0-9]+ (EXTENSION|COMMENT - EXTENSION) " > "$l" &&
    exec pg_restore -U "$1" -d "$2" --no-owner --no-privileges --exit-on-error -L "$l" "$f"' sh "$DB_USER" "$DB_NAME" < "$dump" \
    || fail "pg_restore into $DB_NAME failed"
else
  # shellcheck disable=SC2086
  $DB_EXEC psql -U "$DB_USER" -d postgres -v ON_ERROR_STOP=1 -qc "DROP DATABASE IF EXISTS \"$DB_NAME\" WITH (FORCE)" -c "CREATE DATABASE \"$DB_NAME\""
  # shellcheck disable=SC2086
  $DB_EXEC pg_restore -U "$DB_USER" -d "$DB_NAME" --exit-on-error --no-owner --no-privileges < "$dump" || fail "pg_restore into $DB_NAME failed"
fi
log "restored database $DB_NAME"

# ── 6. the runtime login and its grants ──────────────────────────────────────
if [ -n "$GRANTS" ]; then
  # shellcheck disable=SC2086
  $GRANTS || fail "the restored database has no grants for library_app (migrate failed): run \`docker compose -f $COMPOSE_DIR/$COMPOSE_FILE run --rm migrate\` before starting the services"
  log "library_app and its grants are in place"
fi

# ── 7. start again ───────────────────────────────────────────────────────────
if [ -n "$SERVICES" ]; then
  # shellcheck disable=SC2086
  $COMPOSE start $SERVICES
  log "started: $SERVICES"
fi
touched=no
log "ok: restored $(basename "$src")"
exit 0
