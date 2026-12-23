#!/usr/bin/env bash
# shellcheck shell=bash
# The fleet's ONE restore drill: what every product's deploy/restore-verify.sh
# runs. It proves a backup restores, the half that "we take nightly dumps"
# usually skips: it opens the newest dump, restores it into a THROWAWAY Postgres
# (never the live one), checks what came back, and checks the files taken in the
# same run. It exits non-zero, saying why, on a backup that would not restore.
#
# HOW A PRODUCT USES IT (the backup-restore.sh pattern):
#   products/<id>/deploy/restore-verify.sh   thin shim: sets the facts below,
#                                            then . "$(dirname "$0")/restore-drill.sh"
#   products/<id>/deploy/restore-drill.sh    symlink to THIS file
# Deploys copy deploy/ with `rsync -aL` (the symlink arrives as the file), and
# `foxden init` stages both. Cron (root, weekly) runs the shim.
#
# Usage, of every shim:
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply]   clear what earlier runs left
#                                                  behind (dry run by default)
#   restore-verify.sh --print-pg-image             name the image it would run
# With a remote configured it drills the OFF-SITE copy by default (the one a
# lost box depends on); --local forces the newest local dump; PATH names one.
#
# The record: the last `restore-verify: OK` / `restore-verify: FAIL` line in the
# log is the verdict (scripts/fleet-backup-status.sh reads exactly that), and a
# failure also fires BACKUP_ALERT_CMD, whatever killed it.
#
# What it does NOT prove: that the row counts match production. A mass delete
# that leaves the floors standing would still pass.
#
# THE SHIM'S FACTS (required unless noted):
#   RV_NAME            how the drill names the product           (Fennec)
#   RV_PREFIX          the throwaway's name, before its pid      (cfcrm-verify-)
#   RV_LABEL           the product in the docker label           (crm)
#   RV_ALERT_NAME      who the alert names; RV_LABEL when unset
#   PG_COMPOSE, PG_SERVICE   on one line: the compose file and service whose
#                      image the throwaway runs (scripts/check-drill-image.sh)
#   RV_PGUSER, RV_PGDATABASE   the database; RV_LABEL when unset
#   RV_STEM, RV_EXT    a dump is <stem>-<stamp>.<ext>[.gpg]; ext is dump
#   RV_PASSPHRASE_DEFAULT      (optional) the path backup.sh falls back to
#   RV_SEALED_ONLY=yes (optional) backup.sh never writes an unencrypted dump, so
#                      a plain one among the backups is not a backup
#   RV_ENV_PLAIN=yes   (optional) this product's backup.sh reads a .env value
#                      whole, trailing comment and all; so must its drill
#   RV_ENV_KEYS        (optional) more .env keys to read, `|A|B|`
#   RV_FINGERPRINT     (optional) a table no other product has: how
#                      --cleanup-leaked tells this product's unlabelled leaks
#   RV_MIGRATIONS      the migrations table; schema_migrations when unset
#   RV_MIN_TABLES, RV_MIN_MIGRATIONS   the floors, when MIN_* sets none
#   RV_PRIVILEGES=yes  (optional) restore the dump's grants too
#   RV_INITDB_ARGS     (optional) how the throwaway's cluster is made
#   RV_FILES_STEM      (optional) the files taken with the dump are
#                      <stem>-<stamp>.tar[.gpg]; unset, the dump is all there is
#   RV_FILES_NOUN, RV_FILES_WORDS, RV_FILES_LOSE, RV_FILES_MIN   "uploads",
#                      "uploaded files", what a dump alone would lose, and the
#                      floor's variable (MIN_UPLOAD_FILES)
#   RV_OFFSITE_NEEDS   (optional) another variable an off-site drill needs
# and its hooks, functions it defines before sourcing this:
#   rv_checks          the product's own checks, with `rows` and `q` (required)
#   rv_dump_ready      (optional) after the dump is found, before docker
#   rv_before_restore  (optional) on the empty throwaway
#   rv_files_check     (optional) against $work/files.list, the archive's names
#   rv_verdict         (optional) <ok|failed> <detail>: where else it is told
#
# Every MIN_* floor can be set in the box's .env, beside the backup's own keys:
# the cron line carries no environment and a deploy rewrites it.
set -euo pipefail
umask 077
export LC_ALL=C

for v in RV_NAME RV_PREFIX RV_LABEL PG_COMPOSE PG_SERVICE RV_STEM; do
  [ -n "${!v:-}" ] || { echo "restore-drill.sh: run a product's deploy/restore-verify.sh, which sets $v" >&2; exit 64; }
done
RV_PGUSER=${RV_PGUSER:-$RV_LABEL} RV_PGDATABASE=${RV_PGDATABASE:-$RV_LABEL} RV_EXT=${RV_EXT:-dump}
RV_FILES_NOUN=${RV_FILES_NOUN:-uploads} RV_FILES_MIN=${RV_FILES_MIN:-MIN_UPLOAD_FILES}

# deploy/ sits one level below the compose file, wherever it was staged.
COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}

log()    { echo "$(date '+%Y-%m-%dT%H:%M:%S%z') restore-verify: $*"; }
notify() { if [ -n "${BACKUP_ALERT_CMD:-}" ]; then BACKUP_ALERT_MSG="$*" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true; fi; }
verdict() { # <ok|failed> <detail>
  told=1
  if [ "$1" = ok ]; then log "OK: $2. Backup is restorable."; else log "FAIL: $2"; fi
  if [ "$(type -t rv_verdict)" = function ]; then rv_verdict "$@" || true; fi
}
fail() { verdict failed "$*"; exit 1; }

# Everything the drill makes in docker (the throwaway and its data volume)
# carries this label and its run's pid; the sweeps below find leftovers by that
# label or by the drill's own name prefix. Nothing else on the box is removed.
work=""; cname="$RV_PREFIX$$"; made_pg=""; told=""
DRILL_LABEL=codefox.restore-verify=$RV_LABEL
PID_LABEL=codefox.restore-verify.pid
# The throwaway goes with its volume. The postgres image declares a VOLUME, and
# `docker run --rm` plus a plain `docker rm -f` left it behind every week,
# holding a whole restored database: the explicit rm takes the container's
# removal lock first, and the daemon's auto-remove (which would have taken the
# volume) gives up. So the data dir is a named, labelled volume, removed by
# name here and, should that fail, found by the next run; `-v` clears anything
# anonymous the container picked up.
drop_pg_box() {
  [ -n "$made_pg" ] || return 0
  docker rm -f -v "$cname" >/dev/null 2>&1 || true
  docker volume rm "$cname" >/dev/null 2>&1 || true
  made_pg=""
}
cleanup() {
  local rc=$?
  drop_pg_box
  [ -n "$work" ] && rm -rf "$work"
  if [ "$rc" -ne 0 ]; then
    # A death nothing anticipated is still a verdict, or the log goes on saying last week's.
    [ -n "$told" ] || verdict failed "stopped before it had an answer (rc=$rc)"
    notify "${RV_ALERT_NAME:-$RV_LABEL} restore-verify FAILED rc=$rc host=$(hostname)"
  fi
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# Cron has a bare environment, so the backup's keys come from the stack's .env:
# parsed, never executed, and the real environment wins. A value is read as
# backup.sh reads it (scripts/backup-restore.sh says why): the text up to the
# closing quote, else up to a ` # comment`. The products with a backup.sh of
# their own (RV_ENV_PLAIN) take the whole line and one quote off each end.
load_env() {
  local f="$COMPOSE_DIR/.env" k v t
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    case "$k" in
      BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|BACKUP_RCLONE_REMOTE|BACKUP_ALERT_CMD|MIN_[A-Z]*) ;;
      *) case "${RV_ENV_KEYS:-}" in *"|$k|"*) ;; *) continue ;; esac ;;
    esac
    [ -n "${!k:-}" ] && continue
    v=${v%%$'\r'}
    t="${v#"${v%%[![:space:]]*}"}"; t="${t%"${t##*[![:space:]]}"}"
    if [ "${RV_ENV_PLAIN:-}" = yes ]; then
      [ "$k" = BACKUP_PASSPHRASE ] || case "$t" in '#'*) t="" ;; esac
      t=${t#\"}; t=${t%\"}; t=${t#\'}; t=${t%\'}
    else
      case "$t" in
        \"*) t=${t#\"}; t=${t%%\"*} ;;
        \'*) t=${t#\'}; t=${t%%\'*} ;;
        *)   v=${v%%[[:space:]]#*}
             t="${v#"${v%%[![:space:]]*}"}"; t="${t%"${t##*[![:space:]]}"}" ;;
      esac
    fi
    export "$k=$t"
  done < "$f"
}
load_env

# backup.sh's convention path when nothing names a passphrase: a box set up that
# way carries no line in .env, and its drill has to open what its backups wrote.
# BACKUP_PASSPHRASE_DEFAULT moves it for the contract tests.
default_pass=${BACKUP_PASSPHRASE_DEFAULT:-${RV_PASSPHRASE_DEFAULT:-}}
if [ -z "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -z "${BACKUP_PASSPHRASE:-}" ] && [ -n "$default_pass" ] && [ -e "$default_pass" ]; then
  BACKUP_PASSPHRASE_FILE=$default_pass
fi
PASSPHRASE=${BACKUP_PASSPHRASE:-}
if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ]; then
  PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE") || fail "cannot read $BACKUP_PASSPHRASE_FILE"
fi

BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
# The throwaway Postgres runs the image the stack's database service runs, read
# from the compose file on every run, digest included. No fallback tag: a drill
# on a guessed image proves something adjacent to the question. PG_IMAGE in the
# environment still wins (the tests, an operator drilling on purpose).
# scripts/check-drill-image.sh holds every shim to its compose file.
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

# A run that never reached its EXIT trap (SIGKILL, the OOM killer, a reboot
# mid-drill) leaves its scratch dir and its throwaway behind; the next run
# clears them. Each carries the owning run's pid, and only a dead owner's are
# taken, so a drill started by hand while cron's is still going is left alone.
# `ps -p`, not `kill -0`: cron runs as root and a manual run as deploy, and
# kill -0 on another user's pid says "no such".
owner_gone() { case "$1" in ''|*[!0-9]*) return 1 ;; esac; ! ps -p "$1" >/dev/null 2>&1; }
scratch_root=${TMPDIR:-/tmp}
num() { case "$1" in ''|*[!0-9]*) echo 0 ;; *) echo "$1" ;; esac; }

# One leftover a sweep found: removed (apply), or only listed (report, the
# --cleanup-leaked dry run). freed_kib adds up what went, or would go.
sweep_mode=apply
freed_kib=0
leftovers=0
leftover() { # <kib> <what> <command...>
  local kib what=$2
  kib=$(num "$1"); shift 2
  leftovers=$((leftovers + 1)); freed_kib=$((freed_kib + kib))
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
  for d in "$scratch_root/$RV_PREFIX"*; do
    [ -d "$d" ] || continue
    p=${d##*/"$RV_PREFIX"}; p=${p%%.*}
    owner_gone "$p" || continue
    leftover "$(du -sk "$d" 2>/dev/null | cut -f1)" "a killed run's scratch dir $d" rm -rf "$d"
  done
}

# A volume's size in KiB and whether it holds this product's restored database:
# "<kib> mine|other|none". Read by a throwaway on the drill's own image (already
# on the box, nothing pulled), with no network and the volume mounted read-only
# at the image's data path, so the look itself makes no anonymous volume. The
# fingerprint is two table names in a database's catalogue (pg_class, filenode
# 1259 in a cluster nobody has VACUUM FULLed): together they are in no other
# product's database.
inspect_volume() { # <volume>
  local r migrations=${RV_MIGRATIONS:-schema_migrations}
  migrations=${migrations##*.}; migrations=${migrations//\"/}
  r=$(docker run --rm --network none --entrypoint sh \
    -v "$1:/var/lib/postgresql/data:ro" "$PG_IMAGE" -c '
      d=/var/lib/postgresql/data
      kib=$(du -sk "$d" | cut -f1); kind=none
      if [ -f "$d/PG_VERSION" ]; then
        kind=other
        for f in "$d"/base/*/1259; do
          [ -n "$1" ] && grep -q "$1" "$f" 2>/dev/null \
            && grep -q "$2" "$f" 2>/dev/null && { kind=mine; break; }
        done
      fi
      echo "$kib $kind"' sh "${RV_FINGERPRINT:-}" "$migrations" 2>/dev/null) || r="0 unreadable"
  echo "$(num "${r%% *}") ${r#* }"
}
volume_kib() { local r; r=$(inspect_volume "$1"); echo "${r%% *}"; }

# The drill's own docker leftovers from a dead run: its throwaway containers
# (by label, and by name for the ones made before the label), then its labelled
# data volumes. A container goes first so its volume is free to go.
sweep_pg_boxes() {
  local n p v kib
  for n in $( { docker ps -a --filter "label=$DRILL_LABEL" --format '{{.Names}}'
                docker ps -a --filter "name=$RV_PREFIX" --format '{{.Names}}'; } 2>/dev/null | sort -u); do
    case "$n" in "$RV_PREFIX"*) ;; *) continue ;; esac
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

# What the drill leaked before it labelled anything: dangling anonymous
# volumes, each a whole restored database. No label, no name, so they are told
# apart by content. One is taken only when ALL of these hold:
#   - dangling: no container, running or stopped, mounts it;
#   - named like an anonymous volume (64 hex), so never a compose volume such
#     as the live database's, not even while its stack is down;
#   - no compose project label;
#   - this product's schema inside (inspect_volume).
# Other dangling Postgres data is listed as left alone, with its size; this
# script never removes it. A product with no fingerprint never leaked one.
sweep_unlabelled() {
  local v r
  [ -n "${RV_FINGERPRINT:-}" ] || return 0
  for v in $(docker volume ls -q --filter dangling=true 2>/dev/null); do
    case "$v" in *[!0-9a-f]*) continue ;; esac
    [ "${#v}" -eq 64 ] || continue
    [ -z "$(docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' "$v" 2>/dev/null)" ] || continue
    r=$(inspect_volume "$v")
    case "${r#* }" in
      mine)  leftover "${r%% *}" "an unlabelled drill volume $v (dangling, holds a restored $RV_NAME database)" docker volume rm "$v" ;;
      other) log "left alone: dangling anonymous volume $v ($(( ${r%% *} / 1024 )) MB) holds Postgres data that is not $RV_NAME's" ;;
    esac
  done
  return 0
}

# --cleanup-leaked [--apply]: clear what earlier runs left on the box, without
# running a drill. A dry run unless --apply; safe to repeat. Run it with sudo:
# cron's scratch dirs are root's.
if [ "${1:-}" = "--cleanup-leaked" ]; then
  case "${2:-}" in
    --apply) ;;
    "")      sweep_mode=report ;;
    *)       fail "usage: restore-verify.sh --cleanup-leaked [--apply]" ;;
  esac
  docker info >/dev/null 2>&1 || fail "cannot reach docker (run it with sudo)"
  [ "$sweep_mode" = apply ] || log "cleanup-leaked: dry run, nothing is removed (pass --apply to remove)"
  sweep_scratch
  sweep_pg_boxes
  sweep_unlabelled
  if [ "$sweep_mode" = report ]; then
    log "cleanup-leaked: $leftovers leftover(s), $((freed_kib / 1024)) MB would be freed. Rerun with --apply to remove them."
  else
    log "cleanup-leaked: $leftovers leftover(s) handled, $((freed_kib / 1024)) MB freed."
  fi
  exit 0
fi

sweep_scratch
work=$(mktemp -d "$scratch_root/$RV_PREFIX$$.XXXXXX")

# ── 1. the dump ─────────────────────────────────────────────────────────────
# An rclone remote written inline (`:s3,access_key_id=...:bucket`) carries its
# keys, so it is never printed, by us or by rclone's own errors.
remote_name=${BACKUP_RCLONE_REMOTE:-}
case "$remote_name" in :*|*,*) remote_name="the remote in BACKUP_RCLONE_REMOTE" ;; esac
on_remote() { if [ "$remote_name" = "$BACKUP_RCLONE_REMOTE" ]; then rclone "$@"; else rclone "$@" 2>/dev/null; fi; }
fetch() { # <name>: one object of the remote, into the scratch dir (never BACKUP_DIR, where it would mask the next check)
  { on_remote copy "$BACKUP_RCLONE_REMOTE/$1" "$work" --no-traverse && [ -f "$work/$1" ]; } \
    || fail "download of $1 from $remote_name failed"
  log "pulled off-site $1"
}
offsite_ready=""
if [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
  if [ -z "${RV_OFFSITE_NEEDS:-}" ] || [ -n "${!RV_OFFSITE_NEEDS:-}" ]; then offsite_ready=1; fi
fi

src=""; from=path; origin=path
case "${1:-}" in
  --offsite) from=offsite ;;
  --local)   from=local ;;
  -*)        fail "unknown flag $1 (usage: restore-verify.sh [PATH | --offsite | --local])" ;;
  ?*)        src=$1 ;;
  "")        from=local
             if [ -n "$offsite_ready" ]; then from=offsite
             else log "BACKUP_RCLONE_REMOTE${RV_OFFSITE_NEEDS:+ or $RV_OFFSITE_NEEDS} is not set: drilling the LOCAL backup"; fi ;;
esac
if [ "$from" = local ]; then
  plain=("$BACKUP_DIR/$RV_STEM"-[0-9]*."$RV_EXT"); [ "${RV_SEALED_ONLY:-}" != yes ] || plain=()
  # shellcheck disable=SC2012  # our own artifact names: no spaces, no newlines
  src=$(ls -1t "$BACKUP_DIR/$RV_STEM"-[0-9]*."$RV_EXT".gpg "${plain[@]}" 2>/dev/null | head -1 || true)
  [ -n "$src" ] || fail "no local dump in $BACKUP_DIR (pass a path, or configure off-site)"
  origin=local
elif [ "$from" = offsite ]; then
  [ -n "$offsite_ready" ] || fail "off-site verify requested but BACKUP_RCLONE_REMOTE${RV_OFFSITE_NEEDS:+ or $RV_OFFSITE_NEEDS} unset"
  # A remote that cannot be listed (bad credentials, a deleted bucket) is a
  # different failure from an empty one, and says so.
  listing=$(on_remote lsf "$BACKUP_RCLONE_REMOTE" --include "$RV_STEM-[0-9]*.$RV_EXT.gpg") \
    || fail "cannot list $remote_name (rclone config or credentials?)"
  newest=$(printf '%s\n' "$listing" | sort | tail -1)
  [ -n "$newest" ] || fail "no off-site backup found at $remote_name"
  fetch "$newest"
  src="$work/$newest"
  origin="off-site $remote_name"
fi
base=$(basename "$src")
[ -f "$src" ] || fail "dump not found: $src"
case "$base" in
  *."$RV_EXT"|*."$RV_EXT".gpg) ;;
  *) fail "$base is not a dump of this product ($RV_STEM-<stamp>.${RV_EXT}[.gpg])" ;;
esac
if [ "$(type -t rv_dump_ready)" = function ]; then rv_dump_ready; fi
log "verifying $base  (image $PG_IMAGE)"

unseal() { # <file.gpg> <out> <what it is>
  [ -n "$PASSPHRASE" ] || fail "encrypted $3 but no BACKUP_PASSPHRASE[_FILE] to decrypt it"
  printf '%s' "$PASSPHRASE" | gpg --batch --quiet --passphrase-fd 0 --decrypt -o "$2" "$1" \
    || fail "decryption failed on the $3 (wrong passphrase or corrupt file)"
}
dump=$src
case "$src" in *.gpg) dump="$work/restore.dump"; unseal "$src" "$dump" dump ;; esac
[ "$(head -c5 "$dump")" = PGDMP ] || fail "$base is not a custom-format pg_dump (no PGDMP header)"

# ── 2. the throwaway, and the restore ───────────────────────────────────────
sweep_pg_boxes
made_pg=1
docker volume create --label "$DRILL_LABEL" --label "$PID_LABEL=$$" "$cname" >/dev/null \
  || fail "could not create the throwaway's data volume"
# No network: nothing here needs one. No --rm: drop_pg_box removes it.
docker run -d --name "$cname" --network none \
  --label "$DRILL_LABEL" --label "$PID_LABEL=$$" \
  -v "$cname:/var/lib/postgresql/data" -e PGDATA=/var/lib/postgresql/data \
  -e POSTGRES_USER="$RV_PGUSER" -e POSTGRES_PASSWORD=verify -e POSTGRES_DB="$RV_PGDATABASE" \
  ${RV_INITDB_ARGS:+-e "POSTGRES_INITDB_ARGS=$RV_INITDB_ARGS"} \
  "$PG_IMAGE" >/dev/null || fail "could not start a throwaway Postgres ($PG_IMAGE)"

pg() { docker exec "$cname" psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U "$RV_PGUSER" -d "$RV_PGDATABASE" "$@"; }
q()  { pg -tAc "$1"; }
# A real query, over TCP. While it runs initdb the image runs a TEMPORARY server
# on the unix socket only, which answers pg_isready before POSTGRES_DB exists:
# a loop that believed it broke early, and pg_restore then failed on a missing
# database, which reads exactly like a corrupt backup.
ready=""
for _ in $(seq 1 90); do
  if q 'select 1' >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[ -n "$ready" ] || fail "the throwaway database never became ready"

if [ "$(type -t rv_before_restore)" = function ]; then rv_before_restore; fi
# Over stdin (no second copy). --exit-on-error makes a truncated or corrupt
# archive FAIL here instead of silently loading half the data; --no-owner (and
# --no-privileges, unless the product checks its grants) suppress the only
# benign errors, the roles a dump does not carry.
privileges=--no-privileges; [ "${RV_PRIVILEGES:-}" = yes ] && privileges=
t0=$(date +%s)
# shellcheck disable=SC2086  # one flag, or none
docker exec -i "$cname" pg_restore -U "$RV_PGUSER" -d "$RV_PGDATABASE" --no-owner $privileges --exit-on-error \
    < "$dump" 2>"$work/restore.err" || {
  log "pg_restore errors:"; sed 's/^/    /' "$work/restore.err" | head -20
  fail "pg_restore did not complete cleanly: the dump is incomplete or corrupt"
}
restore_s=$(( $(date +%s) - t0 ))

# ── 3. what came back ───────────────────────────────────────────────────────
counts=""
counted() { counts="$counts, $*"; }   # one more thing the OK line says
rows() { # <what they are> <table, and any WHERE> <the floor's variable> <its default> [what too few means]
  local n floor=${!3:-$4}
  n=$(q "SELECT count(*) FROM $2" 2>/dev/null) || fail "cannot count ${2%% *}: the restore is incomplete"
  [ "${n:-0}" -ge "$floor" ] || fail "${2%% *} has ${n:-0} rows (< $floor): ${5:-data did not restore}"
  counted "$n $1"
}
has_tables() { # <table...>
  local t
  for t in "$@"; do
    [ "$(q "SELECT to_regclass('public.$t') IS NOT NULL")" = t ] || fail "table $t is missing from the restore"
  done
}
tables=$(q "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'") \
  || fail "could not read the restored database"
min_tables=${MIN_TABLES:-${RV_MIN_TABLES:-1}}
[ "${tables:-0}" -ge "$min_tables" ] || fail "only ${tables:-0} tables (< $min_tables): the restore is incomplete or the wrong/empty database"
counted "$tables tables"
rows "migrations applied" "${RV_MIGRATIONS:-schema_migrations}" MIN_MIGRATIONS "${RV_MIN_MIGRATIONS:-1}" "schema not fully applied"
rv_checks

# ── 4. the files from the SAME run ──────────────────────────────────────────
# A dump that restores perfectly still loses every file if its sibling is
# missing: the rows survive and point at names that are not there. So a missing
# sibling is a failure here, not a note in a log.
if [ -n "${RV_FILES_STEM:-}" ]; then
  stamp=${base#"$RV_STEM-"}; stamp=${stamp%.gpg}; stamp=${stamp%."$RV_EXT"}
  case "$stamp" in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]) ;;
    *) fail "cannot read a run timestamp from $base: expected $RV_STEM-YYYYmmdd-HHMMSS.${RV_EXT}[.gpg]" ;;
  esac
  files_tar=""; name="$RV_FILES_STEM-$stamp.tar"
  for cand in "$(dirname "$src")/$name.gpg" "$(dirname "$src")/$name"; do
    [ -f "$cand" ] && { files_tar=$cand; break; }
  done
  # Listed first, so a sibling that never shipped and one that will not come
  # down fail differently: the first is a backup to fix, the second the remote.
  if [ -z "$files_tar" ] && [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
    listing=$(on_remote lsf "$BACKUP_RCLONE_REMOTE" --include "$name.gpg") \
      || fail "cannot list $remote_name (rclone config or credentials?)"
    if [ -n "$listing" ]; then fetch "$name.gpg"; files_tar="$work/$name.gpg"; fi
  fi
  [ -n "$files_tar" ] || fail "no $RV_FILES_NOUN archive for run $stamp: a restore from this dump would lose $RV_FILES_LOSE"
  case "$files_tar" in *.gpg) unseal "$files_tar" "$work/files.tar" "$RV_FILES_NOUN archive"; files_tar="$work/files.tar" ;; esac
  # `tar -t` walks every header to the end, so a stream cut part-way fails here.
  tar -tf "$files_tar" > "$work/files.list" 2>"$work/tar.err" \
    || { log "tar errors:"; sed 's/^/    /' "$work/tar.err" | head -10; fail "$RV_FILES_NOUN archive is truncated or corrupt"; }
  # 0 by default because a fresh install has none, and a floor that fails on
  # day one gets disabled; raise it in .env once you know what this one holds.
  files=$(grep -cv '/$' "$work/files.list" || true); min_files=${!RV_FILES_MIN:-0}
  [ "${files:-0}" -ge "$min_files" ] \
    || fail "$RV_FILES_NOUN archive holds ${files:-0} files (< $min_files): set $RV_FILES_MIN to what this install actually has"
  counted "$files ${RV_FILES_WORDS:-uploaded files}"
  if [ "$(type -t rv_files_check)" = function ]; then rv_files_check; fi
fi

verdict ok "$base ($origin): ${counts#, }, restored in ${restore_s}s"
