#!/usr/bin/env bash
# Cape's backups: the database every hour, the recordings every 15 minutes,
# and a nightly check that the off-box recordings are the same bytes (plan 08
# P5, review plan changes 3 and 4). The fleet design (Pampas' backup.sh: dump
# -> sanity gate -> fail-closed gpg -> rclone -> prune) for the database; the
# recordings are NOT tarred (a year of them would not fit twice on this disk)
# but copied file by file to an rclone CRYPT remote, never `sync`, never
# deleting on the remote.
#
#   backup.sh                      the database: pg_dump, encrypt, copy off-box, prune
#   backup.sh --recordings         copy new files under CAPE_DATA_DIR to CAPE_RECORDINGS_REMOTE
#   backup.sh --verify-recordings  `rclone cryptcheck` every local file against the remote
#
# Cron (root), installed by cape-deploy.yml through install-backup-schedule.
# Both streams go to the log: this box runs no MTA, so cron mail is a spool
# nobody reads; the log is the record and BACKUP_ALERT_CMD the active channel.
#   15 * * * *    deploy/backup.sh                     >> /var/log/cape-backup.log
#   */15 * * * *  deploy/backup.sh --recordings        >> /var/log/cape-recordings.log
#   45 1 * * *    deploy/backup.sh --verify-recordings >> /var/log/cape-recordings.log
#
# WHILE R2 DOES NOT EXIST YET (Dorian configures it after the first deploy):
# an unset BACKUP_RCLONE_REMOTE keeps the encrypted dumps on this box and
# withholds the success heartbeat (a local copy does not survive losing the
# box; the fleet rule since 3 Sep 2026); an unset CAPE_RECORDINGS_REMOTE makes
# the recordings modes log a warning and exit 0. Neither fails, and neither
# alerts more than once a night. A missing passphrase DOES fail: this never
# writes an unencrypted dump of a call centre's database.
#
# Configure in /opt/cape/.env (the same file compose reads):
#   BACKUP_PASSPHRASE_FILE=/opt/cape/secrets/backup.pass        # chmod 600, root; ESCROW it
#   BACKUP_RCLONE_REMOTE=r2:acme-fleet-backups/cape             # dumps (already gpg-encrypted)
#   CAPE_RECORDINGS_REMOTE=cape-recordings:                     # an rclone CRYPT remote over R2
#   BACKUP_KEEP_DAYS=14            optional: the 01:xx dump, kept this long
#   BACKUP_HOURLY_KEEP_HOURS=48    optional: every other hourly dump, kept this long
#   BACKUP_ALERT_CMD='curl -fsS -m10 https://hc-ping.com/<id>/fail'   # on failure ($BACKUP_ALERT_MSG set)
#   BACKUP_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'    # on an off-box success
#
# Each mode stamps /data/.backup/<mode>.json on the recordings volume (when,
# what, where to) for Settings → Provider's "Recordings backed up" row to read
# (plan 08 P5 "the stamp"; lib/recording/backup-stamps.ts reads it — the app
# is never given CAPE_RECORDINGS_REMOTE, so the stamp is how it knows).
set -euo pipefail
umask 077

MODE=db
case "${1:-}" in
  "") ;;
  --recordings) MODE=recordings ;;
  --verify-recordings) MODE=verify ;;
  *) echo "usage: $0 [--recordings | --verify-recordings]" >&2; exit 2 ;;
esac

COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}
TAG_WORD=$([ "$MODE" = db ] && echo backup || echo recordings)
log()    { echo "$(date -Is) $TAG_WORD: $*"; }
fail()   { echo "$(date -Is) $TAG_WORD: FATAL: $*" >&2; exit 1; }
notify() { if [ -n "${BACKUP_ALERT_CMD:-}" ]; then BACKUP_ALERT_MSG="$*" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true; fi; }

plaintexts=()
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
# invoked by the EXIT trap: SC2329 on shellcheck >=0.10, SC2317 on 0.9 (CI's apt build)
# shellcheck disable=SC2317,SC2329
on_exit() {
  local rc=$? p
  write_offsite_state
  if [ "$rc" -ne 0 ]; then
    for p in ${plaintexts+"${plaintexts[@]}"}; do
      [ -e "$p" ] && { shred -u "$p" 2>/dev/null || rm -f "$p"; }
    done
    echo "$(date -Is) $TAG_WORD: run FAILED (rc=$rc, mode $MODE) on $(hostname)" >&2
    notify "cape $MODE backup FAILED rc=$rc host=$(hostname)"
  fi
}
trap on_exit EXIT

# Cron runs with a bare environment: read our keys out of .env. Parsed, never
# executed; the real environment wins (Pampas' loader).
load_backup_env() {
  local f="$COMPOSE_DIR/.env" k v
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    case "$k" in
      BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|BACKUP_RCLONE_REMOTE|BACKUP_KEEP_DAYS|BACKUP_HOURLY_KEEP_HOURS|BACKUP_ALERT_CMD|BACKUP_HEARTBEAT_CMD|CAPE_RECORDINGS_REMOTE|CAPE_DATA_DIR|BOX_POSTGRES)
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

# One run per mode at a time: a first recordings copy can outlast 15 minutes.
exec 9>"/run/lock/cape-backup-$MODE.lock"
flock -n 9 || { log "the previous $MODE run is still going — skipping this one"; trap - EXIT; exit 0; }

stamp_json() { # stamp_json <mode> <json body>: best effort, never fails a backup
  local dir="${CAPE_DATA_DIR:-}/.backup"
  [ -n "${CAPE_DATA_DIR:-}" ] && [ -f "$CAPE_DATA_DIR/.cape-volume" ] || return 0
  { mkdir -p "$dir" && chmod 755 "$dir" \
      && printf '%s\n' "$2" > "$dir/$1.json.part" && chmod 644 "$dir/$1.json.part" \
      && mv -f "$dir/$1.json.part" "$dir/$1.json"; } 2>/dev/null || log "WARNING: could not write $dir/$1.json"
}

# ── recordings: copy, or check the copy ─────────────────────────────────────
if [ "$MODE" != db ]; then
  [ -n "${CAPE_DATA_DIR:-}" ] || fail "CAPE_DATA_DIR is unset in $COMPOSE_DIR/.env — there is no recordings volume to copy"
  # Plan 08 P5: never read an unmounted mountpoint as "no recordings".
  [ -f "$CAPE_DATA_DIR/.cape-volume" ] || fail "$CAPE_DATA_DIR/.cape-volume is missing — the recordings volume is not mounted"
  if [ -z "${CAPE_RECORDINGS_REMOTE:-}" ]; then
    log "WARNING: CAPE_RECORDINGS_REMOTE is unset — recordings are NOT copied off this box (R2 not configured yet). Nothing done."
    exit 0
  fi
  # What is not a recording or an upload: the stamps, the sentinel.
  filters=(--exclude '/.backup/**' --exclude '/.cape-volume')
  started=$(date -Is)
  if [ "$MODE" = recordings ]; then
    # copy, never sync: a file deleted here (retention, or a disk fault) is
    # never deleted there. --no-traverse: list only what is new here.
    rclone copy "$CAPE_DATA_DIR" "$CAPE_RECORDINGS_REMOTE" "${filters[@]}" --no-traverse --stats-one-line --stats 0 \
      || fail "rclone copy to $CAPE_RECORDINGS_REMOTE failed"
    # A box that has taken no call yet has no recordings/ (pipefail would fail the whole run).
    files=$({ find "$CAPE_DATA_DIR/recordings" -type f 2>/dev/null || true; } | wc -l)
    stamp_json recordings "{\"at\":\"$started\",\"remote\":\"$CAPE_RECORDINGS_REMOTE\",\"localFiles\":$files}"
    log "ok: copied to $CAPE_RECORDINGS_REMOTE ($files recordings on the volume)"
  else
    # Review plan change 4: against a crypt remote `--checksum` silently falls
    # back to size; cryptcheck encrypts each local file's hash with the
    # remote's nonce and compares. --one-way: a file retention deleted here is
    # not a mismatch.
    rclone cryptcheck "$CAPE_DATA_DIR" "$CAPE_RECORDINGS_REMOTE" "${filters[@]}" --one-way \
      || fail "rclone cryptcheck found files that are missing or differ on $CAPE_RECORDINGS_REMOTE"
    stamp_json verify "{\"at\":\"$started\",\"remote\":\"$CAPE_RECORDINGS_REMOTE\",\"result\":\"ok\"}"
    log "ok: every local file matches $CAPE_RECORDINGS_REMOTE (cryptcheck)"
  fi
  exit 0
fi

# ── the database ────────────────────────────────────────────────────────────
COMPOSE_FILE=${COMPOSE_FILE:-docker-compose.deploy.yml}
if [ -n "${BOX_POSTGRES:-}" ]; then
  # The box's one Postgres (BOX_POSTGRES, set by box-postgres.sh adopt): dumped as the database's owner.
  DB_EXEC=${BACKUP_DB_EXEC:-docker exec -i $BOX_POSTGRES}
else
  DB_EXEC=${BACKUP_DB_EXEC:-docker compose -f $COMPOSE_FILE exec -T db}
fi
BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}
HOURLY_KEEP_HOURS=${BACKUP_HOURLY_KEEP_HOURS:-48}
# The 01:xx run is the night's dump, kept KEEP_DAYS; the rest are hourly, kept
# HOURLY_KEEP_HOURS (review plan change 3: hourly while the database is small).
NIGHTLY_HOUR=${BACKUP_NIGHTLY_HOUR:-01}

PASSPHRASE=""
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then
  [ -s "$BACKUP_PASSPHRASE_FILE" ] || fail "BACKUP_PASSPHRASE_FILE=$BACKUP_PASSPHRASE_FILE is missing or empty — refusing to run an unencrypted backup"
  PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE")
elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  PASSPHRASE=$BACKUP_PASSPHRASE
fi
[ -n "$PASSPHRASE" ] || fail "no BACKUP_PASSPHRASE_FILE is set in $COMPOSE_DIR/.env — refusing to write an unencrypted dump"

mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
cd "$COMPOSE_DIR"
STAMP=$(date +%Y%m%d-%H%M%S)
nightly=no; [ "$(date +%H)" = "$NIGHTLY_HOUR" ] && nightly=yes

raw="$BACKUP_DIR/cape-$STAMP.dump"
plaintexts+=("$raw")
# shellcheck disable=SC2086  # DB_EXEC is a word list on purpose
$DB_EXEC pg_dump -U cape --format=custom cape > "$raw"
[ -s "$raw" ] || fail "pg_dump produced an empty file"
head -c5 "$raw" | grep -q '^PGDMP' || fail "dump is not a custom-format archive (no PGDMP header)"
log "dumped $(basename "$raw") ($(du -h "$raw" | cut -f1))"

# Fail-closed by hand: `set -e` does not reach into a command substitution
# (Pampas' encrypt(), and why it is written this way).
printf '%s' "$PASSPHRASE" | gpg --batch --quiet --yes --passphrase-fd 0 --cipher-algo AES256 \
    --symmetric -o "$raw.gpg.part" "$raw" \
  || { rm -f "$raw.gpg.part"; fail "encryption of $(basename "$raw") failed"; }
mv -f "$raw.gpg.part" "$raw.gpg" || fail "could not move the encrypted dump into place"
shred -u "$raw" 2>/dev/null || rm -f "$raw"
final="$raw.gpg"
log "encrypted -> $(basename "$final")"

offbox=no
if [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
  offsite_copy "$final" "$BACKUP_RCLONE_REMOTE" --no-traverse || fail "rclone copy to $BACKUP_RCLONE_REMOTE failed"
  OFFSITE_RESULT=ok
  offbox=yes
  log "off-box -> $BACKUP_RCLONE_REMOTE/$(basename "$final")"
  # Retention off-box: hourly dumps older than HOURLY_KEEP_HOURS, except the
  # nightly ones; every dump older than KEEP_DAYS.
  rclone delete "$BACKUP_RCLONE_REMOTE" --min-age "${HOURLY_KEEP_HOURS}h" \
    --filter "- cape-????????-${NIGHTLY_HOUR}????.dump.gpg" --filter '+ cape-*.dump.gpg' --filter '- *' 2>/dev/null || true
  rclone delete "$BACKUP_RCLONE_REMOTE" --min-age "${KEEP_DAYS}d" --include 'cape-*.dump.gpg' 2>/dev/null || true
fi

# Retention here, the same rule.
find "$BACKUP_DIR" -maxdepth 1 -name 'cape-*.dump*' ! -name "cape-????????-${NIGHTLY_HOUR}????.dump*" \
  -mmin +$((HOURLY_KEEP_HOURS * 60)) -delete
find "$BACKUP_DIR" -maxdepth 1 -name 'cape-*.dump*' -mtime +"$KEEP_DAYS" -delete

stamp_json db "{\"at\":\"$(date -Is)\",\"file\":\"$(basename "$final")\",\"offbox\":$([ "$offbox" = yes ] && echo true || echo false)}"
log "ok: $(basename "$final")"

if [ "$offbox" = yes ]; then
  if [ -n "${BACKUP_HEARTBEAT_CMD:-}" ]; then sh -c "$BACKUP_HEARTBEAT_CMD" >/dev/null 2>&1 || true; fi
else
  # The fleet rule: a local copy is not protection against losing the box, so
  # no heartbeat. Alert once a night, not every hour, while R2 is pending.
  log "WARNING: BACKUP_RCLONE_REMOTE is unset, so this dump is LOCAL ONLY and does not survive losing the box. Heartbeat withheld."
  [ "$nightly" = yes ] && notify "cape database backup is LOCAL ONLY: no off-box remote configured host=$(hostname)"
fi
# 17 Nov 2026 (CC-40, Dorian's fresh-install report): this run is the database only. While nothing can copy the recordings
# (no disk of their own, or no remote for --recordings), say so beside the "ok", so a box with only this nightly line
# (foxden init's) does not read it as everything being backed up.
if [ -z "${CAPE_DATA_DIR:-}" ] || [ -z "${CAPE_RECORDINGS_REMOTE:-}" ]; then
  log "NOTE: recordings are NOT in this backup and nothing copies them off this box until CAPE_DATA_DIR and CAPE_RECORDINGS_REMOTE are set (foxden config set CAPE_DATA_DIR <disk> --product cape; foxden config set CAPE_RECORDINGS_REMOTE <remote> --product cape) and backup.sh --recordings is scheduled"
fi
exit 0
