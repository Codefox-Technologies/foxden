#!/usr/bin/env bash
# Cleanup test for deploy/restore-verify.sh — the weekly restore drill.
# Self-contained like restore-contract.sh beside it: no docker daemon. The stub
# `docker` keeps a tiny model of what a real daemon would be left holding: a
# `docker run` of the throwaway Postgres creates a container, plus an anonymous
# volume unless something is mounted at /var/lib/postgresql/data (the postgres
# image declares that VOLUME); `rm -f` removes only the container, `rm -f -v`
# its anonymous volume too, and a named volume goes only with `volume rm`.
# Every scenario, passing or failing, must leave no container, no volume and
# no scratch directory.
#
# The regression this guards (ARC-119): the drill removed its throwaway with a
# plain `docker rm -f`, and each weekly run left a dangling volume holding a
# whole restored database on the prod box. Cases 10-13 cover ARC-120, the
# `--cleanup-leaked` mode that clears what those runs already left.
#
# Usage: deploy/tests/restore-verify-cleanup.sh
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$HERE/../restore-verify.sh"
pass=0 fail=0
ok()   { echo "PASS: $1"; pass=$((pass + 1)); }
bad()  { echo "FAIL: $1"; fail=$((fail + 1)); }
assert_eq()       { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got [$2], want [$3])"; fi; }
assert_contains() { case "$2" in *"$3"*) ok "$1" ;; *) bad "$1 (missing: $3)" ;; esac; }

WORK=$(mktemp -d)
trap '[ -n "${KEEP:-}" ] && echo "kept $WORK" || rm -rf "$WORK"' EXIT

# --- the stub docker --------------------------------------------------------
# State lives under $STUB_STATE: containers/<name> (holding "labelled" when it
# was run with the drill's label) and volumes/<name>, one key=value per line:
#   label=1    carries codefox.restore-verify=arctic
#   pid=N      its codefox.restore-verify.pid label
#   kib=N      what `du -sk` would say (default 512000)
#   kind=K     what the fingerprint would find: arctic | other | none
#   compose=P  a com.docker.compose.project label
#   attached=1 some container outside this model mounts it
# A container's anonymous volume is volumes/anon-<name>; a volume is dangling
# unless attached=1, or a container of its name (or anon-<that name>) exists.
#   STUB_RUN_FAIL=1       `run -d` creates the container, then fails to start it
#   STUB_NOT_READY=1      pg_isready never answers
#   STUB_RESTORE=fail     pg_restore exits 1
#   STUB_RESTORE=hang     pg_restore blocks (writes its pid to $STUB_STATE/hang.pid)
#   STUB_PSQL_FAIL=1      every psql query exits 1
#   STUB_SQLITE_FAIL=1    the SQLite container's script exits 1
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
    printf 'label=1\npid=%s\nkind=arctic\n' "$pid" > "$V/$name"; echo "$name"; exit 0 ;;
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
  "run -d --name "*)
    name=$4
    case " $* " in *" --label codefox.restore-verify=arctic "*) echo labelled > "$C/$name" ;; *) : > "$C/$name" ;; esac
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
  "exec "*" pg_isready "*) [ "${STUB_NOT_READY:-0}" = 1 ] && exit 2; exit 0 ;;
  "exec "*" pg_restore "*)
    case "${STUB_RESTORE:-ok}" in
      fail) echo "pg_restore: error: could not execute query" >&2; exit 1 ;;
      hang) echo $$ > "$STUB_STATE/hang.pid"; exec /bin/sleep 30 ;;
    esac
    exit 0 ;;
  "exec "*" psql "*)
    [ "${STUB_PSQL_FAIL:-0}" = 1 ] && { echo "psql: error" >&2; exit 1; }
    case "$script" in
      *information_schema*)  echo 28 ;;
      *schema_migrations*)   echo 2 ;;
      *"from users"*)        echo 2 ;;
      *"from meetings"*)     echo 215 ;;
      *transcript_segments*) echo 12010 ;;
    esac
    exit 0 ;;
  "run --rm "*)
    [ "${STUB_SQLITE_FAIL:-0}" = 1 ] && { echo "Error: file is not a database" >&2; exit 1; }
    printf 'integrity=ok\ntables=28\nmigrations=18\nusers=2\nmeetings=215\nsegments=12010\n'
    exit 0 ;;
esac
echo "stub docker: unexpected call: $*" >&2
exit 99
STUBEOF
chmod +x "$STUB/docker"
# Only for the never-ready case: its 90 one-second polls, made instant.
NOSLEEP="$WORK/nosleep"; mkdir -p "$NOSLEEP"
printf '#!/bin/sh\nexit 0\n' > "$NOSLEEP/sleep"; chmod +x "$NOSLEEP/sleep"

# --- fixtures ---------------------------------------------------------------
FIX="$WORK/fixtures"; mkdir -p "$FIX"
printf 'PGDMP\001dump' > "$FIX/recall-20261011-013501.pgdump"
printf 'SQLite format 3\000file' > "$FIX/recall-20260801-013501.db"
DUMP="$FIX/recall-20261011-013501.pgdump"
FILE="$FIX/recall-20260801-013501.db"

start_case() { # <name> — a fresh install dir, stub state and TMPDIR
  CASE="$WORK/$1"; mkdir -p "$CASE/stack/deploy" "$CASE/state" "$CASE/tmp"
  OUT="$CASE/out.log"
}
case_env() { # the environment every run gets, then its own extras
  env PATH="$STUB:$PATH" STUB_STATE="$CASE/state" TMPDIR="$CASE/tmp" \
      COMPOSE_DIR="$CASE/stack" BACKUP_ALERT_CMD= PG_IMAGE=postgres:17-alpine "$@"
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

# ---- 1. Postgres dump, passes ----------------------------------------------
run_case pg_ok -- "$DUMP"
assert_eq "pg ok: exit 0" "$RC" 0
assert_contains "pg ok: says it is restorable" "$(cat "$OUT")" "Backup is restorable"
assert_contains "pg ok: the throwaway is removed with its volume" "$(cat "$CASE/state/log")" "rm -f -v arctic-restore-verify-"
assert_contains "pg ok: the data volume is the drill's own, labelled" "$(cat "$CASE/state/log")" "volume create --label codefox.restore-verify=arctic --label codefox.restore-verify.pid="
assert_contains "pg ok: the throwaway is labelled" "$(cat "$CASE/state/log")" "--label codefox.restore-verify=arctic --label codefox.restore-verify.pid="
assert_contains "pg ok: the data volume is removed by name" "$(cat "$CASE/state/log")" "volume rm arctic-restore-verify-"
assert_clean "pg ok"

# ---- 2. Postgres dump, pg_restore fails (what prod logged on 4 and 11 Oct) --
run_case pg_restore_fails STUB_RESTORE=fail -- "$DUMP"
assert_eq "pg_restore fails: exit 1" "$RC" 1
assert_contains "pg_restore fails: says why" "$(cat "$OUT")" "pg_restore failed"
assert_clean "pg_restore fails"

# ---- 3. Postgres dump, the queries fail ------------------------------------
run_case psql_fails STUB_PSQL_FAIL=1 -- "$DUMP"
assert_eq "psql fails: exit 1" "$RC" 1
assert_clean "psql fails"

# ---- 4. the throwaway is created but never starts --------------------------
run_case run_fails STUB_RUN_FAIL=1 -- "$DUMP"
assert_eq "run fails: exit 1" "$RC" 1
assert_contains "run fails: says why" "$(cat "$OUT")" "could not start a throwaway Postgres"
assert_clean "run fails"

# ---- 5. the throwaway never becomes ready ----------------------------------
start_case not_ready
PATH="$NOSLEEP:$PATH" case_env STUB_NOT_READY=1 bash "$SCRIPT" "$DUMP" > "$OUT" 2>&1; RC=$?
assert_eq "never ready: exit 1" "$RC" 1
assert_contains "never ready: says why" "$(cat "$OUT")" "did not become ready"
assert_clean "never ready"

# ---- 6. killed mid-restore (TERM): still cleans up -------------------------
start_case killed
# `env` directly, not case_env: `$!` of a backgrounded function is the
# subshell running it, and the signal has to reach the script itself.
env PATH="$STUB:$PATH" STUB_STATE="$CASE/state" TMPDIR="$CASE/tmp" \
    COMPOSE_DIR="$CASE/stack" BACKUP_ALERT_CMD= PG_IMAGE=postgres:17-alpine STUB_RESTORE=hang \
    bash "$SCRIPT" "$DUMP" > "$OUT" 2>&1 &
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

# ---- 7. SQLite snapshot, passes and fails ----------------------------------
run_case sqlite_ok -- "$FILE"
assert_eq "sqlite ok: exit 0" "$RC" 0
assert_contains "sqlite ok: the one-shot container is --rm" "$(cat "$CASE/state/log")" "run --rm "
assert_clean "sqlite ok"
run_case sqlite_fails STUB_SQLITE_FAIL=1 -- "$FILE"
assert_eq "sqlite fails: exit 1" "$RC" 1
assert_clean "sqlite fails"

# ---- 8. a refusal before any container: scratch dir still goes -------------
start_case not_a_dump
printf 'not a dump' > "$CASE/recall-20261011-013501.pgdump"
case_env bash "$SCRIPT" "$CASE/recall-20261011-013501.pgdump" > "$OUT" 2>&1; RC=$?
assert_eq "not a dump: exit 1" "$RC" 1
assert_eq "not a dump: docker never called" "$([ -s "$CASE/state/log" ] && echo called || echo none)" "none"
assert_clean "not a dump"

# ---- 9. a run killed outright (SIGKILL, OOM, reboot) is cleared next time --
# No trap runs for those, so what the dead run held is still there: its
# throwaway, that throwaway's volume and its scratch dir with the decrypted
# dump in it. The next run removes all three, and leaves a live run's alone.
start_case stale
sh -c 'exit 0' & dead=$!; wait "$dead"
sleep 30 & live=$!
mkdir -p "$CASE/state/containers" "$CASE/state/volumes"
for p in "$dead" "$live"; do
  : > "$CASE/state/containers/arctic-restore-verify-$p"
  : > "$CASE/state/volumes/anon-arctic-restore-verify-$p"
  mkdir -p "$CASE/tmp/arctic-restore-verify-$p.Ab12Cd"
  printf 'PGDMP' > "$CASE/tmp/arctic-restore-verify-$p.Ab12Cd/verify.pgdump"
done
case_env bash "$SCRIPT" "$DUMP" > "$OUT" 2>&1; RC=$?
assert_eq "stale: exit 0" "$RC" 0
assert_contains "stale: says what it removed" "$(cat "$OUT")" "removed a killed run's throwaway arctic-restore-verify-$dead"
assert_eq "stale: only the live run's container is left" "$(ls -A "$CASE/state/containers" | tr '\n' ' ')" "arctic-restore-verify-$live "
assert_eq "stale: only the live run's volume is left" "$(ls -A "$CASE/state/volumes" | tr '\n' ' ')" "anon-arctic-restore-verify-$live "
assert_eq "stale: only the live run's scratch dir is left" "$(ls -A "$CASE/tmp" | tr '\n' ' ')" "arctic-restore-verify-$live.Ab12Cd "
kill "$live" 2>/dev/null; wait "$live" 2>/dev/null

# ---- 10. the volume rm fails: the next run finds it by its label -----------
run_case volrm_fails STUB_VOLRM_FAIL=1 -- "$DUMP"
assert_eq "volume rm fails: the drill still exits 0" "$RC" 0
leaked=$(ls -A "$CASE/state/volumes" | tr '\n' ' ')
assert_contains "volume rm fails: the labelled volume is what is left" "$leaked" "arctic-restore-verify-"
# Same box, a later week: the run that leaked it is long gone.
case_env bash "$SCRIPT" "$DUMP" > "$OUT" 2>&1; RC=$?
assert_eq "volume rm fails: next run exits 0" "$RC" 0
assert_contains "volume rm fails: next run removes it" "$(cat "$OUT")" "removed a killed run's data volume arctic-restore-verify-"
assert_clean "volume rm fails, next run"

# ---- 11-13. --cleanup-leaked (ARC-120) -------------------------------------
# A box as ARC-119 left it, plus everything the sweep must never take.
seed_leaky_box() {
  local s="$CASE/state"
  mkdir -p "$s/containers" "$s/volumes"
  sh -c 'exit 0' & dead=$!; wait "$dead"
  sleep 30 & live=$!
  hex() { printf "%064d" "$1" | tr 0 "$2"; }
  # Taken: a dead run's scratch dir, a pre-label throwaway with its anonymous
  # volume, a labelled volume from a dead run, two unlabelled dangling Arctic
  # databases.
  mkdir -p "$CASE/tmp/arctic-restore-verify-$dead.Zz99Yy"
  : > "$s/containers/arctic-restore-verify-$dead"
  printf 'kib=204800\nkind=arctic\n' > "$s/volumes/anon-arctic-restore-verify-$dead"
  printf 'label=1\npid=%s\nkib=102400\nkind=arctic\n' "$dead" > "$s/volumes/arctic-restore-verify-9$dead"
  LEAK1=$(hex 1 a); LEAK2=$(hex 2 b)
  printf 'kib=614400\nkind=arctic\n' > "$s/volumes/$LEAK1"
  printf 'kib=409600\nkind=arctic\n' > "$s/volumes/$LEAK2"
  # Left alone: a live run's volume, another product's dangling Postgres, an
  # Arctic database still mounted, a compose-owned one, and the live database
  # volume while its stack is down (dangling, Arctic, but not anonymous).
  printf 'label=1\npid=%s\nkind=arctic\n' "$live" > "$s/volumes/arctic-restore-verify-$live"
  OTHER=$(hex 3 c); INUSE=$(hex 4 d); COMPOSED=$(hex 5 e)
  printf 'kib=307200\nkind=other\n' > "$s/volumes/$OTHER"
  printf 'kib=614400\nkind=arctic\nattached=1\n' > "$s/volumes/$INUSE"
  printf 'kib=614400\nkind=arctic\ncompose=codefox-recall\n' > "$s/volumes/$COMPOSED"
  printf 'kib=2048000\nkind=arctic\n' > "$s/volumes/codefox-recall_arctic-pg"
}
KEEPERS_ONLY() { echo "$INUSE $COMPOSED $OTHER arctic-restore-verify-$live codefox-recall_arctic-pg" | tr ' ' '\n' | sort | tr '\n' ' '; }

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
assert_contains "dry run: the pre-label throwaway, sized" "$out" "would remove a killed run's throwaway arctic-restore-verify-$dead and its anonymous volume (200 MB)"
assert_contains "dry run: the labelled volume" "$out" "would remove a killed run's data volume arctic-restore-verify-9$dead (100 MB)"
assert_contains "dry run: an unlabelled leak" "$out" "would remove an unlabelled drill volume $LEAK1 (dangling, holds a restored Arctic database) (600 MB)"
assert_contains "dry run: names another product's volume, untouched" "$out" "left alone: dangling anonymous volume $OTHER (300 MB)"
assert_contains "dry run: the total" "$out" "5 leftover(s), 1300 MB would be freed"
for keep in "$INUSE" "$COMPOSED" codefox-recall_arctic-pg "arctic-restore-verify-$live"; do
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
