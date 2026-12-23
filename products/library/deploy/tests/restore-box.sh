#!/usr/bin/env bash
# deploy/restore.sh on its own database and on the box's one Postgres (BOX_POSTGRES): which commands reach the
# database, in which order, and that the box server is never started and its overlay is given to compose.
#
# No docker and no database: RESTORE_DB_EXEC is a stub that records every call and hands restore.sh the dump's
# manifest, and RESTORE_FILES_DIR, RESTORE_SERVICES and RESTORE_GRANTS keep the rest out of the way. restore.sh reads
# the file store with GNU `stat -c`; on macOS a shim answers it.
#
# Usage: deploy/tests/restore-box.sh
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT=${RESTORE_SCRIPT:-$HERE/../restore.sh}
pass=0 fail=0
ok()   { echo "PASS: $1"; pass=$((pass + 1)); }
bad()  { echo "FAIL: $1"; fail=$((fail + 1)); }
contains() { case "$2" in *"$3"*) ok "$1" ;; *) bad "$1 (missing: $3)" ;; esac; }
absent()   { case "$2" in *"$3"*) bad "$1 (unexpectedly present: $3)" ;; *) ok "$1" ;; esac; }
before() { # <label> <log> <earlier> <later>
  local a b
  a=$(grep -n -F -- "$3" "$2" | head -1 | cut -d: -f1); b=$(grep -n -F -- "$4" "$2" | head -1 | cut -d: -f1)
  if [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; then ok "$1"; else bad "$1 (lines: [$3]=$a [$4]=$b)"; fi
}

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bin"
cat > "$WORK/bin/db" <<'STUB'
#!/usr/bin/env bash
echo "db $*" >> "$STUB_LOG"
case "$*" in
  *"pg_restore --data-only"*) tail -n +2 ;;
  *"FROM pg_extension"*) echo "${STUB_BOX_EXTS-}" ;;
  *"FROM pg_database"*) echo "${STUB_EXISTS:-1}" ;;
  *"pg_dump"*) printf 'PGDMP\001live' ;;
  *"pg_restore"*) cat > "$STUB_SWAPPED_IN" ;;
  *) : ;;
esac
STUB
cat > "$WORK/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "docker $*" >> "$STUB_LOG"
exit 0
STUB
chmod +x "$WORK/bin/db" "$WORK/bin/docker"
# GNU stat -c on a BSD stat.
if ! stat -c %u:%g / >/dev/null 2>&1; then
  printf '#!/bin/sh\nshift\nexec /usr/bin/stat -f "$(echo "$1" | sed "s/%%u/%u/;s/%%g/%g/")" "$2"\n' > "$WORK/bin/stat"
  chmod +x "$WORK/bin/stat"
fi

run_case() { # <name> [ENV=val ...]
  local name=$1 case_dir="$WORK/$1" h; shift
  local store="$case_dir/store"
  mkdir -p "$store" "$case_dir/backups/files/blobs" "$case_dir/stack"
  printf 'file of %s\n' "$name" > "$case_dir/f"
  h=$(sha256sum < "$case_dir/f"); h=${h%% *}
  mkdir -p "$case_dir/backups/files/blobs/${h:0:2}"
  mv "$case_dir/f" "$case_dir/backups/files/blobs/${h:0:2}/$h"
  {
    echo PGDMP
    echo 'COPY public.blob_refs (id, hash) FROM stdin;'; printf '1\t%s\n' "$h"; echo '\.'
    echo 'COPY public.versions (id, blob_hash) FROM stdin;'; printf '1\t%s\n' "$h"; echo '\.'
  } > "$case_dir/backups/library-20261201-010000.dump"
  LOG="$case_dir/calls.log"; : > "$LOG"; OUT="$case_dir/out.log"
  env -u LIBRARY_S3_BUCKET -u LIBRARY_FILES_REMOTE -u COMPOSE_FILE -u BOX_POSTGRES PATH="$WORK/bin:$PATH" STUB_LOG="$LOG" STUB_SWAPPED_IN="$case_dir/swapped-in" \
    COMPOSE_DIR="$case_dir/stack" BACKUP_DIR="$case_dir/backups" BACKUP_PASSPHRASE=0123456789abcdef \
    RESTORE_DB_EXEC="$WORK/bin/db" RESTORE_FILES_DIR="$store" RESTORE_SERVICES="" RESTORE_GRANTS="" \
    ${1+"$@"} bash "$SCRIPT" "$case_dir/backups/library-20261201-010000.dump" ${DRY:+--dry-run} > "$OUT" 2>&1
  RC=$?
}

# Its own database: unchanged. The owner drops and recreates over its own server.
run_case own
[ "$RC" -eq 0 ] && ok "own db: exit 0" || { bad "own db: rc=$RC"; sed -n 1,10p "$OUT"; }
L=$(cat "$LOG")
contains "own db: the owner drops and recreates through postgres" "$L" '-U library -d postgres -v ON_ERROR_STOP=1 -qc DROP DATABASE IF EXISTS "library" WITH (FORCE) -c CREATE DATABASE "library"'
contains "own db: plain owner pg_restore" "$L" "pg_restore -U library -d library --exit-on-error --no-owner --no-privileges"
absent "own db: no superuser step" "$L" "POSTGRES_USER"

# The box server.
DRY=1 run_case box_dry BOX_POSTGRES=foxden-postgres
[ "$RC" -eq 0 ] && ok "box, dry-run: exit 0" || bad "box, dry-run: rc=$RC"
contains "box, dry-run: names the server" "$(cat "$OUT")" "on the box server foxden-postgres"
run_case box BOX_POSTGRES=foxden-postgres STUB_BOX_EXTS=vector
[ "$RC" -eq 0 ] && ok "box: exit 0" || { bad "box: rc=$RC"; sed -n 1,10p "$OUT"; }
L=$(cat "$LOG")
contains "box: the superuser drops and recreates, the owner keeps it" "$L" 'CREATE DATABASE "library" OWNER "library"'
contains "box: the database is shut to PUBLIC" "$L" 'REVOKE CONNECT, TEMPORARY ON DATABASE "library" FROM PUBLIC'
contains "box: the owner may connect" "$L" 'GRANT CONNECT ON DATABASE "library" TO "library"'
contains "box: the saved extension is put back" "$L" "CREATE EXTENSION IF NOT EXISTS vector"
contains "box: the owner restores without the extension entries" "$L" "EXTENSION|COMMENT - EXTENSION"
absent "box: no plain owner pg_restore" "$L" "pg_restore -U library -d library --exit-on-error"
absent "box: nothing starts the server" "$L" "docker "
before "box: the live copy is taken before the drop" "$LOG" "pg_dump" "DROP DATABASE"
before "box: the drop is before the restore" "$LOG" "DROP DATABASE" "-L"
case "$(tr -d '\001' < "$WORK/box/swapped-in")" in PGDMP*) ok "box: pg_restore was fed the dump" ;; *) bad "box: pg_restore not fed the dump" ;; esac

# The overlay: with the server named, every file of COMPOSE_FILE (here from .env) is given to compose.
run_case box_compose BOX_POSTGRES=foxden-postgres
printf 'COMPOSE_FILE=docker-compose.deploy.yml:deploy/shared-db.compose.yml\n' > "$WORK/box_compose/stack/.env"
env -u COMPOSE_FILE PATH="$WORK/bin:$PATH" STUB_LOG="$LOG" COMPOSE_DIR="$WORK/box_compose/stack" BACKUP_DIR="$WORK/box_compose/backups" \
  BACKUP_PASSPHRASE=0123456789abcdef BOX_POSTGRES=foxden-postgres RESTORE_DB_EXEC="$WORK/bin/db" RESTORE_FILES_DIR="$WORK/box_compose/store" \
  bash "$SCRIPT" "$WORK/box_compose/backups/library-20261201-010000.dump" --dry-run > "$OUT" 2>&1
contains "box: the overlay is read from .env into compose's -f flags (migrate, start)" "$(cat "$OUT")" "docker compose -f $WORK/box_compose/stack/docker-compose.deploy.yml -f $WORK/box_compose/stack/deploy/shared-db.compose.yml run --rm --no-deps -T migrate"

echo "restore-box: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
