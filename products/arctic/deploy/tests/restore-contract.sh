#!/usr/bin/env bash
# Contract test for deploy/restore.sh — the script `foxden restore` runs.
# Self-contained, like backup-retention.sh beside it: no docker daemon. A
# stub `docker` on PATH records every argv and answers the way the real
# containers would, so the test can assert the ORDER of the destructive
# sequence (verify -> stop -> copy aside -> swap -> start), for both kinds of
# snapshot (a Postgres dump, and a SQLite file from before the move), and the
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
  "exec arctic-restore-verify-"*" pg_isready "*) exit 0 ;;
  "exec arctic-restore-verify-"*" pg_restore "*) report; exit 0 ;;
  "exec arctic-restore-verify-"*" psql "*)
    case "$script" in
      *information_schema*)  echo "${STUB_TABLES:-28}" ;;
      *schema_migrations*)   echo "${STUB_MIGRATIONS:-2}" ;;
      *"from users"*)        echo "${STUB_USERS:-2}" ;;
      *"from meetings"*)     echo "${STUB_MEETINGS:-215}" ;;
      *transcript_segments*) echo "${STUB_SEGMENTS:-12010}" ;;
    esac
    exit 0 ;;
  # ---- the live database
  "exec -i pgcid psql "*"to_regclass"*) echo "${STUB_PG_TABLES:-t}"; exit 0 ;;
  "exec -i pgcid psql "*"DROP DATABASE"*) exit 0 ;;
  "exec pgcid pg_dump "*)
    [ "${STUB_PRECOPY_FAIL:-0}" = 1 ] && exit 1
    printf 'PGDMP\001live-database-before-restore'; exit 0 ;;
  "exec -i pgcid pg_restore "*)
    [ "${STUB_SWAP_FAIL:-0}" = 1 ] && { cat >/dev/null; exit 1; }
    cat > "$STUB_SWAPPED_IN"; exit 0 ;;
  run*)
    case "$script" in
      *".backup"*)
        [ "${STUB_PRECOPY_FAIL:-0}" = 1 ] && exit 1
        [ "${STUB_NO_LIVE_DB:-0}" = 1 ] && { echo "no /data/recall.db on this box yet — nothing to copy aside"; exit 0; }
        printf 'SQLite format 3\000live-file-before-restore' > "$(mount_of /out)/$(env_of PRE)"
        exit 0 ;;
      *"PRAGMA integrity_check"*)
        report
        printf 'integrity=%s\ntables=%s\nmigrations=%s\nusers=%s\nmeetings=%s\nsegments=%s\n' \
          "${STUB_INTEGRITY:-ok}" "${STUB_TABLES:-28}" "${STUB_MIGRATIONS:-18}" "${STUB_USERS:-2}" "${STUB_MEETINGS:-215}" "${STUB_SEGMENTS:-12010}"
        exit 0 ;;
      *'cp "/in/$SNAP"'*)
        [ "${STUB_SWAP_FAIL:-0}" = 1 ] && exit 1
        cp "$(mount_of /in)/$(env_of SNAP)" "$STUB_SWAPPED_IN"
        exit 0 ;;
    esac ;;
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
  printf 'STACK_NAME=codefox-recall\nCOMPOSE_PROFILES=tls,updater\n' > "$CASE/stack/.env"
  fixtures "$CASE/archives"
  LOG="$CASE/docker.log"; : > "$LOG"
  local envs=()
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done
  [ "${1:-}" = "--" ] && shift
  OUT="$CASE/out.log"
  # ${envs[@]+…}: bash < 4.4 calls an empty array unbound under set -u.
  env PATH="$STUB:$PATH" STUB_LOG="$LOG" STUB_SWAPPED_IN="$CASE/swapped-in" \
      COMPOSE_DIR="$CASE/stack" PG_IMAGE=postgres:17-alpine BACKUP_PASSPHRASE="$PASS" RESTORE_VERIFY="$HERE/../restore-verify.sh" \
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
run_case dry_sqlite -- "$CASE/archives/$FILE" --dry-run
assert_eq "dry-run (SQLite): exit 0" "$RC" 0
assert_contains "dry-run (SQLite): names the volume from STACK_NAME" "$(cat "$OUT")" "volume codefox-recall_recall-data"
assert_contains "dry-run (SQLite): says it is imported on the next boot" "$(cat "$OUT")" "imported into Postgres"

# ---- 3. a Postgres dump, the happy path, in order ------------------------
run_case happy -- "$CASE/archives/$DUMP"
assert_eq "happy: exit 0" "$RC" 0
assert_contains "happy: logs OK with the counts" "$(cat "$OUT")" "OK: restored $DUMP — 28 tables, 2 migrations applied, 2 users, 215 meetings, 12010 transcript segments"
assert_contains "happy: verified in a throwaway Postgres with no network" "$(cat "$LOG")" "--network none"
assert_contains "happy: the throwaway uses the live locale" "$(cat "$LOG")" "--locale-provider=builtin --builtin-locale=C.UTF-8"
assert_before "happy: verify before stop"        "$LOG" "pg_restore -U arctic -d arctic --no-owner --exit-on-error /w/" "compose stop app"
assert_before "happy: stop before the copy-aside" "$LOG" "compose stop app" "exec pgcid pg_dump"
assert_before "happy: copy-aside before the drop" "$LOG" "exec pgcid pg_dump" "DROP DATABASE"
assert_before "happy: drop before the restore"   "$LOG" "DROP DATABASE" "exec -i pgcid pg_restore"
assert_before "happy: restore before start"      "$LOG" "exec -i pgcid pg_restore" "compose start app"
assert_contains "happy: the db container is the STACK_NAME project's" "$(cat "$LOG")" "label=com.docker.compose.project=codefox-recall"
assert_absent "happy: db was running, so it is not started" "$(cat "$LOG")" "up -d --wait"
assert_absent "happy: the SQLite file is not touched" "$(cat "$LOG")" "recall-data"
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

# ---- 4. a SQLite snapshot on a box that has not moved: the file swap -------
run_case sqlite_old STUB_PG_RUNNING=0 -- "$CASE/archives/$FILE"
assert_eq "SQLite, not moved: exit 0" "$RC" 0
assert_contains "SQLite, not moved: logs OK with the counts" "$(cat "$OUT")" "OK: restored $FILE — 28 tables, 18 migrations applied"
assert_before "SQLite, not moved: verify before stop"        "$LOG" "PRAGMA integrity_check" "compose stop app"
assert_before "SQLite, not moved: stop before the copy-aside" "$LOG" "compose stop app" ".backup"
assert_before "SQLite, not moved: copy-aside before the swap" "$LOG" ".backup" 'cp "/in/$SNAP"'
assert_before "SQLite, not moved: swap before start"          "$LOG" 'cp "/in/$SNAP"' "compose start app"
assert_contains "SQLite, not moved: the volume is the STACK_NAME one" "$(cat "$LOG")" "-v codefox-recall_recall-data:/data"
assert_contains "SQLite, not moved: stale -wal/-shm are removed before the mv" "$(cat "$LOG")" 'rm -f "$d-wal" "$d-shm"'
assert_absent "SQLite, not moved: db is not started for a file restore" "$(cat "$LOG")" "up -d --wait"
assert_absent "SQLite, not moved: no database to empty" "$(cat "$LOG")" "DROP DATABASE"
assert_eq "SQLite, not moved: the swap was fed the DECRYPTED snapshot" "$(tr -d '\000' < "$CASE/swapped-in")" "SQLite format 3snapshot-from-the-old-box"
pre_file=$(ls "$CASE/stack/backups"/recall.pre-restore-*.db.gpg 2>/dev/null | head -1)
[ -n "$pre_file" ] && assert_eq "SQLite, not moved: the pre-restore copy is the live file" "$(decrypt "$pre_file")" "SQLite format 3live-file-before-restore" \
  || bad "SQLite, not moved: no encrypted pre-restore copy"

# ---- 4b. a SQLite snapshot on a box that moved: swap, then empty Postgres --
run_case sqlite_moved -- "$CASE/archives/$FILE"
assert_eq "SQLite, moved: exit 0" "$RC" 0
assert_before "SQLite, moved: Postgres copied aside before anything changes" "$LOG" "exec pgcid pg_dump" 'cp "/in/$SNAP"'
assert_before "SQLite, moved: the file goes in before Postgres is emptied" "$LOG" 'cp "/in/$SNAP"' "DROP DATABASE"
assert_before "SQLite, moved: emptied before the app starts (it imports on boot)" "$LOG" "DROP DATABASE" "compose start app"
assert_absent "SQLite, moved: no pg_restore of a SQLite file" "$(cat "$LOG")" "exec -i pgcid pg_restore"
assert_eq "SQLite, moved: the copy to go back to is the Postgres one" \
  "$(sed -n 's/.*Previous data kept at recall\.pre-restore-[0-9-]*\(\.pgdump\.gpg\)\.$/\1/p' "$OUT")" ".pgdump.gpg"
[ -n "$(ls "$CASE/stack/backups"/recall.pre-restore-*.pgdump.gpg 2>/dev/null)" ] && [ -n "$(ls "$CASE/stack/backups"/recall.pre-restore-*.db.gpg 2>/dev/null)" ] \
  && ok "SQLite, moved: both live stores copied aside" || bad "SQLite, moved: expected a .pgdump.gpg and a .db.gpg pre-restore copy"

# ---- 5. a bad snapshot is refused before app is touched -------------------
run_case corrupt STUB_VERIFY_FAIL=1 -- "$CASE/archives/$DUMP"
assert_eq "corrupt snapshot: exit 1" "$RC" 1
assert_absent "corrupt snapshot: app never stopped" "$(cat "$LOG")" "compose stop"
assert_contains "corrupt snapshot: the throwaway was removed, with its volume" "$(cat "$LOG")" "rm -f -v arctic-restore-verify-"
run_case floor STUB_MEETINGS=0 -- "$CASE/archives/$DUMP"
assert_eq "below MIN_MEETINGS: exit 1" "$RC" 1
assert_contains "below MIN_MEETINGS: says which floor" "$(cat "$OUT")" "meetings has 0 rows"
assert_absent "below MIN_MEETINGS: app never stopped" "$(cat "$LOG")" "compose stop"
run_case corrupt_sqlite STUB_VERIFY_FAIL=1 -- "$CASE/archives/$FILE"
assert_eq "corrupt SQLite snapshot: exit 1" "$RC" 1
assert_absent "corrupt SQLite snapshot: app never stopped" "$(cat "$LOG")" "compose stop"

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
