#!/usr/bin/env bash
# deploy/restore.sh leaves every path in the file store to the store's owner, the user the app runs as, both when
# the backup holds files and when it holds none. On the test server (26 Nov 2026) a restore run as root made
# /data/files/staging root's alone (umask 077), and every upload after it was refused.
#
# No docker and no database: the database half is a stub (RESTORE_DB_EXEC) that hands restore.sh the dump's
# manifest. As root it hands the store to a user that is not root (10480, the image's `library`) and reads the real
# owners back; as anyone else it cannot give a file away, so a stub `chown` records what restore.sh asked for.
# GNU stat and sha256sum, as on every box: skipped elsewhere (macOS).
#
# Usage: deploy/tests/restore-owner.sh
set -uo pipefail

if [ "$(uname -s)" != Linux ]; then
  echo "SKIP: restore.sh needs GNU stat and sha256sum (Linux); this is $(uname -s)"
  exit 0
fi

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT=${RESTORE_SCRIPT:-$HERE/../restore.sh}
APP_OWNER=10480:10480
pass=0 fail=0
ok()  { echo "PASS: $1"; pass=$((pass + 1)); }
bad() { echo "FAIL: $1"; fail=$((fail + 1)); }
check() { local label=$1; shift; if "$@"; then ok "$label"; else bad "$label"; fi; }

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bin"
cat > "$WORK/bin/db" <<'EOF'
#!/usr/bin/env bash
# The database half: the dump's manifest out of it, and no live database to copy aside.
case "$*" in
  *"pg_restore --data-only"*) tail -n +2 ;;
  *"pg_restore -U"*) cat > /dev/null ;;
  *) : ;;
esac
EOF
cat > "$WORK/bin/chown" <<'EOF'
#!/usr/bin/env bash
echo "chown $*" >> "$CHOWN_LOG"
EOF
chmod +x "$WORK/bin/db" "$WORK/bin/chown"

# <label> <how many files the backup holds>
run_case() {
  local label=$1 n=$2 case_dir="$WORK/$1" store i h rows=""
  store="$case_dir/store"
  mkdir -p "$store" "$case_dir/backups/files/blobs" "$case_dir/stack"
  for i in $(seq 1 "$n"); do
    printf 'file %s of %s\n' "$i" "$label" > "$case_dir/f"
    h=$(sha256sum < "$case_dir/f"); h=${h%% *}
    mkdir -p "$case_dir/backups/files/blobs/${h:0:2}"
    mv "$case_dir/f" "$case_dir/backups/files/blobs/${h:0:2}/$h"
    rows+="$i"$'\t'"$h"$'\n'
  done
  {
    echo PGDMP
    echo 'COPY public.blob_refs (id, hash) FROM stdin;'; printf '%s' "$rows"; echo '\.'
    echo 'COPY public.versions (id, blob_hash) FROM stdin;'; printf '%s' "$rows"; echo '\.'
  } > "$case_dir/backups/library-20261126-010000.dump"

  local path=$PATH
  if [ "$(id -u)" = 0 ]; then chown "$APP_OWNER" "$store"; else path="$WORK/bin:$PATH"; fi
  : > "$WORK/chown.log"
  local out rc=0 stray
  out=$(env -u LIBRARY_S3_BUCKET -u LIBRARY_FILES_REMOTE PATH="$path" CHOWN_LOG="$WORK/chown.log" \
    COMPOSE_DIR="$case_dir/stack" BACKUP_DIR="$case_dir/backups" BACKUP_PASSPHRASE=0123456789abcdef \
    RESTORE_DB_EXEC="$WORK/bin/db" RESTORE_FILES_DIR="$store" RESTORE_SERVICES="" RESTORE_GRANTS="" \
    bash "$SCRIPT" "$case_dir/backups/library-20261126-010000.dump" 2>&1) || rc=$?
  if [ "$rc" -eq 0 ]; then ok "$label: the restore completes"; else bad "$label: rc=$rc: $out"; return; fi

  check "$label: $n file(s) in the store" [ "$(find "$store/blobs" -type f | wc -l)" -eq "$n" ]
  check "$label: staging and blobs are there" test -d "$store/staging" -a -d "$store/blobs"
  if [ "$(id -u)" = 0 ]; then
    stray=$(find "$store" ! -user "${APP_OWNER%%:*}" -o ! -group "${APP_OWNER##*:}")
    check "$label: every path belongs to the app's user (not: ${stray:-none})" [ -z "$stray" ]
  else
    # Not root: what it asked for is the whole store, given to the store's owner.
    check "$label: the whole store is handed to its owner" grep -qxF "chown -R $(stat -c %u:%g "$store") $store" "$WORK/chown.log"
  fi
  stray=$(find "$store" -type d ! -perm -u=rwx)
  check "$label: its owner can write every folder (not: ${stray:-none})" [ -z "$stray" ]
}

run_case with-files 2
run_case no-files 0

echo "restore-owner: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
