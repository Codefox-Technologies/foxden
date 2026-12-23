#!/usr/bin/env bash
# Nightly encrypted, off-site backup for Sechura Work: the database AND the
# files (attachments, rendered documents, exports).
#
# Cron (root), installed by the deploy. Both streams go to the log, this box
# runs no MTA, so cron's MAILTO is a mail spool nobody reads; the log is the
# record and BACKUP_ALERT_CMD is the active channel:
#   5 2 * * * /opt/sechura/deploy/backup.sh >> /var/log/sechura-backup.log 2>&1
#
# Flow, for each of two artifacts: dump/archive -> sanity-gate -> gpg-encrypt
# (AES256) -> copy off-site via rclone -> prune old copies locally and off-site.
# Pair it with deploy/restore-verify.sh, which proves both can be restored.
#
# **Two artifacts, because a pg_dump alone does not restore this product.**
# Attachments, rendered documents and export files live on a local disk
# volume (STORAGE_DIR -> the `sechura-data` volume) and the database stores
# only their storage keys. Restore the dump on its own and every file on every
# record is a link to nothing, which is the kind of loss you discover from a
# person, not from a monitor.
#
# The files are read through the running `app` container rather than off the
# host, because they live in a Docker named volume: the host path is under
# /var/lib/docker/volumes/<project>_sechura-data/_data, and hardcoding that
# means guessing the compose project prefix and reaching into Docker's own
# storage. `docker compose exec` is how this script already reaches Postgres.
#
# Configure in /opt/sechura/.env (the same file compose reads):
#   BACKUP_PASSPHRASE_FILE=/opt/sechura/secrets/backup.pass   # chmod 600, root-only
#   BACKUP_RCLONE_REMOTE=s3sechura:sechura-backups/db             # run `rclone config` first
#   BACKUP_KEEP_DAYS=14                                           # optional (default 14)
#   BACKUP_ALERT_CMD='curl -fsS -m10 https://hc-ping.com/<id>/fail'   # run on failure ($BACKUP_ALERT_MSG set)
#   BACKUP_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'    # run on success (dead-man's switch)
#
# ponytail: gpg symmetric (not age), gpg is already on the box, gives authenticated
# encryption, and a dump is decryptable anywhere with just the passphrase.
set -euo pipefail
umask 077   # dumps hold the whole DB in the clear until encrypted, never world-readable.

# The install dir this script was staged into (deploy/ sits one level below
# the compose file), so the same file is right wherever it is staged, the
# fleet box's /opt/sechura or a `foxden init` install dir. An explicit COMPOSE_DIR in
# the environment still wins.
COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}

log()    { echo "$(date -Is) backup: $*"; }
fail()   { echo "$(date -Is) backup: FATAL: $*" >&2; exit 1; }
notify() { [ -n "${BACKUP_ALERT_CMD:-}" ] && BACKUP_ALERT_MSG="$*" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true; }

# Never leave plaintext behind, and shout on any failure (cron mail can't see a
# swallowed log; an alert command, if set, is the active channel).
#
# A list rather than one `raw`, because there are two plaintexts now and a run
# that dies between them must still not leave either on disk.
plaintexts=()
on_exit() {
  local rc=$? p
  if [ "$rc" -ne 0 ]; then
    # Shred the working plaintext ONLY on failure. On a successful
    # unencrypted run the plaintext IS the artifact, shredding it here
    # deleted every backup this script has ever "successfully" taken,
    # while still logging `ok:`.
    # The encrypted path already shreds the plaintext itself inside
    # encrypt(), so nothing is left behind there either way.
    for p in ${plaintexts+"${plaintexts[@]}"}; do
      [ -e "$p" ] && { shred -u "$p" 2>/dev/null || rm -f "$p"; }
    done
    echo "$(date -Is) backup: run FAILED (rc=$rc) on $(hostname)" >&2
    notify "sechura backup FAILED rc=$rc host=$(hostname)"
  fi
}
trap on_exit EXIT

# Cron runs with a bare environment, so pull the BACKUP_* config out of the deploy
# .env ourselves. Parsed, never executed (a stray value can't run); the real
# environment wins (keeps the self-test overridable). Handles a final line with no
# trailing newline and trims surrounding whitespace on key and value.
load_backup_env() {
  local f="$COMPOSE_DIR/.env" k v
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"   # trim key
    case "$k" in
      BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|BACKUP_RCLONE_REMOTE|BACKUP_KEEP_DAYS|BACKUP_ALERT_CMD|BACKUP_HEARTBEAT_CMD)
        [ -n "${!k:-}" ] && continue                                # real env wins
        v=${v%%$'\r'}                                               # drop CR
        v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"  # trim value
        v=${v#\"}; v=${v%\"}; v=${v#\'}; v=${v%\'}                  # unquote
        export "$k=$v" ;;
    esac
  done < "$f"
}
load_backup_env

DB_SERVICE=${DB_SERVICE:-db}
PGUSER=${PGUSER:-sechura}
PGDATABASE=${PGDATABASE:-sechura}
BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}
# `-f docker-compose.deploy.yml` explicitly. Compose only auto-discovers
# compose.yaml / compose.yml / docker-compose.yaml / docker-compose.yml, and
# the deploy ships this box exactly one file, `docker-compose.deploy.yml`.
# Without the flag a bare `docker compose exec` here exits with "no
# configuration file provided: not found" and the whole script dies at its
# first data command, producing nothing while looking like a config problem.
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.deploy.yml}

# How to reach pg_dump. Prod default runs it inside the db container; the self-test
# overrides this to a plain `docker exec` against a throwaway container. Left
# unquoted on purpose so the words split into argv.
DB_EXEC=${BACKUP_DB_EXEC:-docker compose -f $COMPOSE_FILE exec -T $DB_SERVICE}
# Same seam for the uploads volume, the `app` service is the only one that
# mounts it (docker-compose.deploy.yml), and the self-test points this at a
# throwaway container the same way.
#
# `-u root` because a backup must not be defeated by file ownership. The image
# runs as the unprivileged `sechura` user and the volume is chowned to it, so this
# is belt-and-braces, but a single root-owned file left by an old fix would
# otherwise make busybox tar exit non-zero and abort the deploy, or worse, skip
# it quietly. Reading is all it does.
APP_SERVICE=${APP_SERVICE:-app}
UPLOADS_PATH=${UPLOADS_PATH:-/data}
FILES_EXEC=${BACKUP_FILES_EXEC:-docker compose -f $COMPOSE_FILE exec -T -u root $APP_SERVICE}

# Passphrase: a root-only file wins over an inline var. If a file is named but
# missing/empty that's a misconfiguration, fail loudly rather than silently
# producing an unencrypted, un-shipped backup.
PASSPHRASE=""
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then
  [ -s "$BACKUP_PASSPHRASE_FILE" ] || fail "BACKUP_PASSPHRASE_FILE=$BACKUP_PASSPHRASE_FILE is missing or empty: refusing to run an unencrypted backup"
  PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE")
elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  PASSPHRASE=$BACKUP_PASSPHRASE
fi

# Fail closed when NO passphrase is configured at all.
#
# A set-but-empty BACKUP_PASSPHRASE_FILE has always been refused above; an
# absent one used to fall straight through and write a plaintext dump of the
# whole database, silently, on the nightly cron. The two cases are the same
# mistake and deserve the same answer. BACKUP_ALLOW_PLAINTEXT=1 is the
# explicit opt-out for a box where that is genuinely wanted (a scratch
# environment, a restore drill), it has to be typed, which is the point.
if [ -z "$PASSPHRASE" ] && [ "${BACKUP_ALLOW_PLAINTEXT:-0}" != "1" ]; then
  fail "no BACKUP_PASSPHRASE_FILE or BACKUP_PASSPHRASE is set: refusing to write an unencrypted backup (set BACKUP_ALLOW_PLAINTEXT=1 if that is really what you want)"
fi

mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
cd "$COMPOSE_DIR"

STAMP=$(date +%Y%m%d-%H%M%S)

# Encrypt one plaintext artifact and echo the file to keep and ship. Shreds the
# plaintext on success. A helper rather than the block written twice: the two
# artifacts differ only in how they are produced, never in how they are
# protected, and two copies of this would be two places to forget the shred.
encrypt() {
  local plain=$1
  if [ -z "$PASSPHRASE" ]; then printf '%s' "$plain"; return 0; fi
  # Written to `.part` and renamed only once gpg exits clean. A run killed
  # mid-encryption must not leave a truncated file under a name that looks like
  # a backup, restore-verify takes the NEWEST artifact, so a partial would
  # shadow the good one from the night before and turn a successful backup into
  # a failing verify.
  # Every step is checked by hand, because `set -e` does NOT reach inside this
  # function: it runs in the command substitution of an assignment
  # (`db_final=$(encrypt ...)`), and bash does not propagate -e into one. A
  # failed gpg or mv used to leave `printf` as the last command, so the
  # function returned 0 and the caller logged `encrypted ->` and `ok:` for an
  # artifact that was never written. Observed on the CRM box 22-23 Aug 2026,
  # where a duplicate cron made two runs race and gpg fail nightly.
  printf '%s' "$PASSPHRASE" | gpg --batch --quiet --yes \
    --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$plain.gpg.part" "$plain" \
    || { rm -f "$plain.gpg.part"; return 1; }
  mv -f "$plain.gpg.part" "$plain.gpg" || return 1
  shred -u "$plain" 2>/dev/null || rm -f "$plain"
  printf '%s' "$plain.gpg"
}

# Copy one artifact off-site, encrypted only. Unencrypted never leaves the box.
offsite() {
  local artifact=$1 is_encrypted=$2
  # An unset remote is not "nothing to do", it is the one gap that makes every
  # other guarantee in this script worthless against box loss. Record it so the
  # tail can refuse to report success (see the heartbeat block at the bottom).
  if [ -z "${BACKUP_RCLONE_REMOTE:-}" ]; then
    OFFSITE_MISSING=yes
    return 0
  fi
  if [ "$is_encrypted" != "yes" ]; then
    log "WARNING: off-site skipped for $(basename "$artifact"): refusing to upload unencrypted."
    return 0
  fi
  rclone copy "$artifact" "$BACKUP_RCLONE_REMOTE" --no-traverse
  # The artifact, never the remote: an inline rclone connection string carries
  # its access keys, and this line goes to a log any user on the box can read.
  log "off-site -> BACKUP_RCLONE_REMOTE/$(basename "$artifact")"
}

if [ -z "$PASSPHRASE" ]; then
  # ponytail: never silently ship plaintext off-site. Keep local copies (no worse
  # than the old behaviour), but refuse to upload and shout so the gap gets fixed.
  log "WARNING: no BACKUP_PASSPHRASE[_FILE] set: backups are UNENCRYPTED and stay local only."
  encrypted=no
else
  encrypted=yes
fi
[ -n "${BACKUP_RCLONE_REMOTE:-}" ] || log "WARNING: BACKUP_RCLONE_REMOTE unset: no off-site copy (local-only backup)."

# ── 1. the database ──────────────────────────────────────────────────────────
# Each artifact is shipped as soon as it is good, rather than both at the end.
# Under `set -e` a failure in the uploads half would otherwise abort the run
# before the off-site block and leave the night's encrypted database dump
# sitting only on the box, the uploads failing must not cost the database its
# copy off-site.
raw="$BACKUP_DIR/sechura-$STAMP.dump"
plaintexts+=("$raw")

# shellcheck disable=SC2086
$DB_EXEC pg_dump -U "$PGUSER" --format=custom "$PGDATABASE" > "$raw"

# Sanity-gate before we trust this file: a non-empty, real custom-format archive
# (catches a 0-byte dump, an HTML/error body, or a write truncated at the head).
# Full-data completeness is proven separately by restore-verify.sh.
[ -s "$raw" ] || fail "pg_dump produced an empty file"
head -c5 "$raw" | grep -q '^PGDMP' || fail "dump is not a valid custom-format archive (no PGDMP header)"
log "dumped $(basename "$raw") ($(du -h "$raw" | cut -f1))"

db_final=$(encrypt "$raw") \
  || fail "encryption of $(basename "$raw") failed: refusing to record this run as a backup"
[ "$db_final" != "$raw" ] && log "encrypted -> $(basename "$db_final")"
offsite "$db_final" "$encrypted"

# ── 2. the uploaded files ────────────────────────────────────────────────────
# `tar -cf -` streamed out of the app container, not `docker cp`: no temporary
# copy inside the container, and an empty uploads directory still produces a
# valid (small) archive rather than an error.
raw_files="$BACKUP_DIR/sechura-data-$STAMP.tar"
plaintexts+=("$raw_files")

# shellcheck disable=SC2086
$FILES_EXEC tar -cf - -C "$UPLOADS_PATH" . > "$raw_files"

# Same shape of gate as the dump: non-empty, and a tar the tool can actually
# read to the end. `tar -t` walks every header, so a stream truncated part-way
# through fails here rather than at restore time.
[ -s "$raw_files" ] || fail "uploads archive is empty: is $UPLOADS_PATH mounted in the $APP_SERVICE container?"
tar -tf "$raw_files" >/dev/null 2>&1 || fail "uploads archive is not a readable tar (truncated or an error body)"
log "archived $(basename "$raw_files") ($(du -h "$raw_files" | cut -f1), $(tar -tf "$raw_files" | grep -cv '/$') files)"

files_final=$(encrypt "$raw_files") \
  || fail "encryption of $(basename "$raw_files") failed: refusing to record this run as a backup"
[ "$files_final" != "$raw_files" ] && log "encrypted -> $(basename "$files_final")"
offsite "$files_final" "$encrypted"

# ── 3. retention, local and off-site ─────────────────────────────────────────
if [ -n "${BACKUP_RCLONE_REMOTE:-}" ] && [ "$encrypted" = "yes" ]; then
  rclone delete "$BACKUP_RCLONE_REMOTE" --min-age "${KEEP_DAYS}d" \
    --include 'sechura-*.dump.gpg' --include 'sechura-data-*.tar.gpg' 2>/dev/null || true
fi

# Local retention. Two globs, disjoint: `sechura-*.dump*` cannot match an
# uploads archive and vice versa, so neither can prune the other's artifact.
find "$BACKUP_DIR" \( -name 'sechura-*.dump*' -o -name 'sechura-data-*.tar*' \) \
  -mtime +"$KEEP_DAYS" -delete
log "ok: $(basename "$db_final") + $(basename "$files_final")"
# The dead-man's switch fires only for a backup that actually left the box.
# A local-only copy is not protection against losing the VM, and the whole
# value of a heartbeat is that its ABSENCE pages someone, so a run that never
# reached an off-site remote must not send one. With BACKUP_RCLONE_REMOTE unset
# this stack therefore reads as DOWN upstream, which is exactly true: nothing
# leaves this disk. Configure the remote (four .env lines) and it goes green.
# docs/2026-09-03-box-loss-remediation.md
if [ "${OFFSITE_MISSING:-no}" = yes ]; then
  log "WARNING: BACKUP_RCLONE_REMOTE is unset: this backup is LOCAL ONLY and does not survive box loss. Success heartbeat deliberately suppressed."
  notify "sechura backup is LOCAL ONLY: no off-site remote configured host=$(hostname)"
else
  [ -n "${BACKUP_HEARTBEAT_CMD:-}" ] && sh -c "$BACKUP_HEARTBEAT_CMD" >/dev/null 2>&1 || true
fi
