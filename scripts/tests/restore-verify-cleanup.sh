#!/usr/bin/env bash
# Cleanup test for a product's deploy/restore-verify.sh, the weekly restore
# drill. One test for every product whose drill restores a Postgres dump into
# a throwaway container: until Dec 2026 each product held its own copy of
# this file, alike but for the names below.
#
# Self-contained, no docker daemon. The stub `docker` keeps a tiny model of
# what a real daemon would be left holding: a `docker run` of the throwaway
# Postgres creates a container, plus an anonymous volume unless something is
# mounted at /var/lib/postgresql/data (the postgres image declares that
# VOLUME); `rm -f` removes only the container, `rm -f -v` its anonymous volume
# too, and a named volume goes only with `volume rm`. Every scenario, passing
# or failing, must leave no container, no volume and no scratch directory.
#
# The regression this guards: the drill ran its throwaway with `--rm` and
# removed it with a plain `docker rm -f`, which takes the container from the
# daemon's auto-remove and leaves its anonymous volume (a whole restored
# database) dangling on the prod box, every week (ARC-119, found on Arctic).
# Cases 9-10 cover `--cleanup-leaked`, which clears what those runs already
# left.
#
# A product is a row of the table below. One with cases of its own, or a row that
# cannot be here, has them in its deploy/tests/restore-verify-cleanup-own.sh,
# which this file sources.
#
# Usage: scripts/tests/restore-verify-cleanup.sh <product>
set -uo pipefail

PRODUCT=${1:-}
[ -n "$PRODUCT" ] || { echo "usage: scripts/tests/restore-verify-cleanup.sh <product>" >&2; exit 2; }
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DIR=products/$PRODUCT    # the product's folder, from the repository root
# The row: what differs between two products whose drills are otherwise alike.
PFX=                     # the throwaway's name, and its scratch dir's
STEM=                    # the dump is <STEM>-<stamp>.<EXT>
ARCHIVE=                 # the sibling archive from the same run is <ARCHIVE>-<stamp>.tar; empty: the dump alone
NAME=                    # how the drill names the product ("holds a restored <NAME> database")
EXT=dump                             # the dump's extension
PROJECT=$PRODUCT                     # the stack's compose project
LIVE_VOLUME=${PRODUCT}_pgdata        # the live database's volume
case "$PRODUCT" in
  admin)          DIR=products/admin/apps/auth PFX=cfauth-verify- STEM=codefox_auth NAME=Admin ;;
  arctic)         PFX=arctic-restore-verify- STEM=recall NAME=Arctic EXT=pgdump PROJECT=codefox-recall LIVE_VOLUME=codefox-recall_arctic-pg ;;
  communications) PFX=communications-verify- STEM=communications ARCHIVE=communications-attachments NAME=Communications ;;
  corsac)         PFX=corsac-verify- STEM=corsac ARCHIVE=corsac-data NAME=Corsac ;;
  crm)            PFX=cfcrm-verify- STEM=codefox_crm ARCHIVE=codefox_crm-uploads NAME=Fennec ;;
  growth)         PFX=growth-verify- STEM=growth ARCHIVE=growth-uploads NAME=Growth ;;
  pampas)         PFX=pampas-verify- STEM=pampas ARCHIVE=pampas-uploads NAME=Pampas ;;
esac
pass=0 fail=0
ok()   { echo "PASS: $1"; pass=$((pass + 1)); }
bad()  { echo "FAIL: $1"; fail=$((fail + 1)); }
assert_eq()       { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got [$2], want [$3])"; fi; }
assert_contains() { case "$2" in *"$3"*) ok "$1" ;; *) bad "$1 (missing: $3)" ;; esac; }

WORK=$(mktemp -d)
trap '[ -n "${KEEP:-}" ] && echo "kept $WORK" || rm -rf "$WORK"' EXIT

OWN="$ROOT/$DIR/deploy/tests/restore-verify-cleanup-own.sh"
# shellcheck source=/dev/null
[ ! -f "$OWN" ] || . "$OWN"
[ -n "$PFX" ] || { echo "restore-verify-cleanup: no row for '$PRODUCT' here, and no $DIR/deploy/tests/restore-verify-cleanup-own.sh" >&2; exit 2; }
SCRIPT="$ROOT/$DIR/deploy/restore-verify.sh"
LABEL=codefox.restore-verify=$PRODUCT
# The same in every run, so set once: the label the stub answers with.
export STUB_LABEL="$LABEL"

# --- the stub docker --------------------------------------------------------
# State lives under $STUB_STATE: containers/<name> (holding "labelled" when it
# was run with the drill's label) and volumes/<name>, one key=value per line:
#   label=1    carries the drill's label
#   pid=N      its codefox.restore-verify.pid label
#   kib=N      what `du -sk` would say (default 512000)
#   kind=K     what the fingerprint would find: mine | other | none
#   compose=P  a com.docker.compose.project label
#   attached=1 some container outside this model mounts it
# A container's anonymous volume is volumes/anon-<name>; a volume is dangling
# unless attached=1, or a container of its name (or anon-<that name>) exists.
#   STUB_RUN_FAIL=1       `run -d` creates the container, then fails to start it
#   STUB_NOT_READY=1      the readiness query never answers
#   STUB_RESTORE=fail     pg_restore exits 1
#   STUB_RESTORE=hang     pg_restore blocks (writes its pid to $STUB_STATE/hang.pid)
#   STUB_PSQL_FAIL=1      every count query exits 1
#   STUB_VOLRM_FAIL=1     `volume rm` of the drill's own volume fails
STUB="$WORK/bin"; mkdir -p "$STUB"
cat > "$STUB/docker" <<'STUBEOF'
#!/usr/bin/env bash
echo "docker $*" >> "$STUB_STATE/log"
C="$STUB_STATE/containers" V="$STUB_STATE/volumes"
mkdir -p "$C" "$V"
script=${*: -1}
field() { sed -n "s/^$2=//p" "$V/$1" 2>/dev/null | head -1; }
attached() { # <volume>
  [ "$(field "$1" attached)" = 1 ] && return 0
  [ -e "$C/$1" ] && return 0
  case "$1" in anon-*) [ -e "$C/${1#anon-}" ] && return 0 ;; esac
  return 1
}
case "$*" in
  "info") exit 0 ;;
  "volume create "*)
    name=$script pid=""
    for a in "$@"; do case "$a" in codefox.restore-verify.pid=*) pid=${a#*=} ;; esac; done
    printf 'label=1\npid=%s\nkind=mine\n' "$pid" > "$V/$name"; echo "$name"; exit 0 ;;
  "volume rm "*)
    v=$3
    [ -e "$V/$v" ] || { echo "Error: no such volume: $v" >&2; exit 1; }
    attached "$v" && { echo "Error: volume is in use" >&2; exit 1; }
    [ "${STUB_VOLRM_FAIL:-0}" = 1 ] && [ "$(field "$v" label)" = 1 ] && { echo "Error: daemon hiccup" >&2; exit 1; }
    rm -f "$V/$v"; exit 0 ;;
  "volume ls -q --filter label="*)
    for f in "$V"/*; do [ -e "$f" ] || continue; [ "$(field "${f##*/}" label)" = 1 ] && echo "${f##*/}"; done; exit 0 ;;
  "volume ls -q --filter dangling=true")
    for f in "$V"/*; do [ -e "$f" ] || continue; attached "${f##*/}" || echo "${f##*/}"; done; exit 0 ;;
  "volume inspect -f "*)
    v=$script; [ -e "$V/$v" ] || exit 1
    case "$4" in
      *codefox.restore-verify.pid*) field "$v" pid ;;
      *com.docker.compose.project*) field "$v" compose ;;
    esac
    exit 0 ;;
  "inspect -f "*)
    n=$script; [ -e "$C/$n" ] || exit 1
    out=""; [ -e "$V/anon-$n" ] && out="anon-$n "; [ -e "$V/$n" ] && out="$out$n "
    echo "$out"; exit 0 ;;
  "run --rm --network none --entrypoint sh "*)
    v=""; prev=""
    for a in "$@"; do [ "$prev" = -v ] && v=${a%%:*}; prev=$a; done
    [ -e "$V/$v" ] || exit 1
    echo "$(field "$v" kib | grep . || echo 512000) $(field "$v" kind | grep . || echo none)"; exit 0 ;;
  # `--rm` changes nothing here: the drill's own `rm -f` takes the container
  # first, and the daemon's auto-remove (which would take the volume) then
  # finds the removal already in progress and gives up.
  "run -d --name "*|"run -d --rm --name "*)
    name=""; prev=""
    for a in "$@"; do [ "$prev" = --name ] && name=$a; prev=$a; done
    case " $* " in *" --label $STUB_LABEL "*) echo labelled > "$C/$name" ;; *) : > "$C/$name" ;; esac
    case " $* " in
      *" -v $name:/var/lib/postgresql/data "*) ;;
      *) : > "$V/anon-$name" ;;
    esac
    [ "${STUB_RUN_FAIL:-0}" = 1 ] && { echo "Error: failed to start container" >&2; exit 125; }
    echo "cid-$name"; exit 0 ;;
  "ps -a --filter label="*)
    for f in "$C"/*; do [ -e "$f" ] || continue; grep -q labelled "$f" && echo "${f##*/}"; done; exit 0 ;;
  "ps -a "*) ls -A "$C"; exit 0 ;;
  "rm -f -v "*) rm -f "$C/$4" "$V/anon-$4"; exit 0 ;;
  "rm -f "*)    rm -f "$C/$3"; exit 0 ;;   # the volume stays: the leak
  "exec "*" pg_restore "*)
    cat > /dev/null
    case "${STUB_RESTORE:-ok}" in
      fail) echo "pg_restore: error: could not execute query" >&2; exit 1 ;;
      hang) echo $$ > "$STUB_STATE/hang.pid"; exec /bin/sleep 30 ;;
    esac
    exit 0 ;;
  "exec "*" psql "*)
    case "$script" in
      "select 1") [ "${STUB_NOT_READY:-0}" = 1 ] && exit 2; exit 0 ;;
      *file_key*) exit 0 ;;   # Corsac: the restored rows reference no stored file
    esac
    [ "${STUB_PSQL_FAIL:-0}" = 1 ] && { echo "psql: error" >&2; exit 1; }
    echo 999; exit 0 ;;
esac
echo "stub docker: unexpected call: $*" >&2
exit 99
STUBEOF
chmod +x "$STUB/docker"
# Only for the never-ready case: its one-second polls, made instant.
NOSLEEP="$WORK/nosleep"; mkdir -p "$NOSLEEP"
printf '#!/bin/sh\nexit 0\n' > "$NOSLEEP/sleep"; chmod +x "$NOSLEEP/sleep"

# --- fixtures: a dump and, where the product has one, the sibling archive from the same run
FIX="$WORK/fixtures"; mkdir -p "$FIX"
DUMP="$FIX/$STEM-20261011-013501.$EXT"
printf 'PGDMP\001dump' > "$DUMP"
if [ -n "$ARCHIVE" ]; then
  mkdir -p "$FIX/files"; printf 'one' > "$FIX/files/one"
  tar -cf "$FIX/$ARCHIVE-20261011-013501.tar" -C "$FIX/files" .
fi

start_case() { # <name>: a fresh install dir, stub state and TMPDIR
  CASE="$WORK/$1"; mkdir -p "$CASE/stack/deploy" "$CASE/state" "$CASE/tmp"
  OUT="$CASE/out.log"
}
case_env() { # the environment every run gets, then its own extras
  env PATH="$STUB:$PATH" STUB_STATE="$CASE/state" TMPDIR="$CASE/tmp" \
      COMPOSE_DIR="$CASE/stack" BACKUP_ALERT_CMD= BACKUP_RCLONE_REMOTE= PG_IMAGE=postgres:19-alpine "$@"
}
run_case() { # <name> [ENV=val ...] -- <restore-verify.sh args...>
  local name=$1; shift
  start_case "$name"
  local envs=()
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done
  [ "${1:-}" = "--" ] && shift
  case_env ${envs[@]+"${envs[@]}"} bash "$SCRIPT" "$@" > "$OUT" 2>&1
  RC=$?
}
# Nothing may survive a run: no container, no volume, no scratch dir.
assert_clean() { # <label>
  assert_eq "$1: no container left" "$(ls -A "$CASE/state/containers" 2>/dev/null | tr '\n' ' ')" ""
  assert_eq "$1: no volume left"    "$(ls -A "$CASE/state/volumes" 2>/dev/null | tr '\n' ' ')" ""
  assert_eq "$1: no scratch dir left" "$(ls -A "$CASE/tmp" | tr '\n' ' ')" ""
}

# ---- 1. passes --------------------------------------------------------------
run_case pg_ok -- "$DUMP"
assert_eq "pg ok: exit 0" "$RC" 0
assert_contains "pg ok: says it is restorable" "$(cat "$OUT")" "Backup is restorable"
assert_contains "pg ok: the throwaway is removed with its volume" "$(cat "$CASE/state/log")" "rm -f -v $PFX"
assert_contains "pg ok: the data volume is the drill's own, labelled" "$(cat "$CASE/state/log")" "volume create --label $LABEL --label codefox.restore-verify.pid="
assert_contains "pg ok: the throwaway is labelled" "$(cat "$CASE/state/log")" "--label $LABEL --label codefox.restore-verify.pid="
assert_contains "pg ok: the data volume is removed by name" "$(cat "$CASE/state/log")" "volume rm $PFX"
assert_clean "pg ok"

# ---- 2. pg_restore fails ----------------------------------------------------
run_case pg_restore_fails STUB_RESTORE=fail -- "$DUMP"
assert_eq "pg_restore fails: exit 1" "$RC" 1
assert_contains "pg_restore fails: says why" "$(cat "$OUT")" "pg_restore did not complete cleanly"
assert_clean "pg_restore fails"

# ---- 3. the queries fail ----------------------------------------------------
run_case psql_fails STUB_PSQL_FAIL=1 -- "$DUMP"
assert_eq "psql fails: exit 1" "$RC" 1
assert_clean "psql fails"

# ---- 4. the throwaway is created but never starts ---------------------------
run_case run_fails STUB_RUN_FAIL=1 -- "$DUMP"
assert_eq "run fails: exit 1" "$RC" 1
assert_contains "run fails: says why" "$(cat "$OUT")" "could not start a throwaway Postgres"
assert_clean "run fails"

# ---- 5. the throwaway never becomes ready -----------------------------------
start_case not_ready
PATH="$NOSLEEP:$PATH" case_env STUB_NOT_READY=1 bash "$SCRIPT" "$DUMP" > "$OUT" 2>&1; RC=$?
assert_eq "never ready: exit 1" "$RC" 1
assert_contains "never ready: says why" "$(cat "$OUT")" "never became ready"
assert_clean "never ready"

# ---- 6. killed mid-restore (TERM): still cleans up --------------------------
start_case killed
# `env` directly, not case_env: `$!` of a backgrounded function is the
# subshell running it, and the signal has to reach the script itself.
env PATH="$STUB:$PATH" STUB_STATE="$CASE/state" TMPDIR="$CASE/tmp" \
    COMPOSE_DIR="$CASE/stack" BACKUP_ALERT_CMD= BACKUP_RCLONE_REMOTE= PG_IMAGE=postgres:19-alpine \
    STUB_RESTORE=hang bash "$SCRIPT" "$DUMP" > "$OUT" 2>&1 &
pid=$!
for _ in $(seq 1 100); do [ -s "$CASE/state/hang.pid" ] && break; sleep 0.1; done
if [ -s "$CASE/state/hang.pid" ]; then
  kill -TERM "$pid"; kill -TERM "$(cat "$CASE/state/hang.pid")" 2>/dev/null
  wait "$pid"; RC=$?
  assert_eq "killed: exits 143 (TERM)" "$RC" 143
  assert_clean "killed"
else
  kill "$pid" 2>/dev/null; wait "$pid" 2>/dev/null
  bad "killed: pg_restore never started (out: $(tr '\n' ' ' < "$OUT"))"
fi

# ---- the product's own cases, where it has any ------------------------------
if [ "$(type -t own_cases)" = function ]; then own_cases; fi

# ---- 7. a run killed outright (SIGKILL, OOM, reboot) is cleared next time --
# No trap runs for those, so what the dead run held is still there: its
# throwaway, that throwaway's volume and its scratch dir with the decrypted
# dump in it. The next run removes all three, and leaves a live run's alone.
start_case stale
sh -c 'exit 0' & dead=$!; wait "$dead"
sleep 30 & live=$!
mkdir -p "$CASE/state/containers" "$CASE/state/volumes"
for p in "$dead" "$live"; do
  : > "$CASE/state/containers/$PFX$p"
  : > "$CASE/state/volumes/anon-$PFX$p"
  mkdir -p "$CASE/tmp/$PFX$p.Ab12Cd"
  printf 'PGDMP' > "$CASE/tmp/$PFX$p.Ab12Cd/restore.dump"
done
case_env bash "$SCRIPT" "$DUMP" > "$OUT" 2>&1; RC=$?
assert_eq "stale: exit 0" "$RC" 0
assert_contains "stale: says what it removed" "$(cat "$OUT")" "removed a killed run's throwaway $PFX$dead"
assert_eq "stale: only the live run's container is left" "$(ls -A "$CASE/state/containers" | tr '\n' ' ')" "$PFX$live "
assert_eq "stale: only the live run's volume is left" "$(ls -A "$CASE/state/volumes" | tr '\n' ' ')" "anon-$PFX$live "
assert_eq "stale: only the live run's scratch dir is left" "$(ls -A "$CASE/tmp" | tr '\n' ' ')" "$PFX$live.Ab12Cd "
kill "$live" 2>/dev/null; wait "$live" 2>/dev/null

# ---- 8. the volume rm fails: the next run finds it by its label -------------
run_case volrm_fails STUB_VOLRM_FAIL=1 -- "$DUMP"
assert_eq "volume rm fails: the drill still exits 0" "$RC" 0
leaked=$(ls -A "$CASE/state/volumes" | tr '\n' ' ')
assert_contains "volume rm fails: the labelled volume is what is left" "$leaked" "$PFX"
# Same box, a later week: the run that leaked it is long gone.
case_env bash "$SCRIPT" "$DUMP" > "$OUT" 2>&1; RC=$?
assert_eq "volume rm fails: next run exits 0" "$RC" 0
assert_contains "volume rm fails: next run removes it" "$(cat "$OUT")" "removed a killed run's data volume $PFX"
assert_clean "volume rm fails, next run"

# ---- 9-10. --cleanup-leaked -------------------------------------------------
# A box as the old drill left it, plus everything the sweep must never take.
seed_leaky_box() {
  local s="$CASE/state"
  mkdir -p "$s/containers" "$s/volumes"
  sh -c 'exit 0' & dead=$!; wait "$dead"
  sleep 30 & live=$!
  hex() { printf "%064d" "$1" | tr 0 "$2"; }
  # Taken: a dead run's scratch dir, a pre-label throwaway with its anonymous
  # volume, a labelled volume from a dead run, two unlabelled dangling
  # databases of this product.
  mkdir -p "$CASE/tmp/$PFX$dead.Zz99Yy"
  : > "$s/containers/$PFX$dead"
  printf 'kib=204800\nkind=mine\n' > "$s/volumes/anon-$PFX$dead"
  printf 'label=1\npid=%s\nkib=102400\nkind=mine\n' "$dead" > "$s/volumes/${PFX}9$dead"
  LEAK1=$(hex 1 a); LEAK2=$(hex 2 b)
  printf 'kib=614400\nkind=mine\n' > "$s/volumes/$LEAK1"
  printf 'kib=409600\nkind=mine\n' > "$s/volumes/$LEAK2"
  # Left alone: a live run's volume, another product's dangling Postgres, one
  # of ours still mounted, a compose-owned one, and the live database volume
  # while its stack is down (dangling, ours, but not anonymous).
  printf 'label=1\npid=%s\nkind=mine\n' "$live" > "$s/volumes/$PFX$live"
  OTHER=$(hex 3 c); INUSE=$(hex 4 d); COMPOSED=$(hex 5 e)
  printf 'kib=307200\nkind=other\n' > "$s/volumes/$OTHER"
  printf 'kib=614400\nkind=mine\nattached=1\n' > "$s/volumes/$INUSE"
  printf 'kib=614400\nkind=mine\ncompose=%s\n' "$PROJECT" > "$s/volumes/$COMPOSED"
  printf 'kib=2048000\nkind=mine\n' > "$s/volumes/$LIVE_VOLUME"
}
KEEPERS_ONLY() { echo "$INUSE $COMPOSED $OTHER $PFX$live $LIVE_VOLUME" | tr ' ' '\n' | sort | tr '\n' ' '; }

start_case cleanup
seed_leaky_box
before=$(cd "$CASE" && find state/volumes state/containers tmp | sort)
case_env bash "$SCRIPT" --cleanup-leaked > "$OUT" 2>&1; RC=$?
assert_eq "dry run: exit 0" "$RC" 0
assert_eq "dry run: nothing removed" "$(cd "$CASE" && find state/volumes state/containers tmp | sort)" "$before"
assert_eq "dry run: no removal command issued" "$(grep -cE 'docker (rm|volume rm)' "$CASE/state/log")" "0"
out=$(cat "$OUT")
assert_contains "dry run: says it is a dry run" "$out" "dry run, nothing is removed"
assert_contains "dry run: the scratch dir" "$out" "would remove a killed run's scratch dir"
assert_contains "dry run: the pre-label throwaway, sized" "$out" "would remove a killed run's throwaway $PFX$dead and its anonymous volume (200 MB)"
assert_contains "dry run: the labelled volume" "$out" "would remove a killed run's data volume ${PFX}9$dead (100 MB)"
assert_contains "dry run: an unlabelled leak" "$out" "would remove an unlabelled drill volume $LEAK1 (dangling, holds a restored $NAME database) (600 MB)"
assert_contains "dry run: names another product's volume, untouched" "$out" "left alone: dangling anonymous volume $OTHER (300 MB)"
assert_contains "dry run: the total" "$out" "5 leftover(s), 1300 MB would be freed"
for keep in "$INUSE" "$COMPOSED" "$LIVE_VOLUME" "$PFX$live"; do
  case "$out" in *"would remove"*"$keep"*) bad "dry run: offers to remove $keep" ;; *) ok "dry run: never offers $keep" ;; esac
done

case_env bash "$SCRIPT" --cleanup-leaked --apply > "$OUT" 2>&1; RC=$?
assert_eq "apply: exit 0" "$RC" 0
assert_contains "apply: the total" "$(cat "$OUT")" "5 leftover(s) handled, 1300 MB freed"
assert_eq "apply: only what it must never take is left" "$(ls -A "$CASE/state/volumes" | sort | tr '\n' ' ')" "$(KEEPERS_ONLY)"
assert_eq "apply: no container left" "$(ls -A "$CASE/state/containers" | tr '\n' ' ')" ""
assert_eq "apply: no scratch dir left" "$(ls -A "$CASE/tmp" | tr '\n' ' ')" ""

case_env bash "$SCRIPT" --cleanup-leaked --apply > "$OUT" 2>&1; RC=$?
assert_eq "apply again: exit 0" "$RC" 0
assert_contains "apply again: nothing left to do" "$(cat "$OUT")" "0 leftover(s) handled, 0 MB freed"
assert_eq "apply again: the keepers are still there" "$(ls -A "$CASE/state/volumes" | sort | tr '\n' ' ')" "$(KEEPERS_ONLY)"
kill "$live" 2>/dev/null; wait "$live" 2>/dev/null

run_case cleanup_bad_arg -- --cleanup-leaked --yes
assert_eq "cleanup, unknown flag: exit 1" "$RC" 1
assert_eq "cleanup, unknown flag: docker never called" "$([ -s "$CASE/state/log" ] && echo called || echo none)" "none"

echo
echo "== $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
