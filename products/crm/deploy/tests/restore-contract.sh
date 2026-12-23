#!/usr/bin/env bash
# Contract test for deploy/restore.sh — the script `foxden restore` runs.
# Self-contained: no docker daemon. A stub `docker` on PATH records every
# argv and answers the way the real stack would, so the test can assert the
# ORDER of the destructive sequence (stop -> copy aside -> drop -> restore ->
# unpack -> up) and the two failure shapes:
#   - a failure BEFORE the drop leaves the data alone and restarts the app;
#   - a failure AFTER the drop leaves the app stopped and names the copy.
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
# The bare `up -d` (no service list) is a prefix of `up -d db`, so it is
# matched as a whole line rather than a substring.
BARE_UP="docker compose -f docker-compose.deploy.yml up -d"
bare_up_line() { grep -n -x -F -- "$BARE_UP" "$1" | head -1 | cut -d: -f1; }
assert_before() { # <label> <log> <earlier> <later>
  local a b; a=$(call_line "$2" "$3"); b=$(call_line "$2" "$4")
  if [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; then ok "$1"; else bad "$1 (lines: [$3]=$a [$4]=$b)"; fi
}

WORK=$(mktemp -d)
# gpg stays real, with a home of its own and a cheap key stretch. At gpg's
# default (calibrated up to 65,011,712 rounds) each of this test's ~66 calls
# costs 0.3 to 0.5 s of CPU and was nearly all of its time; at 65,536 rounds,
# a few milliseconds. Same cipher, same passphrase, same ciphertext-only
# files: the scripts inherit GNUPGHOME through `env`, and a decrypt reads the
# count from the file it opens. Production's gpg keeps its default.
export GNUPGHOME="$WORK/gnupg"
mkdir -m 700 "$GNUPGHOME"
echo 's2k-count 65536' > "$GNUPGHOME/gpg.conf"
trap 'gpgconf --kill gpg-agent 2>/dev/null; [ -n "${KEEP:-}" ] && echo "kept $WORK" || rm -rf "$WORK"' EXIT

# --- the stub docker --------------------------------------------------------
STUB="$WORK/bin"; mkdir -p "$STUB"
cat > "$STUB/docker" <<'STUBEOF'
#!/usr/bin/env bash
# Every call, one line, so the test can assert order. stdin-consuming calls
# save what they were fed so the test can check the right bytes arrived.
echo "docker $*" >> "$STUB_LOG"
case "$*" in
  *" exec -T db psql "*"select 1"*) echo 1; exit 0 ;;
  *" exec -T db pg_dump "*)
    [ "${STUB_PREDUMP_FAIL:-0}" = 1 ] && exit 1
    printf 'PGDMP-live-database-before-restore'; exit 0 ;;
  *" run --rm --no-deps -T -u root --entrypoint sh app -c tar -cf - -C \"\$1\" . sh "*)
    tar -cf - -C "$STUB_LIVE_UPLOADS" .; exit 0 ;;
  *" exec -T db psql "*"DROP DATABASE"*) exit 0 ;;
  *" exec -T db pg_restore "*)
    cat > "$STUB_RESTORED_DUMP"
    [ "${STUB_RESTORE_FAIL:-0}" = 1 ] && { echo "pg_restore: error: stub failure" >&2; exit 1; }
    exit 0 ;;
  *" run --rm --no-deps -T -u root --entrypoint sh app -c set -e; d=\$1;"*)
    cat > "$STUB_RESTORED_TAR"; exit 0 ;;
  *" run --rm --no-deps -T -u root --entrypoint sh app -c find "*"wc -l"*) echo "${STUB_FILES:-2}"; exit 0 ;;
  *" exec -T db psql "*"information_schema.tables"*) echo "${STUB_TABLES:-40}"; exit 0 ;;
  *" exec -T db psql "*"FROM schema_migrations"*)  echo "${STUB_MIGRATIONS:-10}"; exit 0 ;;
  *" exec -T db psql "*"FROM users"*)              echo "${STUB_USERS:-3}"; exit 0 ;;
  *" exec -T db psql "*"FROM leads"*)              echo "${STUB_LEADS:-12}"; exit 0 ;;
  *" exec -T db psql "*"FROM deals"*)              echo "${STUB_DEALS:-4}"; exit 0 ;;
  *" exec -T db psql "*"FROM contacts"*)           echo "${STUB_CONTACTS:-9}"; exit 0 ;;
  *" exec -T db psql "*"has_table_privilege('fennec_app'"*) echo "${STUB_GRANTS:-t}"; exit 0 ;;
  "compose -f docker-compose.deploy.yml stop "*) exit 0 ;;
  "compose -f docker-compose.deploy.yml start "*) exit 0 ;;
  "compose -f docker-compose.deploy.yml up -d"*) exit 0 ;;
  "compose -f docker-compose.deploy.yml -f docker-compose.foxden.yml stop "*) exit 0 ;;
  "compose -f docker-compose.deploy.yml -f docker-compose.foxden.yml start "*) exit 0 ;;
  "compose -f docker-compose.deploy.yml -f docker-compose.foxden.yml up -d"*) exit 0 ;;
esac
echo "stub docker: unexpected call: $*" >&2
exit 99
STUBEOF
chmod +x "$STUB/docker"

# --- fixtures: a backup.sh-shaped pair, encrypted with a known passphrase ----
PASS="stub-pass-$$"
STAMP=20260906-011500
fixtures() { # <dir> — writes codefox_crm-$STAMP.dump.gpg + its uploads sibling
  local d=$1
  mkdir -p "$d/uploads/nested"
  printf 'PGDMP-archive-from-the-old-box' > "$d/codefox_crm-$STAMP.dump"
  printf 'proposal' > "$d/uploads/proposal.pdf"; printf 'agreement' > "$d/uploads/nested/agreement.pdf"
  tar -cf "$d/codefox_crm-uploads-$STAMP.tar" -C "$d/uploads" .
  for p in "$d/codefox_crm-$STAMP.dump" "$d/codefox_crm-uploads-$STAMP.tar"; do
    printf '%s' "$PASS" | gpg --batch --quiet --yes --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$p.gpg" "$p"
    rm -f "$p"
  done
}

# One scenario = one fresh install dir, one stub log, one run.
run_case() { # <name> [ENV=val ...] -- <restore.sh args...>
  local name=$1; shift
  CASE="$WORK/$name"; mkdir -p "$CASE/stack/deploy" "$CASE/stack/backups" "$CASE/archives" "$CASE/live-uploads"
  : > "$CASE/stack/docker-compose.deploy.yml"
  printf 'POSTGRES_PASSWORD=x\n' > "$CASE/stack/.env"
  printf 'live-file' > "$CASE/live-uploads/current.pdf"
  fixtures "$CASE/archives"
  LOG="$CASE/docker.log"; : > "$LOG"
  local envs=()
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done
  [ "${1:-}" = "--" ] && shift
  OUT="$CASE/out.log"
  # BACKUP_PASSPHRASE_DEFAULT names no file, so a box whose own
  # /etc/foxden/fennec-backup.pass exists cannot stand in for the passphrase
  # no_pass blanks.
  env PATH="$STUB:$PATH" STUB_LOG="$LOG" STUB_LIVE_UPLOADS="$CASE/live-uploads" \
      STUB_RESTORED_DUMP="$CASE/restored.dump" STUB_RESTORED_TAR="$CASE/restored.tar" \
      COMPOSE_DIR="$CASE/stack" BACKUP_PASSPHRASE="$PASS" BACKUP_PASSPHRASE_DEFAULT="$WORK/no-default.pass" \
      "${envs[@]}" bash "$SCRIPT" "$@" > "$OUT" 2>&1
  RC=$?
}

ARCHIVE="codefox_crm-$STAMP.dump.gpg"

# ---- 1. refusals: nothing may reach docker ---------------------------------
run_case no_args --
assert_eq "no archive: exit 2" "$RC" 2
run_case missing -- "$WORK/nope/codefox_crm-$STAMP.dump.gpg"
assert_eq "missing archive: exit 2" "$RC" 2
assert_contains "missing archive: says so" "$(cat "$OUT")" "archive not found"
run_case wrong_product -- "$CASE/archives/$ARCHIVE"   # same fixtures, renamed below
cp "$CASE/archives/$ARCHIVE" "$CASE/archives/pampas-$STAMP.dump.gpg"
run_case wrong_product2 -- "$WORK/wrong_product/archives/pampas-$STAMP.dump.gpg"
assert_eq "foreign archive: exit 2" "$RC" 2
assert_contains "foreign archive: names the expected prefix" "$(cat "$OUT")" "not a CRM archive"
run_case no_sibling -- "$CASE/archives/$ARCHIVE"; :
rm -f "$WORK/no_sibling/archives/codefox_crm-uploads-$STAMP.tar.gpg"
run_case no_sibling2 -- "$WORK/no_sibling/archives/$ARCHIVE"
assert_eq "no uploads sibling: exit 2" "$RC" 2
assert_contains "no uploads sibling: says which file" "$(cat "$OUT")" "codefox_crm-uploads-$STAMP.tar"
run_case no_pass BACKUP_PASSPHRASE= -- "$CASE/archives/$ARCHIVE"
assert_eq "encrypted archive, no passphrase: exit 2" "$RC" 2
assert_contains "encrypted archive, no passphrase: says so" "$(cat "$OUT")" "no BACKUP_PASSPHRASE"
run_case bad_flag -- "$CASE/archives/$ARCHIVE" --frobnicate
assert_eq "unknown flag: exit 2" "$RC" 2
# In the suite container (its updater row is parked there): no app container to stop, so no restore under it.
mkdir -p "$WORK/suite/parked-updater-rows"
printf 'UPDATER_STACK_DIR=%s\n' "$WORK/in_suite/stack" > "$WORK/suite/parked-updater-rows/row.env"
run_case in_suite SUITE_DIR="$WORK/suite" -- "$CASE/archives/$ARCHIVE"
assert_eq "runs in the suite container: exit 2" "$RC" 2
assert_contains "runs in the suite container: says the way out" "$(cat "$OUT")" "adopt.sh back"
for c in no_args missing wrong_product2 no_sibling2 no_pass bad_flag in_suite; do
  [ -s "$WORK/$c/docker.log" ] && bad "$c: docker was called" || ok "$c: docker never called"
done

# ---- 2. --dry-run: the plan, and still no docker ---------------------------
run_case dry -- "$CASE/archives/$ARCHIVE" --dry-run
assert_eq "dry-run: exit 0" "$RC" 0
assert_contains "dry-run: names the archive" "$(cat "$OUT")" "$ARCHIVE"
assert_contains "dry-run: names the uploads sibling" "$(cat "$OUT")" "codefox_crm-uploads-$STAMP.tar.gpg"
assert_contains "dry-run: names the services it would stop" "$(cat "$OUT")" "stop: app worker"
assert_contains "dry-run: names the pre-restore copy" "$(cat "$OUT")" "codefox_crm.pre-restore-"
assert_contains "dry-run: says nothing changed" "$(cat "$OUT")" "nothing was changed"
[ -s "$LOG" ] && bad "dry-run: docker was called" || ok "dry-run: docker never called"
[ -z "$(ls -A "$CASE/stack/backups")" ] && ok "dry-run: wrote nothing to backups/" || bad "dry-run: wrote into backups/"

# ---- 3. the happy path, in order ------------------------------------------
run_case happy -- "$CASE/archives/$ARCHIVE"
assert_eq "happy: exit 0" "$RC" 0
assert_contains "happy: logs OK with the counts" "$(cat "$OUT")" "OK: restored $ARCHIVE — 40 tables, 10 migrations applied, 3 users, 12 leads, 4 deals, 9 contacts, 2 uploaded files"
assert_before "happy: stop before the copy-aside"     "$LOG" "stop app worker" "pg_dump"
assert_before "happy: copy-aside before the drop"     "$LOG" "pg_dump" "DROP DATABASE"
assert_before "happy: drop before pg_restore"         "$LOG" "DROP DATABASE" "pg_restore"
assert_before "happy: pg_restore before the unpack"   "$LOG" "pg_restore" "set -e; d="
unpack_at=$(call_line "$LOG" "set -e; d="); up_at=$(bare_up_line "$LOG")
if [ -n "$unpack_at" ] && [ -n "$up_at" ] && [ "$unpack_at" -lt "$up_at" ]; then ok "happy: unpack before the bare up -d"; else bad "happy: unpack before the bare up -d (lines: unpack=$unpack_at up=$up_at)"; fi
assert_contains "happy: drop uses WITH (FORCE) on the named database" "$(cat "$LOG")" 'DROP DATABASE IF EXISTS "codefox_crm" WITH (FORCE)'
assert_contains "happy: pg_restore is --exit-on-error" "$(cat "$LOG")" "pg_restore -U crm -d codefox_crm --no-owner --no-privileges --exit-on-error"
assert_eq "happy: pg_restore was fed the DECRYPTED dump" "$(cat "$CASE/restored.dump")" "PGDMP-archive-from-the-old-box"
# Listed into a here-string rather than piped: `grep -q` exits on the first
# match, tar takes EPIPE writing the rest, and `pipefail` then reports the
# whole pipeline as failed even though the file WAS there. It is a race on
# how fast grep exits, so it passed locally and failed in CI.
grep -q 'nested/agreement.pdf' <<<"$(tar -tf "$CASE/restored.tar")" && ok "happy: the unpack was fed the decrypted uploads tar" || bad "happy: uploads tar did not reach the unpack"
pre_db=$(ls "$CASE/stack/backups"/codefox_crm.pre-restore-*.dump.gpg 2>/dev/null | head -1)
pre_up=$(ls "$CASE/stack/backups"/codefox_crm-uploads.pre-restore-*.tar.gpg 2>/dev/null | head -1)
[ -n "$pre_db" ] && ok "happy: pre-restore database copy exists, encrypted" || bad "happy: no encrypted pre-restore database copy"
[ -n "$pre_up" ] && ok "happy: pre-restore uploads copy exists, encrypted" || bad "happy: no encrypted pre-restore uploads copy"
[ -z "$(ls "$CASE/stack/backups"/*.dump "$CASE/stack/backups"/*.tar 2>/dev/null)" ] && ok "happy: no plaintext left in backups/" || bad "happy: plaintext left in backups/"
if [ -n "$pre_db" ]; then
  got=$(printf '%s' "$PASS" | gpg --batch --quiet --passphrase-fd 0 --decrypt "$pre_db" 2>/dev/null)
  assert_eq "happy: the pre-restore copy is the LIVE data as it was" "$got" "PGDMP-live-database-before-restore"
fi
if [ -n "$pre_up" ]; then
  printf '%s' "$PASS" | gpg --batch --quiet --passphrase-fd 0 --decrypt -o "$CASE/pre.tar" "$pre_up" 2>/dev/null
  grep -q 'current.pdf' <<<"$(tar -tf "$CASE/pre.tar")" && ok "happy: the pre-restore uploads copy holds the live files" || bad "happy: pre-restore uploads copy is not the live files"
fi
# The pre-restore pair is itself a valid argument: the rollback is one command.
run_case undo -- "$pre_db"
assert_eq "undo: the pre-restore copy restores with exit 0" "$RC" 0

# ---- 4. a failure BEFORE the drop: data untouched, app back up -------------
run_case predump_fails STUB_PREDUMP_FAIL=1 -- "$CASE/archives/$ARCHIVE"
assert_eq "copy-aside fails: exit 1" "$RC" 1
assert_absent "copy-aside fails: nothing was dropped" "$(cat "$LOG")" "DROP DATABASE"
assert_contains "copy-aside fails: says nothing was dropped" "$(cat "$OUT")" "nothing was dropped"
assert_contains "copy-aside fails: app started again" "$(cat "$LOG")" "compose -f docker-compose.deploy.yml start app"
assert_contains "copy-aside fails: worker started again" "$(cat "$LOG")" "compose -f docker-compose.deploy.yml start worker"

# ---- 5. a failure AFTER the drop: app stays down, the copy is named --------
run_case restore_fails STUB_RESTORE_FAIL=1 -- "$CASE/archives/$ARCHIVE"
assert_eq "pg_restore fails: exit 1" "$RC" 1
assert_contains "pg_restore fails: names the pre-restore copy" "$(cat "$OUT")" "codefox_crm.pre-restore-"
assert_contains "pg_restore fails: says how to go back" "$(cat "$OUT")" "to go back:"
assert_contains "pg_restore fails: says the app is stopped" "$(cat "$OUT")" "STOPPED"
assert_absent "pg_restore fails: no up -d after the drop" "$(cat "$LOG")" "up -d app"
[ -z "$(bare_up_line "$LOG")" ] && ok "pg_restore fails: no bare up -d either" || bad "pg_restore fails: a bare up -d ran after the drop"

# ---- 6. the compose file set: the foxden overlay, when staged, or COMPOSE_FILE
# (run_case lays out a fresh stack dir; this one is staged by hand so the
# overlay file is present before the run.)
mkdir -p "$WORK/ov/stack/backups" "$WORK/ov/archives"; fixtures "$WORK/ov/archives"
: > "$WORK/ov/stack/docker-compose.deploy.yml"; : > "$WORK/ov/stack/docker-compose.foxden.yml"
printf 'POSTGRES_PASSWORD=x\n' > "$WORK/ov/stack/.env"
LOG="$WORK/ov/docker.log"; : > "$LOG"
env PATH="$STUB:$PATH" STUB_LOG="$LOG" STUB_LIVE_UPLOADS="$WORK/happy/live-uploads" \
    STUB_RESTORED_DUMP="$WORK/ov/restored.dump" STUB_RESTORED_TAR="$WORK/ov/restored.tar" \
    COMPOSE_DIR="$WORK/ov/stack" BACKUP_PASSPHRASE="$PASS" \
    bash "$SCRIPT" "$WORK/ov/archives/$ARCHIVE" > "$WORK/ov/out.log" 2>&1
assert_eq "foxden overlay staged: exit 0" "$?" 0
assert_contains "foxden overlay staged: every compose call carries both files" "$(cat "$LOG")" "compose -f docker-compose.deploy.yml -f docker-compose.foxden.yml stop app"
assert_absent "foxden overlay staged: no compose call without the overlay" "$(cat "$LOG")" "compose -f docker-compose.deploy.yml stop"
printf 'POSTGRES_PASSWORD=x\nCOMPOSE_FILE=docker-compose.deploy.yml\n' > "$WORK/ov/stack/.env"
: > "$LOG"
env PATH="$STUB:$PATH" STUB_LOG="$LOG" COMPOSE_DIR="$WORK/ov/stack" BACKUP_PASSPHRASE="$PASS" \
    bash "$SCRIPT" "$WORK/ov/archives/$ARCHIVE" --dry-run > "$WORK/ov/out2.log" 2>&1
assert_contains "COMPOSE_FILE in .env wins over the overlay tell" "$(cat "$WORK/ov/out2.log")" "docker compose -f docker-compose.deploy.yml up -d"

# ---- 7. the floors: a restore below them is not a success ------------------
run_case floor STUB_USERS=0 -- "$CASE/archives/$ARCHIVE"
assert_eq "below MIN_USERS: exit 1" "$RC" 1
assert_contains "below MIN_USERS: says which floor" "$(cat "$OUT")" "users has 0 rows"
# The business tables have floors too, 0 until the box raises them.
run_case floor_leads MIN_LEADS=1 STUB_LEADS=0 -- "$CASE/archives/$ARCHIVE"
assert_eq "below MIN_LEADS: exit 1" "$RC" 1
assert_contains "below MIN_LEADS: says which floor" "$(cat "$OUT")" "leads has 0 rows (< 1)"
# The runtime login: migrate re-grants it on `up -d`; a restore it cannot use is not a success.
run_case grants STUB_GRANTS=f -- "$CASE/archives/$ARCHIVE"
assert_eq "fennec_app without grants: exit 1" "$RC" 1
assert_contains "fennec_app without grants: names the role" "$(cat "$OUT")" "fennec_app cannot read and write the restored tables"

echo
echo "== $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
