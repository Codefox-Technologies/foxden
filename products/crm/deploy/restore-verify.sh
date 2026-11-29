#!/usr/bin/env bash
# Prove a backup is actually restorable — the half that "we take nightly dumps"
# usually skips. Decrypts a dump and restores it into a THROWAWAY Postgres
# container (never the live db), fails on any restore error, then checks the
# schema and data really came through. Exits non-zero (saying why) on a bad
# backup, so cron surfaces it instead of it being discovered during an outage.
#
# It then verifies the UPLOADS archive from the same run, because a backup of
# this product is two artifacts: restore the database alone and every proposal
# and partner agreement is a row pointing at a file that is not there. A dump
# with no uploads sibling fails here.
#
# Cron (root), weekly, installed by the deploy (or `foxden init`). Both streams
# go to the log — this box runs no MTA, so cron's MAILTO is a spool nobody
# reads; the log is the record and BACKUP_ALERT_CMD is the active channel:
#   30 2 * * 0 /opt/codefox-crm/deploy/restore-verify.sh >> /var/log/codefox-crm-restore-verify.log 2>&1
#
# Usage:
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply]   clear what earlier runs left
#                                                   behind (dry run by default)
# With a remote configured it verifies the OFF-SITE object by default (that is the
# artifact a real disaster depends on); --local forces the newest local dump; a
# PATH verifies a specific file.
#
# The record: the last `restore-verify: OK` / `restore-verify: FAIL` line in the
# log is the verdict (scripts/fleet-backup-status.sh reads exactly that), and
# the OK line names the artifact, where it came from and every count checked.
# A failure also fires BACKUP_ALERT_CMD, whatever killed it.
#
# ponytail: this proves the dump is structurally restorable and not truncated
# (pg_restore --exit-on-error), has the expected table surface (MIN_TABLES) and
# clears whatever floors the box sets on users, leads, deals and contacts. It
# does NOT prove row *volume* matches prod — a mass-delete that leaves the
# floors standing would still pass. Upgrade path: a per-table row-count
# manifest written at dump time, asserted here.
set -euo pipefail

# The install dir this script was staged into (deploy/ sits one level below
# the compose file), so the same file is right wherever it is staged — the
# fleet box's /opt/codefox-crm or a `foxden init` install dir. An explicit COMPOSE_DIR in
# the environment still wins.
COMPOSE_DIR=${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}

log()    { echo "$(date -Is) restore-verify: $*"; }
notify() { [ -n "${BACKUP_ALERT_CMD:-}" ] && BACKUP_ALERT_MSG="$*" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true; }

work=""; cname="cfcrm-verify-$$"; made_pg=""
# Everything the drill makes in docker (the throwaway Postgres and its data
# volume) carries this label and its run's pid; the sweeps below find
# leftovers by that label or by the drill's own name prefix. Nothing else on
# the box is ever removed.
DRILL_LABEL=codefox.restore-verify=crm
PID_LABEL=codefox.restore-verify.pid
# The throwaway Postgres goes with its volume. The postgres image declares
# VOLUME /var/lib/postgresql/data, and `docker run --rm` plus a plain
# `docker rm -f` left that behind as an anonymous volume holding the whole
# restored database, every week: the explicit rm takes the container's
# removal lock first, so the daemon's auto-remove (the only path that would
# have taken the volume) finds it already in progress and gives up. Same leak
# Arctic had (ARC-119). The data dir is now a named, labelled volume the drill
# creates itself (cfcrm-verify-<pid>), removed by name here and, should that ever
# fail, found again by the next run. `-v` still clears anything anonymous the
# container picked up.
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
    notify "codefox-crm restore-verify FAILED rc=$rc host=$(hostname)"
  fi
}
trap cleanup EXIT
fail() { log "FAIL: $*"; exit 1; }

# Same .env loader as backup.sh (cron has a bare environment; real env wins;
# values read the way compose reads them — backup.sh says why that matters),
# plus the MIN_* floors below: the cron line carries no environment and the
# deploy rewrites it, so .env is where a box keeps a floor it has raised.
load_backup_env() {
  local f="$COMPOSE_DIR/.env" k v t
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    case "$k" in
      BACKUP_PASSPHRASE_FILE|BACKUP_PASSPHRASE|BACKUP_RCLONE_REMOTE|BACKUP_KEEP_DAYS|BACKUP_ALERT_CMD|BACKUP_HEARTBEAT_CMD|\
      MIN_TABLES|MIN_MIGRATIONS|MIN_USERS|MIN_LEADS|MIN_DEALS|MIN_CONTACTS|MIN_UPLOAD_FILES)
        [ -n "${!k:-}" ] && continue
        v=${v%%$'\r'}
        t="${v#"${v%%[![:space:]]*}"}"
        case "$t" in
          \"*) t=${t#\"}; v=${t%%\"*} ;;
          \'*) t=${t#\'}; v=${t%%\'*} ;;
          *)   v=${v%%[[:space:]]#*}
               v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}" ;;
        esac
        export "$k=$v" ;;
    esac
  done < "$f"
}
load_backup_env

# backup.sh's convention path when nothing names a passphrase: a box set up
# that way carries no line in .env, and its drill has to open what its backups
# wrote. BACKUP_PASSPHRASE_DEFAULT moves it for the contract tests, which must
# not pick up the passphrase of whatever box they happen to run on.
BACKUP_PASSPHRASE_DEFAULT=${BACKUP_PASSPHRASE_DEFAULT:-/etc/foxden/fennec-backup.pass}
if [ -z "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -z "${BACKUP_PASSPHRASE:-}" ] \
   && [ -e "$BACKUP_PASSPHRASE_DEFAULT" ]; then
  BACKUP_PASSPHRASE_FILE=$BACKUP_PASSPHRASE_DEFAULT
fi

BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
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
MIN_TABLES=${MIN_TABLES:-30}        # prod schema is ~44 tables; a wrong/empty/seed-only DB has far fewer
MIN_MIGRATIONS=${MIN_MIGRATIONS:-9} # schema_migrations rows expected (>=); only ever grows
MIN_USERS=${MIN_USERS:-1}           # at least the seeded owner
# Files in the uploads archive. 0 by default because a fresh install genuinely
# has none and a floor that fails on day one gets disabled rather than fixed —
# raise it in the box's .env once you know what this install holds, exactly
# like MIN_TABLES. The archive still has to exist and be readable at any value.
MIN_UPLOAD_FILES=${MIN_UPLOAD_FILES:-0}
# Rows in the tables a sales team would actually miss. 0 by default for the
# same reason as MIN_UPLOAD_FILES; the tables still have to exist, and their
# counts go in the OK line at any value, so a drill that restored an empty CRM
# says so before anyone has raised these.
MIN_LEADS=${MIN_LEADS:-0}
MIN_DEALS=${MIN_DEALS:-0}
MIN_CONTACTS=${MIN_CONTACTS:-0}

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
  for d in "$scratch_root"/cfcrm-verify-*; do
    [ -d "$d" ] || continue
    p=${d##*/cfcrm-verify-}; p=${p%%.*}
    owner_gone "$p" || continue
    leftover "$(du -sk "$d" 2>/dev/null | cut -f1)" "a killed run's scratch dir $d" rm -rf "$d"
  done
}

# A volume's size in KiB and whether it holds a restored Fennec database:
# "<kib> mine|other|none". Read by a throwaway on the drill's own Postgres
# image (already on the box, nothing pulled), with no network and the volume
# mounted read-only at the image's VOLUME path, so the look itself makes no
# anonymous volume. The fingerprint is Fennec's schema in a database catalogue
# (pg_class, filenode 1259 in a cluster nobody has VACUUM FULLed): pipeline_stages and
# schema_migrations together are in no other product's database.
inspect_volume() { # <volume>
  local r
  r=$(docker run --rm --network none --entrypoint sh \
    -v "$1:/var/lib/postgresql/data:ro" "$PG_IMAGE" -c '
      d=/var/lib/postgresql/data
      kib=$(du -sk "$d" | cut -f1); kind=none
      if [ -f "$d/PG_VERSION" ]; then
        kind=other
        for f in "$d"/base/*/1259; do
          grep -q pipeline_stages "$f" 2>/dev/null \
            && grep -q schema_migrations "$f" 2>/dev/null && { kind=mine; break; }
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
                docker ps -a --filter name=cfcrm-verify- --format '{{.Names}}'; } 2>/dev/null | sort -u); do
    case "$n" in cfcrm-verify-*) ;; *) continue ;; esac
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
# volumes, each a whole restored database. No label, no name, so they are
# told apart by content. One is taken only when ALL of these hold:
#   - dangling: no container, running or stopped, mounts it;
#   - named like an anonymous volume (64 hex), so never a compose volume such
#     as the live database's, not even while its stack is down;
#   - no compose project label;
#   - Fennec's schema inside (inspect_volume).
# Other dangling Postgres data (another product's drill, say) is listed as
# left alone, with its size, so the operator sees it; this script never
# removes it.
sweep_unlabelled() {
  local v r kind
  for v in $(docker volume ls -q --filter dangling=true 2>/dev/null); do
    case "$v" in *[!0-9a-f]*) continue ;; esac
    [ "${#v}" -eq 64 ] || continue
    [ -z "$(docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}' "$v" 2>/dev/null)" ] || continue
    r=$(inspect_volume "$v"); kind=${r#* }
    case "$kind" in
      mine)  leftover "${r%% *}" "an unlabelled drill volume $v (dangling, holds a restored Fennec database)" docker volume rm "$v" ;;
      other) log "left alone: dangling anonymous volume $v ($(( ${r%% *} / 1024 )) MB) holds Postgres data that is not Fennec's" ;;
    esac
  done
  return 0
}

# --cleanup-leaked [--apply]: clear what earlier runs left on the box, without
# running a drill. A dry run unless --apply, saying what it would remove and
# how much space that frees; safe to repeat. Run it with sudo: cron's scratch
# dirs are root's.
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

work=$(mktemp -d "$scratch_root/cfcrm-verify-$$.XXXXXX")

# 1. Pick the dump to verify.
src=""; mode="auto"; origin="path"
case "${1:-}" in
  --offsite) mode="offsite" ;;
  --local)   mode="local" ;;
  "")        mode="auto" ;;
  *)         src="$1" ;;
esac
if [ -z "$src" ]; then
  if [ "$mode" = "local" ] || { [ "$mode" = "auto" ] && [ -z "${BACKUP_RCLONE_REMOTE:-}" ]; }; then
    src=$(ls -1t "$BACKUP_DIR"/codefox_crm-*.dump.gpg "$BACKUP_DIR"/codefox_crm-*.dump 2>/dev/null | head -1 || true)
    [ -n "$src" ] || fail "no local dump in $BACKUP_DIR (pass a path, or configure off-site)"
    origin="local"
  else
    # Off-site is the default when a remote is set: verify the artifact a real
    # disaster actually depends on. Download to the workdir so it never lingers
    # in BACKUP_DIR and masks the next check.
    [ -n "${BACKUP_RCLONE_REMOTE:-}" ] || fail "off-site verify requested but BACKUP_RCLONE_REMOTE unset"
    # A remote that cannot be listed (bad credentials, deleted bucket) is a
    # different failure from an empty one, and says so; it used to read as "no
    # off-site backup found". The download is checked by hand for the same
    # reason: a bare rclone under `set -e` died with no FAIL line at all, and
    # fleet-backup-status.sh went on reporting the previous week's pass.
    listing=$(rclone lsf "$BACKUP_RCLONE_REMOTE" --include 'codefox_crm-*.dump.gpg') \
      || fail "cannot list $BACKUP_RCLONE_REMOTE (rclone config or credentials?)"
    newest=$(printf '%s\n' "$listing" | sort | tail -1)
    [ -n "$newest" ] || fail "no off-site backup found at $BACKUP_RCLONE_REMOTE"
    rclone copy "$BACKUP_RCLONE_REMOTE/$newest" "$work" --no-traverse \
      || fail "download of $newest from $BACKUP_RCLONE_REMOTE failed"
    src="$work/$newest"
    origin="off-site $BACKUP_RCLONE_REMOTE"
    log "pulled off-site $newest"
  fi
fi
[ -f "$src" ] || fail "dump not found: $src"
log "verifying $(basename "$src")  (image $PG_IMAGE)"

# 2. Decrypt if it's an encrypted dump.
dump="$src"
case "$src" in
  *.gpg)
    PASSPHRASE=""
    if [ -n "${BACKUP_PASSPHRASE_FILE:-}" ] && [ -s "$BACKUP_PASSPHRASE_FILE" ]; then
      PASSPHRASE=$(cat "$BACKUP_PASSPHRASE_FILE")
    elif [ -n "${BACKUP_PASSPHRASE:-}" ]; then
      PASSPHRASE=$BACKUP_PASSPHRASE
    fi
    [ -n "$PASSPHRASE" ] || fail "encrypted dump but no BACKUP_PASSPHRASE[_FILE] to decrypt it"
    dump="$work/restore.dump"
    printf '%s' "$PASSPHRASE" | gpg --batch --quiet --passphrase-fd 0 --decrypt -o "$dump" "$src" \
      || fail "decryption failed (wrong passphrase or corrupt file)"
    ;;
esac

# 3. Throwaway Postgres — isolated, torn down on exit.
# Clear a killed run's throwaway first, then make this run's own data volume.
sweep_pg_boxes
made_pg=1
docker volume create --label "$DRILL_LABEL" --label "$PID_LABEL=$$" "$cname" >/dev/null \
  || fail "could not create the throwaway's data volume"
# No --rm: drop_pg_box removes it, with its volumes (see there).
docker run -d --name "$cname" \
  --label "$DRILL_LABEL" --label "$PID_LABEL=$$" \
  -v "$cname:/var/lib/postgresql/data" \
  -e POSTGRES_USER=crm -e POSTGRES_PASSWORD=verify -e POSTGRES_DB=codefox_crm \
  "$PG_IMAGE" >/dev/null
ready=""
# A real query, not `pg_isready`. The postgres image runs a TEMPORARY server on
# the unix socket while it runs initdb, and `pg_isready` answers "accepting
# connections" against that one — before POSTGRES_DB has been created. The loop
# then broke early and pg_restore failed with `database "codefox_crm" does not
# exist`, intermittently, which reads exactly like a corrupt backup. `select 1`
# against the named database is true only once the database is really there.
for _ in $(seq 1 60); do
  if docker exec "$cname" psql -U crm -d codefox_crm -tAc 'select 1' >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[ -n "$ready" ] || fail "throwaway db never became ready"

# 4. Restore, streamed over stdin (no double-copy). --exit-on-error makes a
# truncated/corrupt archive FAIL here instead of silently loading half the data —
# safe because --no-owner --no-privileges suppress the only benign errors, and the
# schema uses no extensions/roles.
if ! docker exec -i "$cname" pg_restore -U crm -d codefox_crm \
      --no-owner --no-privileges --exit-on-error < "$dump" 2>"$work/restore.err"; then
  log "pg_restore errors:"; sed 's/^/    /' "$work/restore.err" | head -20
  fail "pg_restore did not complete cleanly — the dump is incomplete or corrupt"
fi

q() { docker exec "$cname" psql -U crm -d codefox_crm -tAc "$1"; }

# 5. Prove the expected surface + data actually came through.
tables=$(q "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")
migrations=$(q "SELECT count(*) FROM schema_migrations" 2>/dev/null) \
  || fail "schema_migrations missing — restore did not produce a migrated schema"
users=$(q "SELECT count(*) FROM users" 2>/dev/null) \
  || fail "users table missing — restore incomplete"
leads=$(q "SELECT count(*) FROM leads" 2>/dev/null) \
  || fail "leads table missing — restore incomplete"
deals=$(q "SELECT count(*) FROM deals" 2>/dev/null) \
  || fail "deals table missing — restore incomplete"
contacts=$(q "SELECT count(*) FROM contacts" 2>/dev/null) \
  || fail "contacts table missing — restore incomplete"

[ "${tables:-0}"     -ge "$MIN_TABLES" ]     || fail "only ${tables:-0} tables (< $MIN_TABLES) — restore is incomplete or the wrong/empty database"
[ "${migrations:-0}" -ge "$MIN_MIGRATIONS" ] || fail "schema_migrations has ${migrations:-0} rows (< $MIN_MIGRATIONS) — schema not fully applied"
[ "${users:-0}"      -ge "$MIN_USERS" ]      || fail "users has ${users:-0} rows (< $MIN_USERS) — data did not restore"
[ "${leads:-0}"      -ge "$MIN_LEADS" ]      || fail "leads has ${leads:-0} rows (< $MIN_LEADS) — data did not restore"
[ "${deals:-0}"      -ge "$MIN_DEALS" ]      || fail "deals has ${deals:-0} rows (< $MIN_DEALS) — data did not restore"
[ "${contacts:-0}"   -ge "$MIN_CONTACTS" ]   || fail "contacts has ${contacts:-0} rows (< $MIN_CONTACTS) — data did not restore"

# 6. The other half of a restore: the uploads archive from the SAME run.
#
# A dump that restores perfectly still loses every proposal and every signed
# partner agreement if its uploads sibling is missing — the rows survive and
# point at filenames that are not there. Verifying the pair is the only way the
# word "restorable" means what an operator thinks it means, so a missing
# sibling is a failure here rather than a note in a log.
stamp=$(basename "$src" | sed -n 's/^codefox_crm-\([0-9]\{8\}-[0-9]\{6\}\)\.dump\(\.gpg\)\?$/\1/p')
[ -n "$stamp" ] || fail "cannot read a run timestamp from $(basename "$src") — expected codefox_crm-YYYYmmdd-HHMMSS.dump[.gpg]"

srcdir=$(dirname "$src")
uploads=""
for cand in "$srcdir/codefox_crm-uploads-$stamp.tar.gpg" "$srcdir/codefox_crm-uploads-$stamp.tar"; do
  [ -f "$cand" ] && { uploads="$cand"; break; }
done
# Verified off-site, so the sibling is off-site too — pull it the same way.
# Listed first, so a sibling that is not there (that night's uploads half never
# shipped) and one that is there but will not come down fail differently: the
# first is a backup to fix, the second is the remote. A download that failed
# used to be reported as the sibling being absent.
if [ -z "$uploads" ] && [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
  name="codefox_crm-uploads-$stamp.tar.gpg"
  found=$(rclone lsf "$BACKUP_RCLONE_REMOTE" --include "$name") \
    || fail "cannot list $BACKUP_RCLONE_REMOTE (rclone config or credentials?)"
  if [ -n "$found" ]; then
    { rclone copy "$BACKUP_RCLONE_REMOTE/$name" "$work" --no-traverse && [ -f "$work/$name" ]; } \
      || fail "download of $name from $BACKUP_RCLONE_REMOTE failed"
    uploads="$work/$name"
    log "pulled off-site $name"
  fi
fi
[ -n "$uploads" ] || fail "no uploads archive for run $stamp — a restore from this dump would lose every proposal and partner agreement"

tarball="$uploads"
case "$uploads" in
  *.gpg)
    [ -n "${PASSPHRASE:-}" ] || fail "encrypted uploads archive but no BACKUP_PASSPHRASE[_FILE] to decrypt it"
    tarball="$work/uploads.tar"
    printf '%s' "$PASSPHRASE" | gpg --batch --quiet --passphrase-fd 0 --decrypt -o "$tarball" "$uploads" \
      || fail "uploads archive decryption failed (wrong passphrase or corrupt file)"
    ;;
esac

# `tar -t` walks every header to the end, so a stream truncated part-way through
# fails here — the same false-green the dump's --exit-on-error closes.
tar -tf "$tarball" > "$work/uploads.list" 2>"$work/uploads.err" \
  || { log "tar errors:"; sed 's/^/    /' "$work/uploads.err" | head -10; fail "uploads archive is truncated or corrupt"; }
files=$(grep -cv '/$' "$work/uploads.list" || true)
[ "${files:-0}" -ge "$MIN_UPLOAD_FILES" ] \
  || fail "uploads archive holds ${files:-0} files (< $MIN_UPLOAD_FILES) — set MIN_UPLOAD_FILES to what this install actually has"

log "OK: $(basename "$src") ($origin) — $tables tables, $migrations migrations applied, $users users, $leads leads, $deals deals, $contacts contacts, $files uploaded files. Backup is restorable."
