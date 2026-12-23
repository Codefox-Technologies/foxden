#!/usr/bin/env bash
# Contract test for deploy/restore.sh on its own database and on the box's one Postgres (BOX_POSTGRES).
# No docker daemon: a stub `docker` on PATH records every argv and answers the way the containers would.
#
# Usage: deploy/tests/restore-box.sh
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$HERE/../restore.sh"
pass=0 fail=0
ok()   { echo "PASS: $1"; pass=$((pass + 1)); }
bad()  { echo "FAIL: $1"; fail=$((fail + 1)); }
assert_eq()       { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got [$2], want [$3])"; fi; }
assert_contains() { case "$2" in *"$3"*) ok "$1" ;; *) bad "$1 (missing: $3)" ;; esac; }
assert_absent()   { case "$2" in *"$3"*) bad "$1 (unexpectedly present: $3)" ;; *) ok "$1" ;; esac; }
assert_before() { # <label> <log> <earlier> <later>
  local a b
  a=$(grep -n -F -- "$3" "$2" | head -1 | cut -d: -f1); b=$(grep -n -F -- "$4" "$2" | head -1 | cut -d: -f1)
  if [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; then ok "$1"; else bad "$1 (lines: [$3]=$a [$4]=$b)"; fi
}

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
STUB="$WORK/bin"; mkdir -p "$STUB"
cat > "$STUB/docker" <<'STUBEOF'
#!/usr/bin/env bash
echo "docker $*" >> "$STUB_LOG"
last=${*: -1}
case "$*" in
  *" pg_dump "*) printf 'PGDMP\001live-before-restore'; exit 0 ;;
  *"pg_restore"*) cat > "$STUB_SWAPPED_IN"; exit 0 ;;
  *"sh -c"*"FROM pg_extension"*) echo "${STUB_BOX_EXTS-}"; exit 0 ;;
  *" psql "*|*"sh -c"*"psql"*)
    case "$*" in
      *"schema_migrations"*) echo 80 ;;
      *"to_regclass"*) echo t ;;
      *"count(*) FROM interactions"*) echo 5 ;;
      *"rolcanlogin"*) echo t ;;
      *"select 1"*) echo 1 ;;
    esac
    exit 0 ;;
  *"compose "*) exit 0 ;;
esac
echo "stub docker: unexpected call: $*" >&2
exit 99
STUBEOF
chmod +x "$STUB/docker"
command -v shred >/dev/null || { printf '#!/bin/sh\nfor a; do rm -f "$a"; done\n' > "$STUB/shred"; chmod +x "$STUB/shred"; }

PASS="stub-pass-$$"
run_case() { # <name> [ENV=val ...]
  local name=$1; shift
  CASE="$WORK/$name"; mkdir -p "$CASE/stack/backups" "$CASE/archives"
  : > "$CASE/stack/docker-compose.deploy.yml"
  : > "$CASE/stack/.env"
  local p="$CASE/archives/cape-20261201-010000.dump"
  printf 'PGDMP\001dump-from-the-old-box' > "$p"
  printf '%s' "$PASS" | gpg --batch --quiet --yes --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$p.gpg" "$p"
  rm -f "$p"
  LOG="$CASE/docker.log"; : > "$LOG"; OUT="$CASE/out.log"
  env PATH="$STUB:$PATH" STUB_LOG="$LOG" STUB_SWAPPED_IN="$CASE/swapped-in" COMPOSE_DIR="$CASE/stack" \
      BACKUP_PASSPHRASE="$PASS" ${1+"$@"} bash "$SCRIPT" "$CASE/archives/cape-20261201-010000.dump.gpg" ${DRY:+--dry-run} > "$OUT" 2>&1
  RC=$?
}

# ---- its own database: unchanged ---------------------------------------------------------------------------------
run_case own
assert_eq "own db: exit 0" "$RC" 0
assert_contains "own db: the service is started" "$(cat "$LOG")" "compose -f docker-compose.deploy.yml up -d db"
assert_contains "own db: psql runs as the owner through compose exec" "$(cat "$LOG")" "exec -T db psql -U cape -d postgres"
assert_contains "own db: plain owner pg_restore" "$(cat "$LOG")" "exec -T db pg_restore -U cape -d cape --no-owner --no-privileges --exit-on-error"
assert_absent "own db: no box server named" "$(cat "$LOG")" "docker exec"

# ---- the box's one Postgres --------------------------------------------------------------------------------------
DRY=1 run_case box_dry BOX_POSTGRES=foxden-postgres
assert_eq "box, dry-run: exit 0" "$RC" 0
assert_contains "box, dry-run: names the server" "$(cat "$OUT")" "on the box server foxden-postgres"
[ -s "$LOG" ] && bad "box, dry-run: docker was called" || ok "box, dry-run: docker never called"
run_case box BOX_POSTGRES=foxden-postgres STUB_BOX_EXTS=vector
assert_eq "box: exit 0" "$RC" 0
L=$(cat "$LOG")
assert_absent "box: the own db service is never started" "$L" "up -d db"
assert_contains "box: the dump is taken from the server" "$L" "docker exec -i foxden-postgres pg_dump -U cape"
assert_contains "box: the superuser drops and recreates" "$L" "POSTGRES_USER"
assert_contains "box: the database is shut to PUBLIC" "$L" "REVOKE CONNECT, TEMPORARY ON DATABASE"
assert_contains "box: the saved extension is put back" "$L" "CREATE EXTENSION IF NOT EXISTS vector"
assert_contains "box: the owner restores without the extension entries" "$L" "EXTENSION|COMMENT - EXTENSION"
assert_absent "box: no plain owner pg_restore" "$L" "docker exec -i foxden-postgres pg_restore"
assert_before "box: drop before restore" "$LOG" "DROP DATABASE" "-L"
assert_before "box: restore before migrate" "$LOG" "-L" "run --rm -T --no-deps migrate"
assert_eq "box: pg_restore was fed the decrypted dump" "$(tr -d '\001' < "$CASE/swapped-in")" "PGDMPdump-from-the-old-box"
run_case box_env_file STUB_BOX_EXTS=
printf 'BOX_POSTGRES=foxden-postgres\n' > "$CASE/stack/.env"
env PATH="$STUB:$PATH" STUB_LOG="$LOG" STUB_SWAPPED_IN="$CASE/swapped-in" COMPOSE_DIR="$CASE/stack" BACKUP_PASSPHRASE="$PASS" \
  bash "$SCRIPT" "$CASE/archives/cape-20261201-010000.dump.gpg" --dry-run > "$OUT" 2>&1
assert_contains "box: BOX_POSTGRES is read from the stack's .env" "$(cat "$OUT")" "on the box server foxden-postgres"

echo
echo "== $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
