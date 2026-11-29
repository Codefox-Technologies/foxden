#!/usr/bin/env bash
# Library's restore drill (design §15.3): prove the newest backup restores, the database and the files
# together, into a THROWAWAY Postgres (never the live one), and touch nothing else. Exits non-zero,
# saying why, on a backup that would not restore whole, and BACKUP_ALERT_CMD fires, so cron surfaces it
# instead of an outage.
#
# Cron (root), weekly, after Culpeo's 03:40 drill, installed by library-deploy.yml:
#   50 3 * * 0  /opt/library/deploy/restore-verify.sh >> /var/log/library-restore-verify.log 2>&1
#
#   restore-verify.sh [PATH | --local | --offsite]
# With BACKUP_RCLONE_REMOTE and LIBRARY_FILES_REMOTE both set it drills the OFF-BOX copy by default (the
# one a lost box depends on); --local forces the newest local dump; PATH names a library-*.dump.gpg
# (its manifest beside it).
#
# What it proves:
#   1. the dump decrypts and restores with --exit-on-error into a fresh database;
#   2. the schema is Library's (schema_migrations, and the tables every reader and writer needs);
#   3. the manifest backup.sh kept beside the dump names exactly the files the restored database
#      refers to (versions' bytes and every blob_refs row), so the manifest is the dump's;
#   4. every one of those files is in the copy. Locally each is read and must hash to its name; off the
#      box each must be listed, and SAMPLE of them (default 40) are fetched and hashed.
# The verdict goes to BACKUP_DIR/last-drill (`at= result= detail=`) for box-facts to show.
#
# Its throwaway container carries the label codefox.restore-verify=library and its pid; it is removed
# with its volume (`docker rm -f -v`) on exit, and a run killed outright leaves one that the next run
# removes before it starts.
set -euo pipefail
umask 077
export LC_ALL=C

COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}
LABEL=codefox.restore-verify=library
log() { echo "$(date -Is) restore-verify: $*"; }

work=""; cname="library-restore-verify-$$"
# shellcheck disable=SC2317,SC2329  # invoked by the EXIT trap
cleanup() {
  local rc=$?
  docker rm -f -v "$cname" >/dev/null 2>&1 || true
  [ -n "$work" ] && rm -rf "$work"
  if [ "$rc" -ne 0 ] && [ -n "${BACKUP_ALERT_CMD:-}" ]; then
    BACKUP_ALERT_MSG="library restore-verify FAILED rc=$rc host=$(hostname)" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true
  fi
  return 0
}
trap cleanup EXIT
trap 'exit 143' TERM INT

load_env() {
  local f="$COMPOSE_DIR/.env" k v
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    case "$k" in
      BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|BACKUP_RCLONE_REMOTE|LIBRARY_FILES_REMOTE|BACKUP_ALERT_CMD)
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

BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
MIN_MIGRATIONS=${MIN_MIGRATIONS:-8}   # 0001-0007 and 0011 when this was written; only ever grows
SAMPLE=${SAMPLE:-40}

stamp() { # stamp <result> <detail>: the verdict box-facts reads, best effort
  [ -d "$BACKUP_DIR" ] || return 0
  if printf 'at=%s result=%s detail=%s\n' "$(date -Is)" "$1" "$2" > "$BACKUP_DIR/.last-drill.tmp" 2>/dev/null; then
    mv -f "$BACKUP_DIR/.last-drill.tmp" "$BACKUP_DIR/last-drill" 2>/dev/null || true
  fi
}
fail() { log "FAIL: $*"; stamp failed "$*"; exit 1; }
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

# What a killed run left: its throwaway (and the volume with it), when its pid is gone.
for c in $(docker ps -a --filter "label=$LABEL" --format '{{.Names}}' 2>/dev/null); do
  pid=${c##*-}
  if ! kill -0 "$pid" 2>/dev/null; then
    docker rm -f -v "$c" >/dev/null 2>&1 && log "removed $c, which an interrupted run left"
  fi
done

work=$(mktemp -d)

# ── 1. the dump, its manifest, and where its files are ──────────────────────────────────────
src=""; mode=auto
case "${1:-}" in
  --offsite) mode=offsite ;;
  --local) mode=local ;;
  "") ;;
  -*) fail "unknown flag $1 (usage: restore-verify.sh [PATH | --local | --offsite])" ;;
  *) src=$1; mode=path ;;
esac
if [ "$mode" = auto ]; then
  if [ -n "${BACKUP_RCLONE_REMOTE:-}" ] && [ -n "${LIBRARY_FILES_REMOTE:-}" ]; then mode=offsite
  else mode=local; log "BACKUP_RCLONE_REMOTE and LIBRARY_FILES_REMOTE are not both set: drilling the LOCAL backup"; fi
fi
copy="$BACKUP_DIR/files"
case "$mode" in
  local)
    src=$(find "$BACKUP_DIR" -maxdepth 1 -name 'library-*.dump.gpg' -printf '%T@ %p\n' 2>/dev/null | sort -rn | head -1 | cut -d' ' -f2- || true)
    [ -n "$src" ] || fail "no backup in $BACKUP_DIR" ;;
  offsite)
    { [ -n "${BACKUP_RCLONE_REMOTE:-}" ] && [ -n "${LIBRARY_FILES_REMOTE:-}" ]; } || fail "--offsite needs BACKUP_RCLONE_REMOTE and LIBRARY_FILES_REMOTE"
    newest=$(rclone lsf "$BACKUP_RCLONE_REMOTE" --include 'library-*.dump.gpg' 2>/dev/null | sort | tail -1 || true)
    [ -n "$newest" ] || fail "no backup at $BACKUP_RCLONE_REMOTE"
    rclone copy "$BACKUP_RCLONE_REMOTE/$newest" "$work" --no-traverse || fail "could not fetch $newest"
    rclone copy "$BACKUP_RCLONE_REMOTE/${newest%.dump.gpg}.manifest" "$work" --no-traverse || fail "could not fetch the manifest of $newest"
    src="$work/$newest"
    copy="$LIBRARY_FILES_REMOTE"
    log "fetched $newest from $BACKUP_RCLONE_REMOTE" ;;
esac
[ -f "$src" ] || fail "no such backup: $src"
manifest="${src%.dump.gpg}.manifest"
[ -f "$manifest" ] || fail "$(basename "$src") has no manifest beside it ($(basename "$manifest")): backup.sh keeps them together"
log "drilling $(basename "$src") (database image $PG_IMAGE, files from $copy)"

PASSPHRASE=""
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ]; then PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE")
elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then PASSPHRASE=$BACKUP_PASSPHRASE; fi
[ -n "$PASSPHRASE" ] || fail "no BACKUP_PASSPHRASE_FILE to decrypt the backup with"
dump="$work/restore.dump"
printf '%s' "$PASSPHRASE" | gpg --batch --quiet --passphrase-fd 0 --decrypt -o "$dump" "$src" 2>/dev/null \
  || fail "decryption failed (wrong passphrase, or a damaged file)"

# ── 2. a throwaway Postgres, and the restore ────────────────────────────────────────────────
docker run -d --name "$cname" --label "$LABEL" -e POSTGRES_USER=library -e POSTGRES_PASSWORD=verify -e POSTGRES_DB=library "$PG_IMAGE" >/dev/null
ready=""
for _ in $(seq 1 60); do
  # A real query against the named database, not pg_isready (initdb's temporary server answers that).
  if docker exec "$cname" psql -U library -d library -tAc 'SELECT 1' >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[ -n "$ready" ] || fail "the throwaway database never became ready"
t0=$(date +%s)
if ! docker exec -i "$cname" pg_restore -U library -d library --no-owner --no-privileges --exit-on-error < "$dump" 2>"$work/restore.err"; then
  sed 's/^/    /' "$work/restore.err" | head -20
  fail "pg_restore did not complete: the dump is incomplete or damaged"
fi
restore_s=$(( $(date +%s) - t0 ))
q() { docker exec "$cname" psql -U library -d library -v ON_ERROR_STOP=1 -tAc "$1"; }

# ── 3. Library's schema ─────────────────────────────────────────────────────────────────────
migrations=$(q "SELECT count(*) FROM schema_migrations" 2>/dev/null) || fail "no schema_migrations: not a migrated Library database"
[ "${migrations:-0}" -ge "$MIN_MIGRATIONS" ] || fail "schema_migrations has ${migrations:-0} rows (< $MIN_MIGRATIONS)"
for t in organisations users spaces pages versions blobs blob_refs doc_state doc_updates clashes file_texts job_outbox audit; do
  [ "$(q "SELECT to_regclass('public.$t') IS NOT NULL")" = t ] || fail "table $t is missing from the restore"
done
pages=$(q "SELECT count(*) FROM pages")
versions=$(q "SELECT count(*) FROM versions")

# ── 4. the manifest is the dump's ───────────────────────────────────────────────────────────
# Every other product's files (0074) are referrers too, where the restored schema has them.
objects=""
[ "$(q "SELECT to_regclass('public.suite_objects') IS NOT NULL")" = t ] && objects=" UNION SELECT hash FROM suite_objects"
q "SELECT hash FROM blob_refs UNION SELECT blob_hash FROM versions WHERE blob_hash IS NOT NULL$objects" | sort -u > "$work/referenced"
sort -u "$manifest" > "$work/manifest"
if ! cmp -s "$work/referenced" "$work/manifest"; then
  log "the restored database refers to $(wc -l < "$work/referenced") file(s), the manifest names $(wc -l < "$work/manifest"):"
  diff "$work/manifest" "$work/referenced" | grep '^[<>]' | head -10 | sed 's/^/    /' || true
  fail "the manifest beside $(basename "$src") does not name the files its dump refers to"
fi
files=$(wc -l < "$work/manifest")

# ── 5. every file is in the copy ────────────────────────────────────────────────────────────
bad=0; hashed=0
if [ "$mode" = offsite ]; then
  rclone lsf -R --files-only "$copy/blobs" 2>/dev/null | sed 's|.*/||' | sort -u > "$work/listed" || fail "could not list $copy/blobs"
  while IFS= read -r h; do log "missing off the box: $h"; bad=$((bad + 1)); done < <(comm -23 "$work/manifest" "$work/listed")
  while IFS= read -r h; do
    got=$(rclone cat "$copy/blobs/${h:0:2}/$h" 2>/dev/null | sha256sum | cut -d' ' -f1)
    hashed=$((hashed + 1))
    [ "$got" = "$h" ] || { log "off the box, $h hashes to $got"; bad=$((bad + 1)); }
  done < <(comm -12 "$work/manifest" "$work/listed" | shuf -n "$SAMPLE")
else
  while IFS= read -r h; do
    f="$copy/blobs/${h:0:2}/$h"
    if [ ! -f "$f" ]; then log "missing from the copy: $h"; bad=$((bad + 1)); continue; fi
    got=$(sha256sum < "$f" | cut -d' ' -f1)
    hashed=$((hashed + 1))
    [ "$got" = "$h" ] || { log "the copy of $h hashes to $got"; bad=$((bad + 1)); }
  done < "$work/manifest"
fi
[ "$bad" -eq 0 ] || fail "$bad of the $files file(s) the database refers to are missing or damaged in $copy"

detail="$migrations migrations, $pages pages, $versions versions, $files files ($hashed hashed) from $copy, restore ${restore_s}s"
stamp ok "$detail"
log "OK: $detail. The backup is restorable."
