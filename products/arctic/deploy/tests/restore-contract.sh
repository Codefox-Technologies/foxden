#!/usr/bin/env bash
# Contract test for deploy/restore.sh — the script `foxden restore` runs.
# Self-contained, like backup-retention.sh beside it: no docker daemon. A
# stub `docker` on PATH records every argv and answers the way the real
# containers would, so the test can assert the ORDER of the destructive
# sequence (verify -> stop -> copy aside -> swap -> start), for both kinds of
# snapshot (a Postgres dump, and a SQLite file from before the move, which is refused), and the
# two failure shapes:
#   - a failure BEFORE the swap leaves the data alone and restarts app;
#   - a failure AFTER the swap leaves app stopped and names the copy.
# gpg is real (it is on every box and in CI), so the decrypt/encrypt round
# trip is exercised for real too.
#
# Usage: deploy/tests/restore-contract.sh
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$HERE/../restore.sh"
pass=0 fail=0
ok()   { echo "PASS: $1"; pass=$((pass + 1)); }
bad()  { echo "FAIL: $1"; fail=$((fail + 1)); }
assert_eq()       { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got [$2], want [$3])"; fi; }
assert_contains() { case "$2" in *"$3"*) ok "$1" ;; *) bad "$1 (missing: $3)" ;; esac; }
assert_absent()   { case "$2" in *"$3"*) bad "$1 (unexpectedly present: $3)" ;; *) ok "$1" ;; esac; }
# Line number of the first call containing $2 in the stub log $1 (empty = never).
call_line() { grep -n -F -- "$2" "$1" | head -1 | cut -d: -f1; }
assert_before() { # <label> <log> <earlier> <later>
  local a b; a=$(call_line "$2" "$3"); b=$(call_line "$2" "$4")
  if [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; then ok "$1"; else bad "$1 (lines: [$3]=$a [$4]=$b)"; fi
}

WORK=$(mktemp -d)
trap '[ -n "${KEEP:-}" ] && echo "kept $WORK" || rm -rf "$WORK"' EXIT

# --- the stub docker --------------------------------------------------------
# Answers for restore.sh AND for the restore-verify.sh it runs on the
# decrypted snapshot. `docker run`s are told apart by what their sh -c script
# does (integrity_check / .backup / cp "/in/$SNAP"); `docker exec`s by the
# container (the verifier's throwaway, or the live `pgcid`) and the command.
# Host paths are lifted back out of the calls' own -v arguments.
#   STUB_PG_RUNNING=1  the live db container runs (0: not until `up -d --wait`)
#   STUB_PG_TABLES=t|f whether the live database holds Arctic's tables
STUB="$WORK/bin"; mkdir -p "$STUB"
cat > "$STUB/docker" <<'STUBEOF'
#!/usr/bin/env bash
echo "docker $*" >> "$STUB_LOG"
mount_of() { # <container path> — the host side of the -v that mounts it
  local prev="" a
  for a in "${ARGS[@]}"; do
    if [ "$prev" = "-v" ]; then case "$a" in *":$1"|*":$1:ro") printf '%s' "${a%%:*}"; return;; esac; fi
    prev=$a
  done
}
env_of() { # <NAME> — the value of a `-e NAME=value` argument
  local prev="" a
  for a in "${ARGS[@]}"; do [ "$prev" = "-e" ] && case "$a" in "$1="*) printf '%s' "${a#*=}"; return;; esac; prev=$a; done
}
report() { # restore-verify.sh's numbers, or a failure when the fixture is "corrupt"
  [ "${STUB_VERIFY_FAIL:-0}" = 1 ] && { echo "Error: file is not a database" >&2; exit 1; }
}
ARGS=("$@")
script=${*: -1}
case "$*" in
  "compose stop app"*)  exit 0 ;;
  "compose start app"*) exit 0 ;;
  "compose up -d --wait db"*) exit 0 ;;
  "ps -q "*)
    if [ "${STUB_PG_RUNNING:-1}" = 1 ] || grep -q "compose up -d --wait db" "$STUB_LOG"; then echo pgcid; fi
    exit 0 ;;
  # ---- restore-verify.sh's throwaway Postgres
  "volume create "*"arctic-restore-verify-"*) exit 0 ;;
  "run -d --name arctic-restore-verify-"*) exit 0 ;;
  "rm -f -v arctic-restore-verify-"*) exit 0 ;;
  "volume rm arctic-restore-verify-"*) exit 0 ;;
  "exec -i arctic-restore-verify-"*" pg_restore "*) cat >/dev/null; report; exit 0 ;;
  "exec arctic-restore-verify-"*" psql "*)
    case "$script" in
      *"select 1"*)          echo 1 ;;
      *information_schema*)  echo "${STUB_TABLES:-28}" ;;
      *schema_migrations*)   echo "${STUB_MIGRATIONS:-2}" ;;
      *"FROM users"*)        echo "${STUB_USERS:-2}" ;;
      *"FROM meetings"*)     echo "${STUB_MEETINGS:-215}" ;;
      *transcript_segments*) echo "${STUB_SEGMENTS:-12010}" ;;
    esac
    exit 0 ;;
  # ---- the live database
  "exec -i pgcid psql "*"to_regclass"*) echo "${STUB_PG_TABLES:-t}"; exit 0 ;;
  "exec -i pgcid psql "*"DROP DATABASE"*) exit 0 ;;
  # ---- the box server's variants (BOX_POSTGRES): superuser and owner steps run through `sh -c` in the container
  "exec -i pgcid sh -c "*"DROP DATABASE"*) exit 0 ;;
  "exec -i pgcid sh -c "*"CREATE EXTENSION"*) exit 0 ;;
  "exec -i pgcid sh -c "*"FROM pg_extension"*) echo "${STUB_BOX_EXTS-}"; exit 0 ;;
  "exec -i pgcid sh -c "*"pg_restore"*)
    [ "${STUB_SWAP_FAIL:-0}" = 1 ] && { cat >/dev/null; exit 1; }
    cat > "$STUB_SWAPPED_IN"; exit 0 ;;
  "exec pgcid pg_dump "*)
    [ "${STUB_PRECOPY_FAIL:-0}" = 1 ] && exit 1
    printf 'PGDMP\001live-database-before-restore'; exit 0 ;;
  "exec -i pgcid pg_restore "*)
    [ "${STUB_SWAP_FAIL:-0}" = 1 ] && { cat >/dev/null; exit 1; }
    cat > "$STUB_SWAPPED_IN"; exit 0 ;;
esac
echo "stub docker: unexpected call: $*" >&2
exit 99
STUBEOF
chmod +x "$STUB/docker"
# The script shreds with `shred -u ... || rm -f`; macOS has no shred.
command -v shred >/dev/null || { printf '#!/bin/sh\nfor a; do rm -f "$a"; done\n' > "$STUB/shred"; chmod +x "$STUB/shred"; }

# --- fixtures: backup.sh-shaped snapshots of both kinds, encrypted with a
# known passphrase
PASS="stub-pass-$$"
STAMP=20260906-013500
fixtures() { # <dir> — writes recall-$STAMP.pgdump.gpg and recall-$STAMP.db.gpg
  local d=$1 p
  mkdir -p "$d"
  p="$d/recall-$STAMP.pgdump"; printf 'PGDMP\001dump-from-the-old-box' > "$p"
  printf '%s' "$PASS" | gpg --batch --quiet --yes --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$p.gpg" "$p"
  rm -f "$p"
  p="$d/recall-$STAMP.db"; printf 'SQLite format 3\000snapshot-from-the-old-box' > "$p"
  printf '%s' "$PASS" | gpg --batch --quiet --yes --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$p.gpg" "$p"
  rm -f "$p"
}

# One scenario = one fresh install dir, one stub log, one run.
run_case() { # <name> [ENV=val ...] -- <restore.sh args...>
  local name=$1; shift
  CASE="$WORK/$name"; mkdir -p "$CASE/stack/deploy" "$CASE/stack/backups" "$CASE/archives"
  : > "$CASE/stack/docker-compose.yml"
  printf 'STACK_NAME=codefox-recall\nCOMPOSE_PROFILES=tls\n' > "$CASE/stack/.env"
  fixtures "$CASE/archives"
  LOG="$CASE/docker.log"; : > "$LOG"
  local envs=()
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done
  [ "${1:-}" = "--" ] && shift
  OUT="$CASE/out.log"
  # ${envs[@]+…}: bash < 4.4 calls an empty array unbound under set -u.
  env PATH="$STUB:$PATH" STUB_LOG="$LOG" STUB_SWAPPED_IN="$CASE/swapped-in" \
      COMPOSE_DIR="$CASE/stack" PG_IMAGE=postgres:19-alpine BACKUP_PASSPHRASE="$PASS" RESTORE_VERIFY="$HERE/../restore-verify.sh" \
      ${envs[@]+"${envs[@]}"} bash "$SCRIPT" "$@" > "$OUT" 2>&1
  RC=$?
}
decrypt() { printf '%s' "$PASS" | gpg --batch --quiet --passphrase-fd 0 --decrypt "$1" 2>/dev/null | tr -d '\000\001'; }

DUMP="recall-$STAMP.pgdump.gpg"
FILE="recall-$STAMP.db.gpg"

# ---- 1. refusals: nothing may reach docker ---------------------------------
run_case no_args --
assert_eq "no snapshot: exit 2" "$RC" 2
run_case missing -- "$WORK/nope/$DUMP"
assert_eq "missing snapshot: exit 2" "$RC" 2
assert_contains "missing snapshot: says so" "$(cat "$OUT")" "snapshot not found"
run_case wrong_product -- "$CASE/archives/$DUMP"
cp "$CASE/archives/$DUMP" "$CASE/archives/codefox_crm-$STAMP.dump.gpg"
run_case wrong_product2 -- "$WORK/wrong_product/archives/codefox_crm-$STAMP.dump.gpg"
assert_eq "foreign archive: exit 2" "$RC" 2
assert_contains "foreign archive: names the expected prefix" "$(cat "$OUT")" "not an Arctic snapshot"
run_case no_pass BACKUP_PASSPHRASE= -- "$CASE/archives/$DUMP"
assert_eq "encrypted snapshot, no passphrase: exit 2" "$RC" 2
assert_contains "encrypted snapshot, no passphrase: says so" "$(cat "$OUT")" "no BACKUP_PASSPHRASE"
run_case bad_flag -- "$CASE/archives/$DUMP" --frobnicate
assert_eq "unknown flag: exit 2" "$RC" 2
for c in no_args missing wrong_product2 no_pass bad_flag; do
  [ -s "$WORK/$c/docker.log" ] && bad "$c: docker was called" || ok "$c: docker never called"
done

# ---- 2. --dry-run: the plan, and still no docker ---------------------------
run_case dry -- "$CASE/archives/$DUMP" --dry-run
assert_eq "dry-run: exit 0" "$RC" 0
assert_contains "dry-run: names the snapshot" "$(cat "$OUT")" "$DUMP"
assert_contains "dry-run: names the database and project" "$(cat "$OUT")" "database arctic in the db service of project codefox-recall"
assert_contains "dry-run: names the service it would stop" "$(cat "$OUT")" "stop: app"
assert_contains "dry-run: names the pre-restore copy" "$(cat "$OUT")" "recall.pre-restore-"
assert_contains "dry-run: says nothing changed" "$(cat "$OUT")" "nothing was changed"
[ -s "$LOG" ] && bad "dry-run: docker was called" || ok "dry-run: docker never called"
[ -z "$(ls -A "$CASE/stack/backups")" ] && ok "dry-run: wrote nothing to backups/" || bad "dry-run: wrote into backups/"
# ---- 3. a Postgres dump, the happy path, in order ------------------------
run_case happy -- "$CASE/archives/$DUMP"
assert_eq "happy: exit 0" "$RC" 0
assert_contains "happy: logs OK with the counts" "$(cat "$OUT")" "OK: restored $DUMP — 28 tables, 2 migrations applied, 2 users, 215 meetings, 12010 transcript segments"
assert_contains "happy: verified in a throwaway Postgres with no network" "$(cat "$LOG")" "--network none"
assert_contains "happy: the throwaway uses the live locale" "$(cat "$LOG")" "--locale-provider=builtin --builtin-locale=C.UTF-8"
assert_before "happy: verify before stop"        "$LOG" "pg_restore -U arctic -d arctic --no-owner --no-privileges --exit-on-error" "compose stop app"
assert_before "happy: stop before the copy-aside" "$LOG" "compose stop app" "exec pgcid pg_dump"
assert_before "happy: copy-aside before the drop" "$LOG" "exec pgcid pg_dump" "DROP DATABASE"
assert_before "happy: drop before the restore"   "$LOG" "DROP DATABASE" "exec -i pgcid pg_restore"
assert_before "happy: restore before start"      "$LOG" "exec -i pgcid pg_restore" "compose start app"
assert_contains "happy: the db container is the STACK_NAME project's" "$(cat "$LOG")" "label=com.docker.compose.project=codefox-recall"
assert_absent "happy: db was running, so it is not started" "$(cat "$LOG")" "up -d --wait"
assert_absent "happy: no SQLite volume is touched" "$(cat "$LOG")" "recall-data"
assert_absent "happy: never up -d of the app (start resumes the container as created)" "$(cat "$LOG")" "up -d app"
assert_eq "happy: pg_restore was fed the DECRYPTED dump" "$(tr -d '\001' < "$CASE/swapped-in")" "PGDMPdump-from-the-old-box"
pre_db=$(ls "$CASE/stack/backups"/recall.pre-restore-*.pgdump.gpg 2>/dev/null | head -1)
[ -n "$pre_db" ] && ok "happy: pre-restore copy exists, encrypted" || bad "happy: no encrypted pre-restore copy"
[ -z "$(ls "$CASE/stack/backups"/*.pgdump 2>/dev/null)" ] && ok "happy: no plaintext left in backups/" || bad "happy: plaintext left in backups/"
[ -n "$pre_db" ] && assert_eq "happy: the pre-restore copy is the LIVE data as it was" "$(decrypt "$pre_db")" "PGDMPlive-database-before-restore"
# The pre-restore copy is itself a valid argument: the rollback is one command.
run_case undo -- "$pre_db"
assert_eq "undo: the pre-restore copy restores with exit 0" "$RC" 0

# ---- 3b. a fresh box: an empty database, nothing to keep --------------------
run_case fresh STUB_PG_TABLES=f -- "$CASE/archives/$DUMP"
assert_eq "fresh box: exit 0" "$RC" 0
assert_contains "fresh box: says there was nothing to copy" "$(cat "$OUT")" "no Postgres data to copy aside"
[ -z "$(ls -A "$CASE/stack/backups")" ] && ok "fresh box: no pre-restore copy written" || bad "fresh box: wrote a pre-restore copy of nothing"

# ---- 3c. db not running: started first ------------------------------------
run_case db_down STUB_PG_RUNNING=0 -- "$CASE/archives/$DUMP"
assert_eq "db down: exit 0" "$RC" 0
assert_before "db down: db started before the restore" "$LOG" "compose up -d --wait db" "exec -i pgcid pg_restore"

# ---- 3d. on the box's one Postgres (BOX_POSTGRES) ---------------------------
run_case box_dry BOX_POSTGRES=foxden-postgres -- "$CASE/archives/$DUMP" --dry-run
assert_eq "box, dry-run: exit 0" "$RC" 0
assert_contains "box, dry-run: names the box server" "$(cat "$OUT")" "on the box server foxden-postgres"
assert_contains "box, dry-run: says it is never started" "$(cat "$OUT")" "never started here"
[ -s "$LOG" ] && bad "box, dry-run: docker was called" || ok "box, dry-run: docker never called"
run_case box BOX_POSTGRES=foxden-postgres STUB_BOX_EXTS=vector -- "$CASE/archives/$DUMP"
assert_eq "box: exit 0" "$RC" 0
assert_contains "box: the server is found by its name" "$(cat "$LOG")" 'name=^/foxden-postgres$'
assert_absent "box: the own db service is not asked about" "$(cat "$LOG")" "com.docker.compose.service=db"
assert_absent "box: nothing is started" "$(cat "$LOG")" "up -d"
assert_contains "box: the superuser drops and recreates over the socket" "$(cat "$LOG")" 'POSTGRES_USER'
assert_contains "box: the new database is shut to PUBLIC" "$(cat "$LOG")" "REVOKE CONNECT, TEMPORARY ON DATABASE"
assert_contains "box: the saved extension is recreated" "$(cat "$LOG")" "CREATE EXTENSION IF NOT EXISTS"
assert_contains "box: the owner restores without the extension entries" "$(cat "$LOG")" "EXTENSION|COMMENT - EXTENSION"
assert_absent "box: no plain owner pg_restore of the whole dump" "$(cat "$LOG")" "exec -i pgcid pg_restore"
assert_before "box: copy-aside before the drop" "$LOG" "exec pgcid pg_dump" "DROP DATABASE"
assert_before "box: drop before the restore" "$LOG" "DROP DATABASE" "-L"
assert_before "box: restore before start" "$LOG" "-L" "compose start app"
assert_eq "box: pg_restore was fed the DECRYPTED dump" "$(tr -d '\001' < "$CASE/swapped-in")" "PGDMPdump-from-the-old-box"
run_case box_down BOX_POSTGRES=foxden-postgres STUB_PG_RUNNING=0 -- "$CASE/archives/$DUMP"
assert_eq "box down: exit 1" "$RC" 1
assert_contains "box down: names the server" "$(cat "$OUT")" "BOX_POSTGRES=foxden-postgres is not running"
assert_absent "box down: nothing dropped" "$(cat "$LOG")" "DROP DATABASE"
assert_absent "box down: the server is not started" "$(cat "$LOG")" "up -d"
assert_contains "box down: app started again" "$(cat "$LOG")" "compose start app"

# ---- 4. a SQLite snapshot is refused before docker is touched ---------------
run_case sqlite_refused -- "$CASE/archives/$FILE"
assert_eq "SQLite: exit 2 (refused)" "$RC" 2
assert_contains "SQLite: says nothing imports it any more" "$(cat "$OUT")" "nothing imports one any more"
[ -s "$LOG" ] && bad "SQLite: docker was called" || ok "SQLite: docker never called"
[ -z "$(ls -A "$CASE/stack/backups")" ] && ok "SQLite: wrote nothing to backups/" || bad "SQLite: wrote into backups/"

# ---- 5. a bad snapshot is refused before app is touched -------------------
run_case corrupt STUB_VERIFY_FAIL=1 -- "$CASE/archives/$DUMP"
assert_eq "corrupt snapshot: exit 1" "$RC" 1
assert_absent "corrupt snapshot: app never stopped" "$(cat "$LOG")" "compose stop"
assert_contains "corrupt snapshot: the throwaway was removed, with its volume" "$(cat "$LOG")" "rm -f -v arctic-restore-verify-"
run_case floor STUB_MEETINGS=0 -- "$CASE/archives/$DUMP"
assert_eq "below MIN_MEETINGS: exit 1" "$RC" 1
assert_contains "below MIN_MEETINGS: says which floor" "$(cat "$OUT")" "meetings has 0 rows"
assert_absent "below MIN_MEETINGS: app never stopped" "$(cat "$LOG")" "compose stop"

# ---- 6. a failure BEFORE the swap: data untouched, app back up -------------
run_case precopy_fails STUB_PRECOPY_FAIL=1 -- "$CASE/archives/$DUMP"
assert_eq "copy-aside fails: exit 1" "$RC" 1
assert_absent "copy-aside fails: nothing was dropped" "$(cat "$LOG")" "DROP DATABASE"
assert_contains "copy-aside fails: says nothing was replaced" "$(cat "$OUT")" "nothing was replaced"
assert_contains "copy-aside fails: app started again" "$(cat "$LOG")" "compose start app"

# ---- 7. a failure AFTER the swap began: app stays down, the copy is named --
run_case swap_fails STUB_SWAP_FAIL=1 -- "$CASE/archives/$DUMP"
assert_eq "restore fails: exit 1" "$RC" 1
assert_contains "restore fails: names the pre-restore copy" "$(cat "$OUT")" "recall.pre-restore-"
assert_contains "restore fails: says how to go back" "$(cat "$OUT")" "to go back:"
assert_contains "restore fails: says app is stopped" "$(cat "$OUT")" "STOPPED"
assert_absent "restore fails: app not started" "$(cat "$LOG")" "compose start app"

echo
echo "== $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
