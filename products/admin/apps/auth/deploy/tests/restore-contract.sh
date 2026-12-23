#!/usr/bin/env bash
# Contract test for deploy/restore.sh — the script `foxden restore` runs.
# Self-contained: no docker daemon. A stub `docker` on PATH records every
# argv and answers the way the real stack would, so the test can assert the
# ORDER of the destructive sequence (stop -> copy aside -> drop -> restore -> up) and the two failure shapes:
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
trap '[ -n "${KEEP:-}" ] && echo "kept $WORK" || rm -rf "$WORK"' EXIT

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
  *" exec -T db psql "*"DROP DATABASE"*) exit 0 ;;
  *" exec -T db pg_restore "*)
    cat > "$STUB_RESTORED_DUMP"
    [ "${STUB_RESTORE_FAIL:-0}" = 1 ] && { echo "pg_restore: error: stub failure" >&2; exit 1; }
    exit 0 ;;
  *" exec -T db psql "*"information_schema.tables"*) echo "${STUB_TABLES:-40}"; exit 0 ;;
  *" exec -T db psql "*"FROM schema_migrations"*)  echo "${STUB_MIGRATIONS:-14}"; exit 0 ;;
  *" exec -T db psql "*"FROM orgs"*)               echo "${STUB_ORGS:-1}"; exit 0 ;;
  *" exec -T db psql "*"FROM identities"*)         echo "${STUB_IDENTITIES:-4}"; exit 0 ;;
  *" exec -T db psql "*"FROM signing_keys"*)       echo "${STUB_KEYS:-2}"; exit 0 ;;
  *" exec -T db psql "*"FROM app_grants"*)         echo "${STUB_GRANTS:-3}"; exit 0 ;;
  "compose -f docker-compose.deploy.yml stop "*) exit 0 ;;
  "compose -f docker-compose.deploy.yml up -d"*) exit 0 ;;
esac
echo "stub docker: unexpected call: $*" >&2
exit 99
STUBEOF
chmod +x "$STUB/docker"

# --- fixtures: a backup.sh-shaped pair, encrypted with a known passphrase ----
PASS="stub-pass-$$"
STAMP=20260906-011500
fixtures() { # <dir> — writes codefox_auth-$STAMP.dump.gpg
  local d=$1
  mkdir -p "$d"
  printf 'PGDMP-archive-from-the-old-box' > "$d/codefox_auth-$STAMP.dump"
  local p="$d/codefox_auth-$STAMP.dump"
  printf '%s' "$PASS" | gpg --batch --quiet --yes --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$p.gpg" "$p"
  rm -f "$p"
}

# One scenario = one fresh install dir, one stub log, one run.
run_case() { # <name> [ENV=val ...] -- <restore.sh args...>
  local name=$1; shift
  CASE="$WORK/$name"; mkdir -p "$CASE/stack/deploy" "$CASE/stack/backups" "$CASE/archives"
  : > "$CASE/stack/docker-compose.deploy.yml"
  printf 'POSTGRES_PASSWORD=x\n' > "$CASE/stack/.env"
  fixtures "$CASE/archives"
  LOG="$CASE/docker.log"; : > "$LOG"
  local envs=()
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done
  [ "${1:-}" = "--" ] && shift
  OUT="$CASE/out.log"
  env PATH="$STUB:$PATH" STUB_LOG="$LOG" STUB_RESTORED_DUMP="$CASE/restored.dump" \
      COMPOSE_DIR="$CASE/stack" BACKUP_PASSPHRASE="$PASS" "${envs[@]}" \
      bash "$SCRIPT" "$@" > "$OUT" 2>&1
  RC=$?
}

ARCHIVE="codefox_auth-$STAMP.dump.gpg"

# ---- 1. refusals: nothing may reach docker ---------------------------------
run_case no_args --
assert_eq "no archive: exit 2" "$RC" 2
run_case missing -- "$WORK/nope/codefox_auth-$STAMP.dump.gpg"
assert_eq "missing archive: exit 2" "$RC" 2
assert_contains "missing archive: says so" "$(cat "$OUT")" "archive not found"
run_case wrong_product -- "$CASE/archives/$ARCHIVE"   # same fixtures, renamed below
cp "$CASE/archives/$ARCHIVE" "$CASE/archives/codefox_crm-$STAMP.dump.gpg"
run_case wrong_product2 -- "$WORK/wrong_product/archives/codefox_crm-$STAMP.dump.gpg"
assert_eq "foreign archive: exit 2" "$RC" 2
assert_contains "foreign archive: names the expected prefix" "$(cat "$OUT")" "not an Admin archive"
run_case no_pass BACKUP_PASSPHRASE= -- "$CASE/archives/$ARCHIVE"
assert_eq "encrypted archive, no passphrase: exit 2" "$RC" 2
assert_contains "encrypted archive, no passphrase: says so" "$(cat "$OUT")" "no BACKUP_PASSPHRASE"
run_case bad_flag -- "$CASE/archives/$ARCHIVE" --frobnicate
assert_eq "unknown flag: exit 2" "$RC" 2
for c in no_args missing wrong_product2 no_pass bad_flag; do
  [ -s "$WORK/$c/docker.log" ] && bad "$c: docker was called" || ok "$c: docker never called"
done

# ---- 2. --dry-run: the plan, and still no docker ---------------------------
run_case dry -- "$CASE/archives/$ARCHIVE" --dry-run
assert_eq "dry-run: exit 0" "$RC" 0
assert_contains "dry-run: names the archive" "$(cat "$OUT")" "$ARCHIVE"
assert_contains "dry-run: warns about APP_SECRET" "$(cat "$OUT")" "APP_SECRET"
assert_contains "dry-run: names the services it would stop" "$(cat "$OUT")" "stop: app"
assert_contains "dry-run: names the pre-restore copy" "$(cat "$OUT")" "codefox_auth.pre-restore-"
assert_contains "dry-run: says nothing changed" "$(cat "$OUT")" "nothing was changed"
[ -s "$LOG" ] && bad "dry-run: docker was called" || ok "dry-run: docker never called"
[ -z "$(ls -A "$CASE/stack/backups")" ] && ok "dry-run: wrote nothing to backups/" || bad "dry-run: wrote into backups/"

# ---- 3. the happy path, in order ------------------------------------------
run_case happy -- "$CASE/archives/$ARCHIVE"
assert_eq "happy: exit 0" "$RC" 0
assert_contains "happy: logs OK with the counts" "$(cat "$OUT")" "OK: restored $ARCHIVE — 40 tables, 14 migrations applied, 1 orgs, 4 identities, 2 signing keys"
assert_before "happy: stop before the copy-aside"     "$LOG" "stop app" "pg_dump"
assert_before "happy: copy-aside before the drop"     "$LOG" "pg_dump" "DROP DATABASE"
assert_before "happy: drop before pg_restore"         "$LOG" "DROP DATABASE" "pg_restore"
restore_at=$(call_line "$LOG" "pg_restore"); up_at=$(bare_up_line "$LOG")
if [ -n "$restore_at" ] && [ -n "$up_at" ] && [ "$restore_at" -lt "$up_at" ]; then ok "happy: pg_restore before the bare up -d"; else bad "happy: pg_restore before the bare up -d (lines: restore=$restore_at up=$up_at)"; fi
assert_contains "happy: drop uses WITH (FORCE) on the named database" "$(cat "$LOG")" 'DROP DATABASE IF EXISTS "codefox_auth" WITH (FORCE)'
assert_contains "happy: pg_restore is --exit-on-error" "$(cat "$LOG")" "pg_restore -U auth -d codefox_auth --no-owner --no-privileges --exit-on-error"
assert_eq "happy: pg_restore was fed the DECRYPTED dump" "$(cat "$CASE/restored.dump")" "PGDMP-archive-from-the-old-box"
pre_db=$(ls "$CASE/stack/backups"/codefox_auth.pre-restore-*.dump.gpg 2>/dev/null | head -1)
[ -n "$pre_db" ] && ok "happy: pre-restore database copy exists, encrypted" || bad "happy: no encrypted pre-restore database copy"
[ -z "$(ls "$CASE/stack/backups"/*.dump 2>/dev/null)" ] && ok "happy: no plaintext left in backups/" || bad "happy: plaintext left in backups/"
if [ -n "$pre_db" ]; then
  got=$(printf '%s' "$PASS" | gpg --batch --quiet --passphrase-fd 0 --decrypt "$pre_db" 2>/dev/null)
  assert_eq "happy: the pre-restore copy is the LIVE data as it was" "$got" "PGDMP-live-database-before-restore"
fi
# The pre-restore copy is itself a valid argument: the rollback is one command.
run_case undo -- "$pre_db"
assert_eq "undo: the pre-restore copy restores with exit 0" "$RC" 0

# ---- 4. a failure BEFORE the drop: data untouched, app back up -------------
run_case predump_fails STUB_PREDUMP_FAIL=1 -- "$CASE/archives/$ARCHIVE"
assert_eq "copy-aside fails: exit 1" "$RC" 1
assert_absent "copy-aside fails: nothing was dropped" "$(cat "$LOG")" "DROP DATABASE"
assert_contains "copy-aside fails: says nothing was dropped" "$(cat "$OUT")" "nothing was dropped"
assert_contains "copy-aside fails: app started again" "$(cat "$LOG")" "compose -f docker-compose.deploy.yml start app"

# ---- 5. a failure AFTER the drop: app stays down, the copy is named --------
run_case restore_fails STUB_RESTORE_FAIL=1 -- "$CASE/archives/$ARCHIVE"
assert_eq "pg_restore fails: exit 1" "$RC" 1
assert_contains "pg_restore fails: names the pre-restore copy" "$(cat "$OUT")" "codefox_auth.pre-restore-"
assert_contains "pg_restore fails: says how to go back" "$(cat "$OUT")" "to go back:"
assert_contains "pg_restore fails: says the app is stopped" "$(cat "$OUT")" "STOPPED"
assert_absent "pg_restore fails: no up -d after the drop" "$(cat "$LOG")" "up -d app"
[ -z "$(bare_up_line "$LOG")" ] && ok "pg_restore fails: no bare up -d either" || bad "pg_restore fails: a bare up -d ran after the drop"

# ---- 6. the floors: a restore below them is not a success ------------------
run_case floor STUB_IDENTITIES=0 -- "$CASE/archives/$ARCHIVE"
assert_eq "below MIN_IDENTITIES: exit 1" "$RC" 1
assert_contains "below MIN_IDENTITIES: says which floor" "$(cat "$OUT")" "identities has 0 rows"
run_case floor_grants STUB_GRANTS=0 -- "$CASE/archives/$ARCHIVE"
assert_eq "below MIN_APP_GRANTS: exit 1" "$RC" 1
assert_contains "below MIN_APP_GRANTS: says which floor" "$(cat "$OUT")" "app_grants has 0 live rows"
assert_contains "happy: OK line counts live app grants" "$(cat "$WORK/happy/out.log")" "3 live app grants"

# ---- 7. --offsite: the box-loss path, fetched through rclone ---------------
# A stub rclone over a local directory stands in for the bucket. Two archives
# in it: the newest is the one restored, and the bytes pg_restore receives are
# that archive's, decrypted.
cat > "$STUB/rclone" <<'STUBEOF'
#!/usr/bin/env bash
echo "rclone $*" >> "$STUB_LOG"
path() { printf '%s/%s' "$STUB_REMOTE_ROOT" "${1#*:}"; }
case "$1" in
  lsf)  [ "${STUB_RCLONE_LSF_FAIL:-0}" = 1 ] && exit 1
        d=$(path "$2"); [ -d "$d" ] && (cd "$d" && ls -1 codefox_auth-*.dump.gpg 2>/dev/null); exit 0 ;;
  copy) cp "$(path "$2")" "$3/"; exit $? ;;
esac
echo "stub rclone: unexpected call: $*" >&2; exit 99
STUBEOF
chmod +x "$STUB/rclone"
REMOTE_ROOT="$WORK/remote"; mkdir -p "$REMOTE_ROOT/bucket/admin"
fixtures "$REMOTE_ROOT/bucket/admin"                       # codefox_auth-$STAMP (older)
NEWER=20260907-011500
printf 'PGDMP-newest-off-site' > "$WORK/n.dump"
printf '%s' "$PASS" | gpg --batch --quiet --yes --passphrase-fd 0 --cipher-algo AES256 --symmetric \
  -o "$REMOTE_ROOT/bucket/admin/codefox_auth-$NEWER.dump.gpg" "$WORK/n.dump"
export STUB_REMOTE_ROOT="$REMOTE_ROOT"

run_case off_happy BACKUP_RCLONE_REMOTE=r2:bucket/admin -- --offsite
assert_eq "offsite: exit 0" "$RC" 0
assert_contains "offsite: names the remote object it pulled" "$(cat "$OUT")" "pulled off-site codefox_auth-$NEWER.dump.gpg"
assert_eq "offsite: pg_restore was fed the NEWEST off-site archive, decrypted" "$(cat "$CASE/restored.dump")" "PGDMP-newest-off-site"
assert_before "offsite: download before anything is stopped" "$LOG" "rclone copy" "stop app"

run_case off_dry BACKUP_RCLONE_REMOTE=r2:bucket/admin -- --offsite --dry-run
assert_eq "offsite dry-run: exit 0" "$RC" 0
assert_contains "offsite dry-run: names the archive" "$(cat "$OUT")" "codefox_auth-$NEWER.dump.gpg"
assert_absent "offsite dry-run: docker never called" "$(cat "$LOG")" "docker "

run_case off_noremote BACKUP_RCLONE_REMOTE= -- --offsite
assert_eq "offsite, no remote: exit 2" "$RC" 2
assert_contains "offsite, no remote: says so" "$(cat "$OUT")" "BACKUP_RCLONE_REMOTE is unset"
run_case off_empty BACKUP_RCLONE_REMOTE=r2:bucket/nothing-here -- --offsite
assert_eq "offsite, empty remote: exit 2" "$RC" 2
assert_contains "offsite, empty remote: says so" "$(cat "$OUT")" "no codefox_auth-*.dump.gpg at"
run_case off_unlistable STUB_RCLONE_LSF_FAIL=1 BACKUP_RCLONE_REMOTE=r2:bucket/admin -- --offsite
assert_eq "offsite, remote unreachable: exit 2" "$RC" 2
assert_contains "offsite, remote unreachable: says so" "$(cat "$OUT")" "cannot list"
run_case off_and_path BACKUP_RCLONE_REMOTE=r2:bucket/admin -- --offsite "$CASE/archives/$ARCHIVE"
assert_eq "offsite plus a path: exit 2" "$RC" 2
for c in off_noremote off_empty off_unlistable off_and_path; do
  assert_absent "$c: docker never called" "$(cat "$WORK/$c/docker.log")" "docker "
done

echo
echo "== $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
