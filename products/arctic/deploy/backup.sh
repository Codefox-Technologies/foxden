#!/usr/bin/env bash
# Nightly encrypted, off-site backup for Arctic — the meeting database.
#
# The sibling of products/{pulse,crm,corsac,admin}/deploy/backup.sh: one backup
# design across the fleet, one thing to learn, one thing to audit. Same env
# vars, same gates, same failure modes.
#
# **Two stores, one of them live.** Arctic keeps its data in Postgres (the
# `db` service) since the Postgres build. Before that it was one SQLite file on
# the recall-data volume, and that file stays on every upgraded box: the first
# Postgres boot imports it and leaves it as the rollback copy. So this script
# asks which store the box is actually running on, backs up that one, and says
# which in the log:
#
#   - `db` is running and holds Arctic's tables -> `pg_dump -Fc` inside it:
#     recall-<stamp>.pgdump[.gpg]. Always this, once the box has moved.
#   - `db` is not running and there is no Postgres volume -> a box that has not
#     moved yet (the deploy that moves it runs this BEFORE the roll): the
#     SQLite snapshot described below, recall-<stamp>.db[.gpg], as before.
#   - `db` is running but empty and the SQLite file is there -> the move was
#     rolled back (the updater restored the empty database and the previous
#     build reads the file again): the SQLite snapshot, said out loud.
#   - a Postgres volume but no running `db` -> refused. The SQLite file on
#     such a box is frozen at the move; snapshotting it and logging `ok:`
#     would be a nightly backup of stale data that looks like a good one.
#
# BACKUP_STORE=pg|sqlite overrides the question, for a drill or a box where
# the answer is known.
#
# Until 2026-08-23 Arctic had no backup of any kind: no script, no cron, no
# artifact, on a database holding 215 meetings, 12,010 transcript segments and
# every calendar connection. It was the only product on the box with nothing.
#
# Cron (root), installed by the deploy:
#   35 1 * * * /opt/codefox-recall/deploy/backup.sh >> /var/log/codefox-recall-backup.log 2>&1
# (01:35, staggered off Fennec 01:15, Pulse 01:20, Corsac 01:25, Admin 01:30.)
#
# Flow: snapshot (pg_dump, or SQLite's online backup) -> sanity-gate ->
# gpg-encrypt (AES256) -> copy off-site via rclone -> prune locally and
# off-site. Pair it with deploy/restore-verify.sh, which proves the newest one
# opens and is intact.
#
# The SQLite half, for a box still on the file:
#
# **`cp recall.db` is not a backup, and that is the whole reason this file
# first existed.** The database runs in WAL mode with a live `recall.db-wal` — 4 MB of
# it on the box the day this was written. A plain copy of `recall.db` is missing
# every write still in that WAL, and copying the three files separately while
# the app writes can tear across them. `sqlite3 .backup` uses the SQLite Online
# Backup API, which is the supported way to snapshot a database that is being
# written to: it takes a consistent point-in-time image, WAL included.
#
# **The volume is mounted READ-WRITE, deliberately**, unlike Corsac's artifact
# volume. The Online Backup API needs to take SQLite's own locks, which means
# creating/updating `-shm`; a read-only mount makes it fail on a WAL database.
# It never modifies user data. The alternative — a read-only `cp` of db+wal+shm
# — is the thing this script exists to avoid.
#
# **`bot-recordings` is NOT backed up, and that is a decision, not an oversight.**
# Those volumes hold meeting MP4s written only when `BOT_RECORD_VIDEO=1`;
# production runs `BOT_RECORD_VIDEO=0`, the newest file in them is from 18 Jul
# 2026, and each bot replica serves its own via `botOrigin`. They are the
# residue of an experiment, not product state. If video recording is ever turned
# on, this decision has to be revisited in the same breath — the meetings would
# then be rows pointing at files nothing protects.
#
# Configure in /opt/codefox-recall/.env (the same file compose reads):
#   BACKUP_PASSPHRASE_FILE=/etc/codefox-recall/backup.pass      # chmod 600, root-only
#   BACKUP_RCLONE_REMOTE=s3recall:acme-recall-backups           # run `rclone config` first
#   BACKUP_KEEP_DAYS=14                                         # optional (default 14)
#   BACKUP_ALERT_CMD='curl -fsS -m10 https://hc-ping.com/<id>/fail'   # on failure ($BACKUP_ALERT_MSG set)
#   BACKUP_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'    # on success (dead-man's switch)
#
# gpg symmetric (not age) — gpg is already on the box, gives authenticated
# encryption, and a snapshot is decryptable anywhere with just the passphrase.
# gpg compresses on the way in, so the snapshot is not gzipped first.
set -euo pipefail
umask 077   # the snapshot holds every transcript in the clear until encrypted.

# The install dir this script was staged into (deploy/ sits one level below
# the compose file), so the same file is right at /opt/codefox-recall on the
# fleet box and at /opt/recall under `foxden init`. An explicit COMPOSE_DIR
# in the environment still wins.
COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}

log()    { echo "$(date -Is) backup: $*"; }
fail()   { echo "$(date -Is) backup: FATAL: $*" >&2; exit 1; }
notify() { [ -n "${BACKUP_ALERT_CMD:-}" ] && BACKUP_ALERT_MSG="$*" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true; }

plaintexts=()
on_exit() {
  local rc=$? p
  if [ "$rc" -ne 0 ]; then
    # Shred the working plaintext ONLY on failure. On a successful
    # unencrypted run the plaintext IS the artifact — shredding it here
    # deleted every backup this script has ever "successfully" taken,
    # while still logging `ok:`. Three stacks (codefox-recall, acme-arctic,
    # codefox-auth) had zero retained backups on 28 Aug 2026 because of
    # this. The encrypted path already shreds the plaintext itself inside
    # encrypt(), so nothing is left behind there either way.
    for p in ${plaintexts+"${plaintexts[@]}"}; do
      [ -e "$p" ] && { shred -u "$p" 2>/dev/null || rm -f "$p"; }
    done
    echo "$(date -Is) backup: run FAILED (rc=$rc) on $(hostname)" >&2
    notify "$(basename "$COMPOSE_DIR") backup FAILED rc=$rc host=$(hostname)"
  fi
}
trap on_exit EXIT

# Cron runs with a bare environment, so pull the config out of the deploy .env
# ourselves. Parsed, never executed; the real environment wins.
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
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}
# The volume name is namespaced by the compose project — `codefox-recall_recall-data`,
# not `recall-data`. The project name is `STACK_NAME` from the deploy .env, NOT
# the directory basename: the compose files default the project to
# `codefox-recall` regardless of where they sit, so on an installer box
# (/opt/recall) the basename derivation resolved `recall_recall-data`, a volume
# that does not exist. Basename stays as the fallback because on the prod boxes
# (/opt/codefox-recall) it yields the identical string it always has.
DATA_VOLUME=${BACKUP_DATA_VOLUME:-${STACK_NAME:-$(basename "$COMPOSE_DIR")}_recall-data}
DB_NAME=${BACKUP_DB_NAME:-recall.db}
# Nothing on the host has a sqlite3 binary and the app image ships only the
# better-sqlite3 bindings, so the CLI comes from a throwaway container. Pinned:
# an unpinned tag makes the recovery tool drift under the artifacts it produced.
SQLITE_IMAGE=${BACKUP_SQLITE_IMAGE:-alpine:3.22}
# The Postgres side: docker-compose.yml's `db` service, user and database
# `arctic`, data on the <project>_arctic-pg volume. The container is found by
# its compose labels rather than through `docker compose`, so the answer does
# not depend on which compose files and .env this run can see.
STACK=${STACK_NAME:-$(basename "$COMPOSE_DIR")}
PG_SERVICE=${BACKUP_PG_SERVICE:-db}
PG_USER=${BACKUP_PG_USER:-arctic}
PG_DB=${BACKUP_PG_DB:-arctic}
PG_VOLUME=${BACKUP_PG_VOLUME:-${STACK}_arctic-pg}

PASSPHRASE=""
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ]; then
  [ -s "$BACKUP_PASSPHRASE_FILE" ] || fail "BACKUP_PASSPHRASE_FILE=$BACKUP_PASSPHRASE_FILE is missing or empty — refusing to run an unencrypted backup"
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
# environment, a restore drill) — it has to be typed, which is the point.
if [ -z "$PASSPHRASE" ] && [ "${BACKUP_ALLOW_PLAINTEXT:-0}" != "1" ]; then
  fail "no BACKUP_PASSPHRASE_FILE or BACKUP_PASSPHRASE is set — refusing to write an unencrypted backup (set BACKUP_ALLOW_PLAINTEXT=1 if that is really what you want)"
fi

mkdir -p "$BACKUP_DIR"; chmod 700 "$BACKUP_DIR"
cd "$COMPOSE_DIR"

STAMP=$(date +%Y%m%d-%H%M%S)

encrypt() {
  local plain=$1
  if [ -z "$PASSPHRASE" ]; then printf '%s' "$plain"; return 0; fi
  # Every step is checked by hand, because `set -e` does NOT reach inside this
  # function: it runs in the command substitution of an assignment
  # (`db_final=$(encrypt ...)`), and bash does not propagate -e into one. A
  # failed gpg or mv would otherwise leave `printf` as the last command, the
  # function would return 0, and the caller would log `ok:` for an artifact that
  # was never written — which is exactly what Fennec's backups did nightly
  # until 23 Aug 2026.
  printf '%s' "$PASSPHRASE" | gpg --batch --quiet --yes \
    --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$plain.gpg.part" "$plain" \
    || { rm -f "$plain.gpg.part"; return 1; }
  mv -f "$plain.gpg.part" "$plain.gpg" || return 1
  shred -u "$plain" 2>/dev/null || rm -f "$plain"
  printf '%s' "$plain.gpg"
}

offsite() {
  local artifact=$1 is_encrypted=$2
  # An unset remote is not "nothing to do" — it is the one gap that makes every
  # other guarantee in this script worthless against box loss. Record it so the
  # tail can refuse to report success (see the heartbeat block at the bottom).
  if [ -z "${BACKUP_RCLONE_REMOTE:-}" ]; then
    OFFSITE_MISSING=yes
    return 0
  fi
  if [ "$is_encrypted" != "yes" ]; then
    log "WARNING: off-site skipped for $(basename "$artifact") — refusing to upload unencrypted."
    return 0
  fi
  rclone copy "$artifact" "$BACKUP_RCLONE_REMOTE" --no-traverse
  log "off-site -> $BACKUP_RCLONE_REMOTE/$(basename "$artifact")"
}

if [ -z "$PASSPHRASE" ]; then
  log "WARNING: no BACKUP_PASSPHRASE[_FILE] set — backups are UNENCRYPTED and stay local only."
  encrypted=no
else
  encrypted=yes
fi
[ -n "${BACKUP_RCLONE_REMOTE:-}" ] || log "WARNING: BACKUP_RCLONE_REMOTE unset — no off-site copy (local-only backup)."

# ── which store is live ─────────────────────────────────────────────────────
pg_cid=$(docker ps -q --filter "label=com.docker.compose.project=$STACK" \
  --filter "label=com.docker.compose.service=$PG_SERVICE" --filter status=running | head -1)
# psql inside the db container, as the database's own user.
pg_q() { docker exec -i "$pg_cid" psql -X -q -t -A -v ON_ERROR_STOP=1 -U "$PG_USER" -d "$PG_DB" -c "$1"; }
sqlite_present() {
  docker volume inspect "$DATA_VOLUME" >/dev/null 2>&1 || return 1
  docker run --rm -v "$DATA_VOLUME:/data:ro" "$SQLITE_IMAGE" test -f "/data/$DB_NAME"
}
store=${BACKUP_STORE:-}
case "$store" in
  pg|sqlite) log "store: $store (BACKUP_STORE)" ;;
  "")
    if [ -n "$pg_cid" ]; then
      has_tables=$(pg_q "select to_regclass('public.meetings') is not null") \
        || fail "could not query Postgres in the $PG_SERVICE container ($pg_cid)"
      if [ "$has_tables" = t ]; then
        store=pg
        log "store: Postgres (the $PG_SERVICE container holds Arctic's tables)"
      elif sqlite_present; then
        store=sqlite
        log "store: SQLite — $PG_SERVICE is running but holds no Arctic tables, and $DB_NAME is in $DATA_VOLUME: the app is still on the file (a move to Postgres that rolled back?)"
      else
        store=pg
        log "store: Postgres (empty: no Arctic tables yet, and no SQLite file either)"
      fi
    elif docker volume inspect "$PG_VOLUME" >/dev/null 2>&1; then
      fail "$PG_VOLUME exists but the $PG_SERVICE container is not running — this box has moved to Postgres, and the SQLite file beside it stopped changing then; refusing to back that up in its place. Start the stack (docker compose up -d), then run this again."
    elif sqlite_present; then
      store=sqlite
      log "store: SQLite (no $PG_SERVICE container or $PG_VOLUME volume yet — this box has not moved to Postgres)"
    else
      fail "no running $PG_SERVICE container and no $DB_NAME in $DATA_VOLUME — nothing to back up (is STACK_NAME=$STACK right?)"
    fi
    ;;
  *) fail "BACKUP_STORE=$store is not pg or sqlite" ;;
esac

if [ "$store" = pg ]; then
  [ -n "$pg_cid" ] || fail "BACKUP_STORE=pg but no running $PG_SERVICE container in project $STACK"
  raw="$BACKUP_DIR/recall-$STAMP.pgdump"
  plaintexts+=("$raw")
  # Written to .part and renamed only once the gates pass, so a dump killed
  # halfway is never mistaken for one by the pruner, restore-verify or foxden.
  plaintexts+=("$raw.part")
  docker exec "$pg_cid" pg_dump -U "$PG_USER" -Fc "$PG_DB" > "$raw.part" \
    || fail "pg_dump failed — no usable backup this run"
  # Same gates as the other Postgres stacks: non-empty, the custom-format
  # magic, and a table of contents pg_restore can read that names Arctic's
  # tables. restore-verify.sh is the deep check (it restores the thing).
  [ -s "$raw.part" ] || fail "pg_dump produced an empty file"
  head -c5 "$raw.part" | grep -q '^PGDMP' || fail "dump is not a custom-format archive (no PGDMP header)"
  toc=$(docker exec -i "$pg_cid" pg_restore -l < "$raw.part") \
    || fail "pg_restore -l could not read the dump's table of contents"
  grep -q ' TABLE DATA public meetings ' <<<"$toc" \
    || fail "the dump's table of contents lists no meetings table — not a dump of Arctic's database"
  mv "$raw.part" "$raw"
  log "snapshot $(basename "$raw") ($(du -h "$raw" | cut -f1), $(grep -c ' TABLE DATA ' <<<"$toc") tables)"
else
  raw="$BACKUP_DIR/recall-$STAMP.db"
  plaintexts+=("$raw")

  # The snapshot, plus its integrity check, inside the container that has the
  # tool. `integrity_check` runs on the COPY, not on production: it is a full
  # structural walk, and the point is to prove the artifact is sound, not to
  # spend minutes reading the live database every night.
  # Runs as root inside the container — `apk add` needs to write /var/lib/apk,
  # so `--user` here is what broke the first version of this script. The artifact
  # is chowned back to the invoking user on the way out, so a manual run by
  # `deploy` does not leave root-owned files in a directory it then cannot prune.
  docker run --rm \
    -v "$DATA_VOLUME:/data" -v "$BACKUP_DIR:/out" \
    -e OWNER="$(id -u):$(id -g)" \
    "$SQLITE_IMAGE" sh -c "
      set -eu
      apk add --no-cache sqlite >/dev/null
      sqlite3 '/data/$DB_NAME' \".backup '/out/recall-$STAMP.db.part'\"
      r=\$(sqlite3 '/out/recall-$STAMP.db.part' 'PRAGMA integrity_check;')
      [ \"\$r\" = ok ] || { echo \"integrity_check said: \$r\" >&2; exit 1; }
      chown \"\$OWNER\" '/out/recall-$STAMP.db.part'
      mv '/out/recall-$STAMP.db.part' '/out/recall-$STAMP.db'
    " || fail "sqlite snapshot failed — no usable backup this run"

  # The container needs the network for that `apk add`. If the box is ever cut
  # off from the alpine mirrors this fails closed rather than producing a bad
  # artifact — the fix is to bake an image that already ships sqlite and point
  # BACKUP_SQLITE_IMAGE at it, not to loosen the gates.

  # Same shape of gate as the Postgres stacks': a non-empty file with the real
  # magic header. `integrity_check` above is the deeper one; this catches a
  # 0-byte file or an error body written where a database should be.
  [ -s "$raw" ] || fail "sqlite .backup produced an empty file"
  head -c15 "$raw" | grep -q '^SQLite format 3' || fail "snapshot is not a SQLite database (no 'SQLite format 3' header)"
  log "snapshot $(basename "$raw") ($(du -h "$raw" | cut -f1))"
fi

db_final=$(encrypt "$raw") \
  || fail "encryption of $(basename "$raw") failed — refusing to record this run as a backup"
[ "$db_final" != "$raw" ] && log "encrypted -> $(basename "$db_final")"
offsite "$db_final" "$encrypted"

if [ -n "${BACKUP_RCLONE_REMOTE:-}" ] && [ "$encrypted" = "yes" ]; then
  rclone delete "$BACKUP_RCLONE_REMOTE" --min-age "${KEEP_DAYS}d" \
    --include 'recall-*.pgdump.gpg' --include 'recall-*.db.gpg' 2>/dev/null || true
fi

# Both kinds age out the same way; `recall.pre-restore-*` (restore.sh's copies)
# never match `recall-*`.
find "$BACKUP_DIR" -maxdepth 1 \( -name 'recall-*.pgdump*' -o -name 'recall-*.db*' \) \
  -mtime +"$KEEP_DAYS" -delete
log "ok: $(basename "$db_final")"
# The dead-man's switch fires only for a backup that actually left the box.
# A local-only copy is not protection against losing the VM, and the whole
# value of a heartbeat is that its ABSENCE pages someone — so a run that never
# reached an off-site remote must not send one. With BACKUP_RCLONE_REMOTE unset
# this stack therefore reads as DOWN upstream, which is exactly true: nothing
# leaves this disk. Configure the remote (four .env lines) and it goes green.
if [ "${OFFSITE_MISSING:-no}" = yes ]; then
  log "WARNING: BACKUP_RCLONE_REMOTE is unset, so this backup is LOCAL ONLY and does not survive box loss. Success heartbeat deliberately suppressed."
  notify "arctic backup is LOCAL ONLY: no off-site remote configured host=$(hostname)"
else
  [ -n "${BACKUP_HEARTBEAT_CMD:-}" ] && sh -c "$BACKUP_HEARTBEAT_CMD" >/dev/null 2>&1 || true
fi
