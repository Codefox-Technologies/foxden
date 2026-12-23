#!/usr/bin/env bash
# Library's backups (design §15.3): a Postgres dump and a copy of the file store, which restore together
# (deploy/restore.sh) because every backup proves itself. The fleet design for the dump (Cape's and
# Pampas' backup.sh: dump -> sanity gate -> fail-closed gpg -> rclone -> prune), and for the files a copy
# that is content-addressed like the store, so nothing is copied twice:
#
#   1. dump      pg_dump -Fc, inside the db service, into a private run directory.
#   2. manifest  every hash the dump refers to (`blob_refs.hash`, `versions.blob_hash`, `suite_objects.hash`), read back out
#                of the dump itself: exactly what a restore of it will need.
#   3. copy      every file in the store not yet in the copy, each to a `.partial` name and then
#                renamed, so an interrupted copy leaves no half file under a real name and the next
#                run resumes where it stopped. The dump comes first and the copy after on purpose:
#                bytes are in the store before any row refers to them (rule 1), and stay there for the
#                retention period after the last reference goes (rule 2, LIBRARY_BLOB_RETENTION_DAYS),
#                so every hash in the dump is still in the store while the copy runs.
#   4. proof     every hash in the manifest is in the copy, and hashes to its name (each file is read
#                once, the first time a manifest names it). One missing or wrong file fails the
#                backup: no dump is kept, no heartbeat is sent, the alert fires.
#   5. keep      the dump, encrypted, and its manifest; off the box with rclone when configured.
#   6. prune     dumps past BACKUP_KEEP_DAYS, then every file in the copy no kept manifest names.
#
# Cron (root), staggered off the other products (Pampas 01:40, Cape 01:45, Culpeo 01:50), installed by
# library-deploy.yml:
#   55 1 * * * /opt/library/deploy/backup.sh >> /var/log/library-backup.log 2>&1
#
# What the proof found is kept in BACKUP_DIR/last-proof (`at= dump= referenced= missing=`), which
# deploy/monitor.sh reads: a file the database refers to and the copy lacks is an alert there (§15.5,
# "missing blobs found by backup manifests") until a backup proves itself again.
#
# Configure in /opt/library/.env (the file compose reads):
#   BACKUP_PASSPHRASE_FILE=/opt/library/secrets/backup.pass   # chmod 600, root; ESCROW it
#   BACKUP_RCLONE_REMOTE=r2:acme-fleet-backups/library        # optional: the dumps and manifests
#   LIBRARY_FILES_REMOTE=library-files:                       # optional: an rclone CRYPT remote for the copy
#   BACKUP_KEEP_DAYS=14                                       # optional; keep LIBRARY_BLOB_RETENTION_DAYS above it
#   BACKUP_ALERT_CMD='curl -fsS -m10 https://hc-ping.com/<id>/fail'   # on failure ($BACKUP_ALERT_MSG set)
#   BACKUP_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'    # on an off-box success
#   BACKUP_FILES_SOURCE=library-s3:<bucket>                   # only with an S3 store: rclone's name for it
#
# What it reads, each overridable (the restore drill points them at a test database and store):
#   BACKUP_DB_EXEC    how to run a command in the database's container (default: compose exec db)
#   BACKUP_DB_USER, BACKUP_DB_NAME                            (default: library, library)
#   BACKUP_FILES_DIR  the store on this host (default: the library-files volume's mountpoint)
#   BACKUP_DIR        where backups go (default: <install>/backups); the copy is BACKUP_DIR/files
set -euo pipefail
umask 077
export LC_ALL=C

COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}
log()    { echo "$(date -Is) backup: $*"; }
fail()   { echo "$(date -Is) backup: FATAL: $*" >&2; exit 1; }
# shellcheck disable=SC2317,SC2329  # called from the EXIT trap
notify() { if [ -n "${BACKUP_ALERT_CMD:-}" ]; then BACKUP_ALERT_MSG="$*" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true; fi; }

run_dir=""
# What became of this run's off-site copy, left beside the backups for `foxden backup` and Admin's Backups page:
# the four lines scripts/backup-restore.sh's write_offsite_state writes. Only a run that tried a copy writes it.
OFFSITE_RESULT=""; OFFSITE_DETAIL=""
# shellcheck disable=SC2317,SC2329  # called from the EXIT trap
write_offsite_state() {
  [ -n "$OFFSITE_RESULT" ] || return 0
  local f="$BACKUP_DIR/.offsite-copy"
  if {
    printf 'stamp=%s\n' "$STAMP"
    printf 'at=%s\n' "$(date -Is)"
    printf 'result=%s\n' "$OFFSITE_RESULT"
    printf 'detail=%s\n' "$OFFSITE_DETAIL"
  } > "$f.part" 2>/dev/null; then
    mv -f "$f.part" "$f" 2>/dev/null || true
  fi
}
# rclone copy <args>, keeping its last line when it fails, for write_offsite_state.
offsite_copy() {
  local said rc=0
  said=$(rclone copy "$@" 2>&1) || rc=$?
  [ -z "$said" ] || printf '%s\n' "$said" >&2
  if [ "$rc" -ne 0 ]; then
    OFFSITE_RESULT=failed
    OFFSITE_DETAIL=$(printf '%s\n' "$said" | tail -n 1 | tr -d '\r' | cut -c1-300)
  fi
  return "$rc"
}
# invoked by the EXIT trap: SC2329 on shellcheck >=0.10, SC2317 on 0.9
# shellcheck disable=SC2317,SC2329
on_exit() {
  local rc=$?
  write_offsite_state
  if [ -n "$run_dir" ] && [ -d "$run_dir" ]; then
    find "$run_dir" -type f -exec shred -u {} + 2>/dev/null || true
    rm -rf "$run_dir"
  fi
  if [ "$rc" -ne 0 ]; then
    echo "$(date -Is) backup: run FAILED (rc=$rc) on $(hostname)" >&2
    notify "library backup FAILED rc=$rc host=$(hostname)"
  fi
}
trap on_exit EXIT
trap 'exit 143' TERM INT

# Cron runs with a bare environment: read our keys out of .env. Parsed, never executed; the real
# environment wins (Pampas' loader).
load_backup_env() {
  local f="$COMPOSE_DIR/.env" k v
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    case "$k" in
      BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|BACKUP_RCLONE_REMOTE|BACKUP_KEEP_DAYS|BACKUP_ALERT_CMD|BACKUP_HEARTBEAT_CMD|BACKUP_FILES_SOURCE|LIBRARY_FILES_REMOTE|LIBRARY_S3_BUCKET|BOX_POSTGRES)
        [ -n "${!k:-}" ] && continue
        v=${v%%$'\r'}
        v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
        case "$v" in '#'*) v="" ;; esac
        v=${v#\"}; v=${v%\"}; v=${v#\'}; v=${v%\'}
        export "$k=$v" ;;
    esac
  done < "$f"
}
load_backup_env

COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.deploy.yml}
if [ -n "${BOX_POSTGRES:-}" ]; then
  # The box's one Postgres (BOX_POSTGRES, set by box-postgres.sh adopt): dumped as the database's owner.
  DB_EXEC=${BACKUP_DB_EXEC:-docker exec -i $BOX_POSTGRES}
else
  DB_EXEC=${BACKUP_DB_EXEC:-docker compose -f $COMPOSE_DIR/$COMPOSE_FILE exec -T db}
fi
DB_USER=${BACKUP_DB_USER:-library}
DB_NAME=${BACKUP_DB_NAME:-library}
BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
COPY_DIR=$BACKUP_DIR/files
VERIFIED=$COPY_DIR/.verified
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}

PASSPHRASE=""
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then
  [ -s "$BACKUP_PASSPHRASE_FILE" ] || fail "BACKUP_PASSPHRASE_FILE=$BACKUP_PASSPHRASE_FILE is missing or empty: refusing to run an unencrypted backup"
  PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE")
elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  PASSPHRASE=$BACKUP_PASSPHRASE
fi
[ -n "$PASSPHRASE" ] || fail "no BACKUP_PASSPHRASE_FILE is set in $COMPOSE_DIR/.env: refusing to write an unencrypted dump"

if [ -z "${BACKUP_FILES_DIR:-}" ] && [ -z "${LIBRARY_S3_BUCKET:-}" ]; then
  BACKUP_FILES_DIR=$(docker volume inspect "$(basename "$COMPOSE_DIR")_library-files" --format '{{ .Mountpoint }}') \
    || fail "cannot find the file store's volume; set BACKUP_FILES_DIR"
fi

mkdir -p "$BACKUP_DIR" "$COPY_DIR/blobs"
chmod 700 "$BACKUP_DIR"
touch "$VERIFIED"

# One run at a time; a first copy of a large store can outlast the next cron slot.
exec 9>"$BACKUP_DIR/.lock"
flock -n 9 || { log "the previous run is still going: skipping this one"; trap - EXIT; exit 0; }

# A run killed outright (SIGKILL, a reboot) never reached its trap: its plaintext goes now.
for stale in "$BACKUP_DIR"/.run.*; do
  [ -d "$stale" ] || continue
  find "$stale" -type f -exec shred -u {} + 2>/dev/null || true
  rm -rf "$stale"
  log "removed what an interrupted run left behind ($(basename "$stale"))"
done
find "$COPY_DIR/blobs" -name '*.partial' -type f -delete

run_dir=$(mktemp -d "$BACKUP_DIR/.run.XXXXXX")
STAMP=$(date +%Y%m%d-%H%M%S)
name="library-$STAMP"

# The hashes a dump refers to, read out of the dump on stdin: every `hash` and `blob_hash` column of
# the COPY blocks pg_restore prints for the tables that refer to bytes (and `suite_objects`, every other
# product's files since 0074, absent from an older dump). The first two blocks must be there (an empty
# table still has one), so a dump that could not be read is never an empty manifest.
# (restore.sh has the same.)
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

# ── 1. the dump ──────────────────────────────────────────────────────────────
raw="$run_dir/$name.dump"
# shellcheck disable=SC2086
$DB_EXEC pg_dump -U "$DB_USER" --format=custom "$DB_NAME" > "$raw"
[ -s "$raw" ] || fail "pg_dump produced an empty file"
head -c5 "$raw" | grep -q '^PGDMP' || fail "the dump is not a custom-format archive (no PGDMP header)"
log "dumped $name ($(du -h "$raw" | cut -f1))"

# ── 2. the manifest ──────────────────────────────────────────────────────────
manifest="$run_dir/$name.manifest"
referenced_hashes < "$raw" > "$manifest"
log "the dump refers to $(wc -l < "$manifest") file(s)"

# ── 3. the copy ──────────────────────────────────────────────────────────────
copied=0
if [ -n "${LIBRARY_S3_BUCKET:-}" ]; then
  [ -n "${BACKUP_FILES_SOURCE:-}" ] || fail "the file store is S3 (LIBRARY_S3_BUCKET): set BACKUP_FILES_SOURCE to rclone's name for the bucket"
  # rclone writes each file under a partial name and renames it, and skips what the copy holds.
  rclone copy "$BACKUP_FILES_SOURCE/blobs" "$COPY_DIR/blobs" --ignore-existing || fail "rclone copy from $BACKUP_FILES_SOURCE failed"
else
  [ -d "$BACKUP_FILES_DIR" ] || fail "the file store $BACKUP_FILES_DIR is not a directory"
  while IFS= read -r -d '' f; do
    h=${f##*/}
    dest="$COPY_DIR/blobs/${h:0:2}/$h"
    [ -f "$dest" ] && continue
    mkdir -p "${dest%/*}"
    # A file the sweeper removed since the listing is not an error here; the proof decides whether it mattered.
    if cp -- "$f" "$dest.partial" 2>/dev/null; then
      mv -f -- "$dest.partial" "$dest"
      copied=$((copied + 1))
    else
      rm -f -- "$dest.partial"
    fi
  done < <(find "$BACKUP_FILES_DIR/blobs" -mindepth 2 -maxdepth 2 -type f -name '????????????????????????????????????????????????????????????????' -print0 2>/dev/null)
fi
log "copied $copied new file(s) into $COPY_DIR"

# ── 4. the proof ─────────────────────────────────────────────────────────────
bad=0
: > "$run_dir/verified"
# A file hashed by an earlier run is checked present (a copy can lose a file between runs); a new one
# is checked present and hashed.
while IFS= read -r h; do
  [ -f "$COPY_DIR/blobs/${h:0:2}/$h" ] && continue
  echo "$(date -Is) backup: missing from the copy: $h" >&2
  bad=$((bad + 1))
done < <(comm -12 "$manifest" "$VERIFIED")
while IFS= read -r h; do
  dest="$COPY_DIR/blobs/${h:0:2}/$h"
  if [ ! -f "$dest" ]; then
    echo "$(date -Is) backup: missing from the copy: $h" >&2
    bad=$((bad + 1))
    continue
  fi
  sum=$(sha256sum < "$dest")
  if [ "${sum%% *}" = "$h" ]; then
    echo "$h" >> "$run_dir/verified"
  else
    rm -f -- "$dest" # copied again next run
    echo "$(date -Is) backup: the copy of $h does not hash to its name; removed" >&2
    bad=$((bad + 1))
  fi
done < <(comm -23 "$manifest" "$VERIFIED")
sort -u -o "$VERIFIED" "$VERIFIED" "$run_dir/verified"
printf 'at=%s dump=%s referenced=%s missing=%s\n' "$(date -Is)" "$name" "$(wc -l < "$manifest")" "$bad" > "$BACKUP_DIR/.last-proof.tmp" \
  && mv -f "$BACKUP_DIR/.last-proof.tmp" "$BACKUP_DIR/last-proof"
[ "$bad" -eq 0 ] || fail "$bad file(s) the dump refers to are not in the copy whole: this backup does not prove itself, and is not kept"
log "proved: every file the dump refers to is in the copy and verified"

# ── 5. keep ──────────────────────────────────────────────────────────────────
printf '%s' "$PASSPHRASE" | gpg --batch --quiet --yes --passphrase-fd 0 --cipher-algo AES256 \
    --symmetric -o "$run_dir/$name.dump.gpg" "$raw" \
  || fail "encryption of $name failed"
shred -u "$raw" 2>/dev/null || rm -f "$raw"
mv -f "$run_dir/$name.dump.gpg" "$BACKUP_DIR/$name.dump.gpg"
mv -f "$manifest" "$BACKUP_DIR/$name.manifest"
log "kept $name.dump.gpg and $name.manifest"

offbox=no
if [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
  offsite_copy "$BACKUP_DIR/$name.dump.gpg" "$BACKUP_RCLONE_REMOTE" --no-traverse || fail "rclone copy of the dump to $BACKUP_RCLONE_REMOTE failed"
  offsite_copy "$BACKUP_DIR/$name.manifest" "$BACKUP_RCLONE_REMOTE" --no-traverse || fail "rclone copy of the manifest to $BACKUP_RCLONE_REMOTE failed"
  if [ -n "${LIBRARY_FILES_REMOTE:-}" ]; then
    # copy, never sync: a file pruned here is never deleted there by this run.
    offsite_copy "$COPY_DIR/blobs" "$LIBRARY_FILES_REMOTE/blobs" --ignore-existing || fail "rclone copy of the files to $LIBRARY_FILES_REMOTE failed"
    offbox=yes
  fi
  OFFSITE_RESULT=ok
fi

# ── 6. prune ─────────────────────────────────────────────────────────────────
find "$BACKUP_DIR" -maxdepth 1 -name 'library-*.dump.gpg' -mtime +"$KEEP_DAYS" -print0 \
  | while IFS= read -r -d '' old; do rm -f -- "$old" "${old%.dump.gpg}.manifest"; done
cat "$BACKUP_DIR"/library-*.manifest | sort -u > "$run_dir/keep"
find "$COPY_DIR/blobs" -mindepth 2 -maxdepth 2 -type f -printf '%f\n' | sort > "$run_dir/have"
pruned=0
while IFS= read -r h; do
  rm -f -- "$COPY_DIR/blobs/${h:0:2}/$h"
  pruned=$((pruned + 1))
done < <(comm -23 "$run_dir/have" "$run_dir/keep")
comm -12 "$VERIFIED" "$run_dir/keep" > "$run_dir/still" && mv -f "$run_dir/still" "$VERIFIED"
log "pruned $pruned file(s) no kept dump refers to"

log "ok: $name"
if [ "$offbox" = yes ]; then
  if [ -n "${BACKUP_HEARTBEAT_CMD:-}" ]; then sh -c "$BACKUP_HEARTBEAT_CMD" >/dev/null 2>&1 || true; fi
else
  # The fleet rule: a copy on this box does not survive losing the box, so no heartbeat.
  log "WARNING: BACKUP_RCLONE_REMOTE and LIBRARY_FILES_REMOTE are not both set: this backup is LOCAL ONLY. Heartbeat withheld."
fi
exit 0
