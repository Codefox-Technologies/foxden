#!/usr/bin/env bash
# Prove an Arctic backup is actually restorable — the half that "we take nightly
# snapshots" usually skips. Decrypts a snapshot, opens it in a THROWAWAY
# container (never the live database), and checks the structure and the data
# really came through. Exits non-zero (saying why) on a bad backup.
#
# Two kinds of snapshot, told apart by name (deploy/backup.sh):
#   recall-<stamp>.pgdump[.gpg]  a pg_dump -Fc of the `db` service — every
#                                backup since the box moved to Postgres. It is
#                                pg_restore'd into a throwaway Postgres (same
#                                image and locale as docker-compose.yml's `db`,
#                                no network) and queried there.
#   recall-<stamp>.db[.gpg]      the SQLite file, from before the move. Opened
#                                with sqlite3 in a throwaway alpine, as always.
#
# This is the check that caught Fennec's silently-corrupt backups, which had
# been logging `ok:` nightly for a month. Assume the same can happen here.
#
# Cron (root), weekly, installed by arctic-deploy.yml:
#   10 3 * * 0 /opt/codefox-recall/deploy/restore-verify.sh >> /var/log/codefox-recall-restore-verify.log
#
# Usage:
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply]   clear what earlier runs left
#                                                   behind (dry run by default)
# With a remote configured it verifies the OFF-SITE object by default (that is
# the artifact a real disaster depends on); --local forces the newest local
# snapshot; a PATH verifies a specific file.
#
# deploy/restore.sh is what puts one back, and runs these same checks first.
#
# ponytail: a clean pg_restore (or `PRAGMA integrity_check`) proves the archive
# is sound, and the row floors prove it is not an empty or wrong database.
# Neither proves row *volume* matches prod — a mass-delete captured in a
# snapshot still passes.
# Upgrade path: a per-table row-count manifest written at snapshot time,
# asserted here.
set -euo pipefail

# The install dir this script was staged into (deploy/ sits one level below
# the compose file), so the same file is right at /opt/codefox-recall on the
# fleet box and at /opt/recall under `foxden init`. An explicit COMPOSE_DIR
# in the environment still wins.
COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}

log()    { echo "$(date -Is) restore-verify: $*"; }
notify() { [ -n "${BACKUP_ALERT_CMD:-}" ] && BACKUP_ALERT_MSG="$*" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true; }

work=""
pg_box=""
# Everything the drill makes in docker (the throwaway Postgres and its data
# volume) carries this label and its run's pid, and the sweeps below find
# leftovers by that label or by the drill's own name prefix. Nothing else on
# the box is ever removed.
DRILL_LABEL=codefox.restore-verify=arctic
PID_LABEL=codefox.restore-verify.pid
# The throwaway Postgres goes with its volume. The postgres image declares
# VOLUME /var/lib/postgresql/data, and a plain `docker rm -f` left that behind
# as an anonymous volume holding the whole restored database: one dangling
# 50-700 MB volume per run, every week, until the disk fills (ARC-119). The
# data dir is now a named, labelled volume the drill creates itself
# (arctic-restore-verify-<pid>), removed by name here and, should that ever
# fail, found again by the next run rather than left as an anonymous blob
# nobody can attribute. `-v` still clears anything anonymous the container
# picked up. Never `--rm` on the run instead: the explicit rm below beats the
# daemon's auto-remove to it and an anonymous volume leaks anyway.
drop_pg_box() {
  [ -n "$pg_box" ] || return 0
  docker rm -f -v "$pg_box" >/dev/null 2>&1 || true
  docker volume rm "$pg_box" >/dev/null 2>&1 || true
  pg_box=""
}
cleanup() {
  local rc=$?
  drop_pg_box
  [ -n "$work" ] && rm -rf "$work"
  if [ "$rc" -ne 0 ]; then
    notify "$(basename "$COMPOSE_DIR") restore-verify FAILED rc=$rc host=$(hostname)"
  fi
}
trap cleanup EXIT
# A run stopped by a signal (a hung pg_restore killed by hand, the box going
# down for a reboot) still clears up: exit through the EXIT trap, non-zero.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
fail() { log "FAIL: $*"; exit 1; }

# Same .env loader as backup.sh (cron has a bare environment; real env wins).
load_backup_env() {
  local f="$COMPOSE_DIR/.env" k v
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    case "$k" in
      BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|BACKUP_RCLONE_REMOTE|BACKUP_KEEP_DAYS|BACKUP_ALERT_CMD|BACKUP_HEARTBEAT_CMD)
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
SQLITE_IMAGE=${BACKUP_SQLITE_IMAGE:-alpine:3.22}
# The throwaway Postgres runs the image the stack's database service runs, read
# from the compose file on every run, digest included (suite DB plan §8.5). No
# fallback tag: a drill on a guessed image proves something adjacent to the
# question, and the old greps each matched one form of image line, so a digest
# pin quietly sent them to their fallback. PG_IMAGE in the environment still
# wins (the tests, an operator drilling on purpose). This block is the same in
# every product's restore-verify.sh; scripts/check-drill-image.sh holds them to
# it and to their compose files.
PG_IMAGE=${PG_IMAGE:-${BACKUP_PG_IMAGE:-}} # Arctic's older name for the override
PG_COMPOSE=docker-compose.yml PG_SERVICE=db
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
# Initialised with the db service's locale so a restored dump sorts and searches
# as it does live. Keep it in step with the compose file.
PG_INITDB_ARGS="--encoding=UTF8 --locale-provider=builtin --builtin-locale=C.UTF-8"
MIN_TABLES=${MIN_TABLES:-20}         # SQLite prod was 28 (FTS shadow tables included); Postgres 25+
# schema_migrations rows expected (>=). SQLite: a FRESH install landed with 4
# (the consolidated baseline); the fleet box carried 24 from before it — 16 was
# the fleet's number and failed the drill on every new box (Acme, 7 Sep 2026).
# Postgres keeps one row per schema version it has run plus `sqlite-import` on
# a box that moved, so a fresh one has 1. MIN_MIGRATIONS overrides either.
MIN_MIGRATIONS_SQLITE=${MIN_MIGRATIONS:-4}
MIN_MIGRATIONS_PG=${MIN_MIGRATIONS:-1}
MIN_USERS=${MIN_USERS:-1}            # at least one human who can sign in
MIN_MEETINGS=${MIN_MEETINGS:-1}      # prod had 215; a snapshot of an empty DB is not a backup of this one

# A run that never reached its EXIT trap (SIGKILL, the OOM killer, the box
# rebooting mid-drill) leaves its scratch dir and its throwaway behind; the
# next run clears them. Each carries the owning run's pid (in its name, and as
# a label on the docker objects), and only a dead owner's are taken, so a
# drill started by hand while cron's is still going is left alone. `ps -p`,
# not `kill -0`: cron runs as root and a manual run as deploy, and kill -0 on
# another user's pid says "no such".
owner_gone() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; ! ps -p "$1" >/dev/null 2>&1; }
scratch_root=${TMPDIR:-/tmp}
num() { case "$1" in ''|*[!0-9]*) echo 0 ;; *) echo "$1" ;; esac; }

# One leftover a sweep found: removed (apply), or only listed (report, the
# --cleanup-leaked dry run). freed_kib adds up what went, or would go.
sweep_mode=apply
freed_kib=0
found=0
leftover() { # <kib> <what> <command...>
  local kib what=$2
  kib=$(num "$1"); shift 2
  found=$((found + 1)); freed_kib=$((freed_kib + kib))
  if [ "$sweep_mode" = report ]; then
    log "would remove $what ($((kib / 1024)) MB)"
  elif "$@" >/dev/null 2>&1; then
    log "removed $what ($((kib / 1024)) MB)"
  else
    log "could not remove $what; left in place"
  fi
}

sweep_scratch() {
  local d p
  for d in "$scratch_root"/arctic-restore-verify-*; do
    [ -d "$d" ] || continue
    p=${d##*/arctic-restore-verify-}; p=${p%%.*}
    owner_gone "$p" || continue
    leftover "$(du -sk "$d" 2>/dev/null | cut -f1)" "a killed run's scratch dir $d" rm -rf "$d"
  done
}

# A volume's size in KiB and whether it holds a restored Arctic database:
# "<kib> arctic|other|none". Read by a throwaway on the drill's own Postgres
# image (already on the box, nothing pulled), with no network and the volume
# mounted read-only at the image's VOLUME path, so the look itself makes no
# anonymous volume. The fingerprint is Arctic's schema in a database
# catalogue (pg_class, filenode 1259 in a cluster nobody has VACUUM FULLed):
# transcript_segments and schema_migrations together are in no other
# product's database.
inspect_volume() { # <volume>
  local r
  r=$(docker run --rm --network none --entrypoint sh \
    -v "$1:/var/lib/postgresql/data:ro" "$PG_IMAGE" -c '
      d=/var/lib/postgresql/data
      kib=$(du -sk "$d" | cut -f1); kind=none
      if [ -f "$d/PG_VERSION" ]; then
        kind=other
        for f in "$d"/base/*/1259; do
          grep -q transcript_segments "$f" 2>/dev/null \
            && grep -q schema_migrations "$f" 2>/dev/null && { kind=arctic; break; }
        done
      fi
      echo "$kib $kind"' 2>/dev/null) || r="0 unreadable"
  echo "$(num "${r%% *}") ${r#* }"
}
volume_kib() { local r; r=$(inspect_volume "$1"); echo "${r%% *}"; }

# The drill's own docker leftovers from a dead run: its throwaway containers
# (by label, and by name for the ones made before the label), then its
# labelled data volumes. A container goes first so its volume is free to go.
sweep_pg_boxes() {
  local n p v kib
  for n in $( { docker ps -a --filter "label=$DRILL_LABEL" --format '{{.Names}}'
                docker ps -a --filter name=arctic-restore-verify- --format '{{.Names}}'; } 2>/dev/null | sort -u); do
    case "$n" in arctic-restore-verify-*) ;; *) continue ;; esac
    owner_gone "${n##*-}" || continue
    # A pre-label throwaway keeps its database in an anonymous volume; count it.
    kib=0
    for v in $(docker inspect -f '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}} {{end}}{{end}}' "$n" 2>/dev/null); do
      [ "$v" = "$n" ] && continue   # its own labelled volume is counted below
      kib=$((kib + $(volume_kib "$v")))
    done
    leftover "$kib" "a killed run's throwaway $n and its anonymous volume" docker rm -f -v "$n"
  done
  for v in $(docker volume ls -q --filter "label=$DRILL_LABEL" 2>/dev/null); do
    p=$(docker volume inspect -f "{{index .Labels \"$PID_LABEL\"}}" "$v" 2>/dev/null) || continue
    owner_gone "$p" || continue
    leftover "$(volume_kib "$v")" "a killed run's data volume $v" docker volume rm "$v"
  done
  return 0
}

# What the drill leaked before it labelled anything (ARC-119: every Postgres
# drill until the `rm -f -v` fix reached the box): dangling anonymous
# volumes, each a whole restored database. No label, no name, so they are
# told apart by content. One is taken only when ALL of these hold:
#   - dangling: no container, running or stopped, mounts it;
#   - named like an anonymous volume (64 hex), so never a compose volume such
#     as the live arctic-pg, not even while its stack is down;
#   - no compose project label;
#   - Arctic's schema inside (inspect_volume).
# Other dangling Postgres data is listed as left alone, with its size, so the
# operator sees it; this script never removes it.
sweep_unlabelled() {
  local v r kind
  for v in $(docker volume ls -q --filter dangling=true 2>/dev/null); do
    case "$v" in *[!0-9a-f]*) continue ;; esac
    [ "${#v}" -eq 64 ] || continue
    [ -z "$(docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' "$v" 2>/dev/null)" ] || continue
    r=$(inspect_volume "$v"); kind=${r#* }
    case "$kind" in
      arctic) leftover "${r%% *}" "an unlabelled drill volume $v (dangling, holds a restored Arctic database)" docker volume rm "$v" ;;
      other)  log "left alone: dangling anonymous volume $v ($(( ${r%% *} / 1024 )) MB) holds Postgres data that is not Arctic's" ;;
    esac
  done
  return 0
}

# --cleanup-leaked [--apply] (ARC-120): clear what earlier runs left on the
# box, without running a drill. A dry run unless --apply, saying what it would
# remove and how much space that frees; safe to repeat. Run it with sudo:
# cron's scratch dirs are root's.
if [ "${1:-}" = "--cleanup-leaked" ]; then
  case "${2:-}" in
    --apply) sweep_mode=apply ;;
    "")      sweep_mode=report ;;
    *)       fail "usage: restore-verify.sh --cleanup-leaked [--apply]" ;;
  esac
  docker info >/dev/null 2>&1 || fail "cannot reach docker (run it with sudo)"
  if [ "$sweep_mode" = report ]; then
    log "cleanup-leaked: dry run, nothing is removed (pass --apply to remove)"
  fi
  sweep_scratch
  sweep_pg_boxes
  sweep_unlabelled
  if [ "$sweep_mode" = report ]; then
    log "cleanup-leaked: $found leftover(s), $((freed_kib / 1024)) MB would be freed. Rerun with --apply to remove them."
  else
    log "cleanup-leaked: $found leftover(s) handled, $((freed_kib / 1024)) MB freed."
  fi
  exit 0
fi

sweep_scratch

work=$(mktemp -d "$scratch_root/arctic-restore-verify-$$.XXXXXX")

# 1. Pick the snapshot to verify.
src=""; mode="auto"
case "${1:-}" in
  --offsite) mode="offsite" ;;
  --local)   mode="local" ;;
  "")        mode="auto" ;;
  *)         src="$1" ;;
esac
if [ -z "$src" ]; then
  if [ "$mode" = "local" ] || { [ "$mode" = "auto" ] && [ -z "${BACKUP_RCLONE_REMOTE:-}" ]; }; then
    src=$(ls -1t "$BACKUP_DIR"/recall-*.pgdump.gpg "$BACKUP_DIR"/recall-*.pgdump \
      "$BACKUP_DIR"/recall-*.db.gpg "$BACKUP_DIR"/recall-*.db 2>/dev/null | head -1 || true)
    [ -n "$src" ] || fail "no local snapshot in $BACKUP_DIR (pass a path, or configure off-site)"
  else
    [ -n "${BACKUP_RCLONE_REMOTE:-}" ] || fail "off-site verify requested but BACKUP_RCLONE_REMOTE unset"
    # Names sort by their stamp whichever kind they are (recall-<stamp>.…).
    newest=$(rclone lsf "$BACKUP_RCLONE_REMOTE" --include 'recall-*.pgdump.gpg' \
      --include 'recall-*.db.gpg' 2>/dev/null | sort | tail -1 || true)
    [ -n "$newest" ] || fail "no off-site backup found at $BACKUP_RCLONE_REMOTE"
    rclone copy "$BACKUP_RCLONE_REMOTE/$newest" "$work" --no-traverse
    src="$work/$newest"
    log "pulled off-site $newest"
  fi
fi
[ -f "$src" ] || fail "snapshot not found: $src"
case "$src" in
  *.pgdump|*.pgdump.gpg) kind=pg;     db="$work/verify.pgdump"; image=$PG_IMAGE ;;
  *)                     kind=sqlite; db="$work/verify.db";     image=$SQLITE_IMAGE ;;
esac
log "verifying $(basename "$src")  (image $image)"

# 2. Decrypt if it's an encrypted snapshot.
case "$src" in
  *.gpg)
    PASSPHRASE=""
    if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ]; then
      PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE")
    elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then
      PASSPHRASE=$BACKUP_PASSPHRASE
    fi
    [ -n "$PASSPHRASE" ] || fail "encrypted snapshot but no BACKUP_PASSPHRASE[_FILE] to decrypt it"
    printf '%s' "$PASSPHRASE" | gpg --batch --quiet --passphrase-fd 0 --decrypt -o "$db" "$src" \
      || fail "decryption failed (wrong passphrase or corrupt file)"
    ;;
  *)
    # Copy rather than open in place: opening a SQLite file creates -shm/-wal
    # beside it, and a verifier must not litter the directory the pruner walks.
    cp "$src" "$db"
    ;;
esac

out="$work/report"
if [ "$kind" = pg ]; then
  head -c5 "$db" | grep -q '^PGDMP' || fail "not a custom-format pg_dump (no PGDMP header)"
  MIN_MIGRATIONS=$MIN_MIGRATIONS_PG

  # 3. Restore it into a throwaway Postgres and read the surface + the data.
  # No network: nothing in a backup drill has any business reaching out, and
  # nothing out there should reach a database full of transcripts.
  sweep_pg_boxes
  pg_box="arctic-restore-verify-$$"
  docker volume create --label "$DRILL_LABEL" --label "$PID_LABEL=$$" "$pg_box" >/dev/null \
    || fail "could not create the throwaway's data volume"
  docker run -d --name "$pg_box" --network none \
    --label "$DRILL_LABEL" --label "$PID_LABEL=$$" \
    -e POSTGRES_USER=arctic -e POSTGRES_DB=arctic -e POSTGRES_PASSWORD=restore-verify \
    -e POSTGRES_INITDB_ARGS="$PG_INITDB_ARGS" \
    -v "$pg_box:/var/lib/postgresql/data" \
    -v "$work:/w:ro" "$PG_IMAGE" >/dev/null \
    || fail "could not start a throwaway Postgres ($PG_IMAGE)"
  # Over TCP: the image's first-start init runs a socket-only server and then
  # restarts it, and a socket check would call that one ready.
  ready=no
  for _ in $(seq 1 90); do
    docker exec "$pg_box" pg_isready -q -h 127.0.0.1 -U arctic -d arctic && { ready=yes; break; }
    sleep 1
  done
  [ "$ready" = yes ] || fail "the throwaway Postgres did not become ready in 90s"
  docker exec "$pg_box" pg_restore -U arctic -d arctic --no-owner --exit-on-error /w/verify.pgdump \
    2>"$work/err" || { log "pg_restore errors:"; sed 's/^/    /' "$work/err" | head -10; fail "pg_restore failed — the dump is corrupt or not a full Arctic database"; }
  # Assign, then check — see the SQLite half below for why.
  q() { docker exec "$pg_box" psql -X -q -t -A -v ON_ERROR_STOP=1 -U arctic -d arctic -c "$1"; }
  (
    tables=$(q "select count(*) from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'") || exit 1
    migrations=$(q "select count(*) from schema_migrations")   || exit 1
    users=$(q "select count(*) from users")                    || exit 1
    meetings=$(q "select count(*) from meetings")              || exit 1
    segments=$(q "select count(*) from transcript_segments")   || exit 1
    for v in "$tables" "$migrations" "$users" "$meetings" "$segments"; do
      [ -n "$v" ] || { echo "a query returned nothing — the dump is not a readable Arctic database" >&2; exit 1; }
    done
    # pg_restore --exit-on-error above is the integrity check for this kind.
    echo "integrity=ok"
    echo "tables=$tables"
    echo "migrations=$migrations"
    echo "users=$users"
    echo "meetings=$meetings"
    echo "segments=$segments"
  ) > "$out" 2>"$work/err" || { log "psql errors:"; sed 's/^/    /' "$work/err" | head -10; fail "could not read the restored dump — it is not a full Arctic database"; }
  drop_pg_box
else
MIN_MIGRATIONS=$MIN_MIGRATIONS_SQLITE
head -c15 "$db" | grep -q '^SQLite format 3' || fail "not a SQLite database (no 'SQLite format 3' header)"

# 3. Open it in a throwaway container and read the surface + the data.
# One container, one script: each `docker run` is ~2s of apk, and doing it per
# query turned a 5-second check into a minute.
# Runs as root (apk needs it) and chowns /w back on the way out, so a manual
# run by `deploy` is not left with root-owned scratch it cannot delete. The
# -shm/-wal sidecars sqlite creates when opening a WAL database are why /w
# cannot simply be mounted read-only.
docker run --rm -v "$work:/w" -e OWNER="$(id -u):$(id -g)" "$SQLITE_IMAGE" sh -c '
  set -eu
  apk add --no-cache sqlite >/dev/null
  trap "chown -R \"$OWNER\" /w 2>/dev/null || true" EXIT
  # Assign, then check. `echo "x=$(sqlite3 ...)"` would hide a failing query:
  # the exit status belongs to echo, not to the substitution, so a corrupt file
  # prints `x=` and reads as a successful run of an empty database. That is the
  # same trap that let backup.sh log ok: for artifacts it never wrote, and it
  # is why every value below is captured with an explicit `|| exit 1`.
  q() { sqlite3 /w/verify.db "$1"; }
  integrity=$(q "PRAGMA integrity_check;" | head -1)   || exit 1
  tables=$(q "select count(*) from sqlite_master where type=\"table\" and name not like \"sqlite_%\";") || exit 1
  migrations=$(q "select count(*) from schema_migrations;")      || exit 1
  users=$(q "select count(*) from users;")                       || exit 1
  meetings=$(q "select count(*) from meetings;")                 || exit 1
  segments=$(q "select count(*) from transcript_segments;")      || exit 1
  for v in "$integrity" "$tables" "$migrations" "$users" "$meetings" "$segments"; do
    [ -n "$v" ] || { echo "a query returned nothing — the file is not a readable Arctic database" >&2; exit 1; }
  done
  echo "integrity=$integrity"
  echo "tables=$tables"
  echo "migrations=$migrations"
  echo "users=$users"
  echo "meetings=$meetings"
  echo "segments=$segments"
' > "$out" 2>"$work/err" || { log "sqlite errors:"; sed 's/^/    /' "$work/err" | head -10; fail "could not read the snapshot — it is corrupt or not a full Arctic database"; }
fi

# Parsed, not sourced: a failing integrity_check answers in prose
# ("*** in database main ***"), and sourcing that executes it as shell.
val() { sed -n "s/^$1=//p" "$out" | head -1; }
integrity=$(val integrity); tables=$(val tables); migrations=$(val migrations)
users=$(val users); meetings=$(val meetings); segments=$(val segments)

[ "${integrity:-bad}" = "ok" ]                 || fail "PRAGMA integrity_check said: ${integrity:-<nothing>}"
[ "${tables:-0}"     -ge "$MIN_TABLES" ]       || fail "only ${tables:-0} tables (< $MIN_TABLES) — the snapshot is incomplete or the wrong database"
[ "${migrations:-0}" -ge "$MIN_MIGRATIONS" ]   || fail "schema_migrations has ${migrations:-0} rows (< $MIN_MIGRATIONS) — schema not fully applied"
[ "${users:-0}"      -ge "$MIN_USERS" ]        || fail "users has ${users:-0} rows (< $MIN_USERS) — nobody could sign in to a restore of this"
[ "${meetings:-0}"   -ge "$MIN_MEETINGS" ]     || fail "meetings has ${meetings:-0} rows (< $MIN_MEETINGS) — the product's actual content did not restore"

log "OK: $tables tables, $migrations migrations applied, $users users, $meetings meetings, $segments transcript segments. Backup is restorable."
