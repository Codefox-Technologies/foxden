#!/usr/bin/env bash
# Prove a Corsac backup is actually restorable — the half that "we take nightly
# dumps" usually skips. Decrypts a dump and restores it into a THROWAWAY
# Postgres container (never the live db), fails on any restore error, then
# checks the schema and data really came through. Exits non-zero (saying why)
# on a bad backup, so cron surfaces it instead of it being discovered during an
# outage.
#
# It then verifies the ARTIFACT archive from the same run, and — the check that
# actually matters for this product — **cross-references every
# artifact_revisions.file_key in the restored database against the archive's
# table of contents**. A dump that restores perfectly is still a catalogue of
# evidence whose bytes are gone if its `corsac-data` sibling is missing or
# short. Anything less than this cross-check would let a backup pass while the
# sealed PDF behind a `/verify/{vtoken}` page is unproducible, which is the
# exact failure the two-store split creates.
#
# Once Corsac keeps its files in Vulpes Library (LIBRARY_FILES_SECRET and
# LIBRARY_ORIGIN both set), new files
# are written there and only the ones not yet moved stay on the volume. Then a
# file_key missing from the archive is not a failure here: its bytes are in
# Library's store, and Library's own backup proves them (its deploy/backup.sh
# fails a run that lacks any suite object's bytes). The drill says how many it
# left to Library. Without those two keys the cross-check is as strict as ever.
#
# Cron (root), weekly (log stdout only so failures reach cron MAILTO):
#   30 2 * * 0 /opt/corsac/deploy/restore-verify.sh >> /var/log/corsac-restore-verify.log
#
# Usage:
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply]   clear what earlier runs left
#                                                   behind (dry run by default)
# With a remote configured it verifies the OFF-BOX object by default (that is
# the artifact a real disaster depends on); --local forces the newest local
# dump; a PATH verifies a specific file.
#
# What this does NOT prove: row *volume* matches prod (a mass-delete captured
# in a dump still passes), and it does not boot an app against the restore. The
# runbook's manual drill (§6) does that last mile.
set -euo pipefail

COMPOSE_DIR=${COMPOSE_DIR:-/opt/corsac}

log()    { echo "$(date '+%Y-%m-%dT%H:%M:%S%z') restore-verify: $*"; }
notify() { [ -n "${BACKUP_ALERT_CMD:-}" ] && BACKUP_ALERT_MSG="$*" sh -c "$BACKUP_ALERT_CMD" >/dev/null 2>&1 || true; }

work=""; cname="corsac-verify-$$"; made_pg=""
# Everything the drill makes in docker (the throwaway Postgres and its data
# volume) carries this label and its run's pid; the sweeps below find
# leftovers by that label or by the drill's own name prefix. Nothing else on
# the box is ever removed.
DRILL_LABEL=codefox.restore-verify=corsac
PID_LABEL=codefox.restore-verify.pid
# The throwaway Postgres goes with its volume. The postgres image declares
# VOLUME /var/lib/postgresql/data, and `docker run --rm` plus a plain
# `docker rm -f` left that behind as an anonymous volume holding the whole
# restored database, every week: the explicit rm takes the container's
# removal lock first, so the daemon's auto-remove (the only path that would
# have taken the volume) finds it already in progress and gives up. Same leak
# Arctic had (ARC-119). The data dir is now a named, labelled volume the drill
# creates itself (corsac-verify-<pid>), removed by name here and, should that ever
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
    notify "corsac restore-verify FAILED rc=$rc host=$(hostname)"
  fi
}
trap cleanup EXIT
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

# Whether <key> is set (non-empty) in the environment or in .env, the last line
# winning as in compose. Only set or unset is kept: the value is a secret.
env_has() {
  local f="$COMPOSE_DIR/.env" k v found=""
  [ -n "${!1:-}" ] && return 0
  [ -f "$f" ] || return 1
  while IFS='=' read -r k v || [ -n "$k" ]; do
    k="${k#"${k%%[![:space:]]*}"}"; k="${k%"${k##*[![:space:]]}"}"
    [ "$k" = "$1" ] || continue
    v=${v%%$'\r'}
    v="${v#"${v%%[![:space:]]*}"}"; v="${v%"${v##*[![:space:]]}"}"
    v=${v#\"}; v=${v%\"}; v=${v#\'}; v=${v%\'}
    found=${v:+1}
  done < "$f"
  [ -n "$found" ]
}
# Where the app keeps its files (productObjectStore in packages/shared): in
# Library when both are set, the local volume otherwise. Library's origin never
# comes from an apex, so LIBRARY_ORIGIN is the only one.
files_in_library=""
if env_has LIBRARY_FILES_SECRET && env_has LIBRARY_ORIGIN; then files_in_library=1; fi

BACKUP_DIR=${BACKUP_DIR:-$COMPOSE_DIR/backups}
# The throwaway Postgres runs the image the stack's database service runs, read
# from the compose file on every run, digest included (suite DB plan §8.5). No
# fallback tag: a drill on a guessed image proves something adjacent to the
# question, and the old greps each matched one form of image line, so a digest
# pin quietly sent them to their fallback. PG_IMAGE in the environment still
# wins (the tests, an operator drilling on purpose). This block is the same in
# every product's restore-verify.sh; scripts/check-drill-image.sh holds them to
# it and to their compose files.
PG_COMPOSE=compose.prod.yaml PG_SERVICE=db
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
MIN_TABLES=${MIN_TABLES:-20}        # a wrong/empty/seed-only database has far fewer
MIN_MIGRATIONS=${MIN_MIGRATIONS:-9} # schema_migrations rows expected (>=); only ever grows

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
  for d in "$scratch_root"/corsac-verify-*; do
    [ -d "$d" ] || continue
    p=${d##*/corsac-verify-}; p=${p%%.*}
    owner_gone "$p" || continue
    leftover "$(du -sk "$d" 2>/dev/null | cut -f1)" "a killed run's scratch dir $d" rm -rf "$d"
  done
}

# A volume's size in KiB and whether it holds a restored Corsac database:
# "<kib> mine|other|none". Read by a throwaway on the drill's own Postgres
# image (already on the box, nothing pulled), with no network and the volume
# mounted read-only at the image's VOLUME path, so the look itself makes no
# anonymous volume. The fingerprint is Corsac's schema in a database catalogue
# (pg_class, filenode 1259 in a cluster nobody has VACUUM FULLed): seal_certificates and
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
          grep -q seal_certificates "$f" 2>/dev/null \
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
                docker ps -a --filter name=corsac-verify- --format '{{.Names}}'; } 2>/dev/null | sort -u); do
    case "$n" in corsac-verify-*) ;; *) continue ;; esac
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
#   - Corsac's schema inside (inspect_volume).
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
      mine)  leftover "${r%% *}" "an unlabelled drill volume $v (dangling, holds a restored Corsac database)" docker volume rm "$v" ;;
      other) log "left alone: dangling anonymous volume $v ($(( ${r%% *} / 1024 )) MB) holds Postgres data that is not Corsac's" ;;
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

work=$(mktemp -d "$scratch_root/corsac-verify-$$.XXXXXX")

# 1. Pick the dump to verify.
src=""; mode="auto"
case "${1:-}" in
  --offsite) mode="offsite" ;;
  --local)   mode="local" ;;
  "")        mode="auto" ;;
  *)         src="$1" ;;
esac
if [ -z "$src" ]; then
  if [ "$mode" = "local" ] || { [ "$mode" = "auto" ] && [ -z "${BACKUP_RCLONE_REMOTE:-}" ]; }; then
    src=$(ls -1t "$BACKUP_DIR"/corsac-2*.dump.gpg "$BACKUP_DIR"/corsac-2*.dump 2>/dev/null | head -1 || true)
    [ -n "$src" ] || fail "no local dump in $BACKUP_DIR (pass a path, or configure off-box)"
  else
    # Off-box is the default when a remote is set: verify the artifact a real
    # disaster actually depends on. Download to the workdir so it never lingers
    # in BACKUP_DIR and masks the next check.
    [ -n "${BACKUP_RCLONE_REMOTE:-}" ] || fail "off-box verify requested but BACKUP_RCLONE_REMOTE unset"
    newest=$(rclone lsf "$BACKUP_RCLONE_REMOTE" --include 'corsac-2*.dump.gpg' 2>/dev/null | sort | tail -1 || true)
    [ -n "$newest" ] || fail "no off-box backup found at $BACKUP_RCLONE_REMOTE"
    rclone copy "$BACKUP_RCLONE_REMOTE/$newest" "$work" --no-traverse
    src="$work/$newest"
    log "pulled off-box $newest"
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
  -e POSTGRES_USER=corsac -e POSTGRES_PASSWORD=verify -e POSTGRES_DB=corsac \
  "$PG_IMAGE" >/dev/null
ready=""
# A real query, not `pg_isready`. The postgres image runs a TEMPORARY server on
# the unix socket while it runs initdb, and `pg_isready` answers "accepting
# connections" against that one — before POSTGRES_DB has been created. `select
# 1` against the named database is true only once the database is really there.
for _ in $(seq 1 60); do
  if docker exec "$cname" psql -U corsac -d corsac -tAc 'select 1' >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[ -n "$ready" ] || fail "throwaway db never became ready"

# 4. Restore, streamed over stdin (no double-copy). --exit-on-error makes a
# truncated/corrupt archive FAIL here instead of silently loading half the data.
if ! docker exec -i "$cname" pg_restore -U corsac -d corsac \
      --no-owner --no-privileges --exit-on-error < "$dump" 2>"$work/restore.err"; then
  log "pg_restore errors:"; sed 's/^/    /' "$work/restore.err" | head -20
  fail "pg_restore did not complete cleanly — the dump is incomplete or corrupt"
fi

q() { docker exec "$cname" psql -U corsac -d corsac -tAc "$1"; }

# 5. Prove the expected surface + data actually came through.
tables=$(q "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")
migrations=$(q "SELECT count(*) FROM schema_migrations" 2>/dev/null) \
  || fail "schema_migrations missing — restore did not produce a migrated schema"
certs=$(q "SELECT count(*) FROM seal_certificates" 2>/dev/null) \
  || fail "seal_certificates missing — restore incomplete"

[ "${tables:-0}"     -ge "$MIN_TABLES" ]     || fail "only ${tables:-0} tables (< $MIN_TABLES) — restore is incomplete or the wrong/empty database"
[ "${migrations:-0}" -ge "$MIN_MIGRATIONS" ] || fail "schema_migrations has ${migrations:-0} rows (< $MIN_MIGRATIONS) — schema not fully applied"
# Not a floor with a knob: an instance that has ever booted has exactly one
# active row, and zero means either the wrong database or a restore that lost
# the identity every sealed artifact is signed with.
[ "${certs:-0}"      -ge 1 ]                 || fail "seal_certificates is empty — this database never booted, or the restore lost the seal identity"

# 6. The other half of a restore: the artifact archive from the SAME run.
# Two POSIX BRE alternatives rather than one pattern ending `\(\.gpg\)\?`:
# `\?` is a GNU extension. On the box (GNU sed) either spelling works, but on a
# BSD sed — a developer running deploy/backup-selftest.sh on macOS — the GNU
# form silently matches nothing and every backup "has no artifact archive".
stamp=$(basename "$src" | sed -n \
  -e 's/^corsac-\([0-9]\{8\}-[0-9]\{6\}\)\.dump$/\1/p' \
  -e 's/^corsac-\([0-9]\{8\}-[0-9]\{6\}\)\.dump\.gpg$/\1/p')
[ -n "$stamp" ] || fail "cannot read a run timestamp from $(basename "$src") — expected corsac-YYYYmmdd-HHMMSS.dump[.gpg]"

srcdir=$(dirname "$src")
archive=""
for cand in "$srcdir/corsac-data-$stamp.tar.gpg" "$srcdir/corsac-data-$stamp.tar"; do
  [ -f "$cand" ] && { archive="$cand"; break; }
done
# Verified off-box, so the sibling is off-box too — pull it the same way.
if [ -z "$archive" ] && [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
  name="corsac-data-$stamp.tar.gpg"
  if rclone copy "$BACKUP_RCLONE_REMOTE/$name" "$work" --no-traverse 2>/dev/null && [ -f "$work/$name" ]; then
    archive="$work/$name"
    log "pulled off-box $name"
  fi
fi
[ -n "$archive" ] || fail "no artifact archive for run $stamp — a restore from this dump would lose every sealed PDF, every source upload and every signature image"

tarball="$archive"
case "$archive" in
  *.gpg)
    [ -n "${PASSPHRASE:-}" ] || fail "encrypted artifact archive but no BACKUP_PASSPHRASE[_FILE] to decrypt it"
    tarball="$work/corsac-data.tar"
    printf '%s' "$PASSPHRASE" | gpg --batch --quiet --passphrase-fd 0 --decrypt -o "$tarball" "$archive" \
      || fail "artifact archive decryption failed (wrong passphrase or corrupt file)"
    ;;
esac

# `tar -t` walks every header to the end, so a stream truncated part-way through
# fails here — the same false-green the dump's --exit-on-error closes.
tar -tf "$tarball" > "$work/raw.list" 2>"$work/tar.err" \
  || { log "tar errors:"; sed 's/^/    /' "$work/tar.err" | head -10; fail "artifact archive is truncated or corrupt"; }
# `tar -cf - -C /data .` writes paths as `./artifacts/…`; storage keys have no
# leading `./`. Normalize once so the comparison below is on storage keys.
sed 's|^\./||' "$work/raw.list" | grep -v '/$' | LC_ALL=C sort -u > "$work/keys.list"
files=$(wc -l < "$work/keys.list" | tr -d ' ')

# 7. THE cross-check: every file_key the restored catalogue points at must be
# in the archive. `documents.source_file_key` and `certificate_file_key` are
# nullable and a draft legitimately has neither, so only non-null values count;
# `artifact_revisions.file_key` is NOT NULL and every row is a sealed artifact
# that must be producible.
q "SELECT file_key FROM artifact_revisions
   UNION SELECT source_file_key FROM documents WHERE source_file_key IS NOT NULL
   UNION SELECT certificate_file_key FROM documents WHERE certificate_file_key IS NOT NULL" \
  | sed '/^$/d' | LC_ALL=C sort -u > "$work/expected.list"
expected=$(wc -l < "$work/expected.list" | tr -d ' ')
# LC_ALL=C on both sorts above and on comm here, and it is load-bearing:
# `sort` collates by LC_COLLATE (en_US.UTF-8 gives punctuation no primary
# weight) while `comm` compares byte-wise, so a locale-sorted file is "not in
# sorted order" to comm — it prints three warnings, exits 1, and `set -e` kills
# this script at exactly this line, before any OK or FAIL is logged. Ubuntu's
# cron applies /etc/default/locale (LANG=en_US.UTF-8) through PAM, so the drill
# died here on every scheduled run from 30 Aug to 10 Sep 2026 while its log
# looked like it was working.
LC_ALL=C comm -23 "$work/expected.list" "$work/keys.list" > "$work/missing.list"
missing=$(wc -l < "$work/missing.list" | tr -d ' ')
if [ "$missing" -ne 0 ] && [ -n "$files_in_library" ]; then
  log "OK: $tables tables, $migrations migrations applied, $certs seal certificates, $files stored objects; $((expected - missing)) of $expected referenced file_keys are in this archive, and the other $missing are kept in Vulpes Library (LIBRARY_FILES_SECRET and LIBRARY_ORIGIN are set), whose own backup proves their bytes, so they are not checked here. Backup is restorable, with Library's."
  exit 0
fi
if [ "$missing" -ne 0 ]; then
  log "first missing keys:"; sed 's/^/    /' "$work/missing.list" | head -10
  fail "$missing of $expected file_keys in the restored database have no bytes in the archive — this backup restores a catalogue of evidence that cannot be produced"
fi

log "OK: $tables tables, $migrations migrations applied, $certs seal certificates, $files stored objects, all $expected referenced file_keys present. Backup is restorable."
