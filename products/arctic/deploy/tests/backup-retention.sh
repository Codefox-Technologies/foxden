#!/usr/bin/env bash
# Contract test for deploy/backup.sh's ONE non-negotiable property:
# a successful run leaves an artifact on disk.
#
# It did not, for five days. With no BACKUP_PASSPHRASE the snapshot IS the
# artifact, but the EXIT trap shredded every path in `plaintexts` on success as
# well as on failure — so the script logged `ok:` and left an empty directory.
# codefox-recall, acme-arctic and codefox-auth all had zero retained backups on
# 28 Aug 2026 while reporting healthy nightly runs. The encrypted stacks were
# unaffected (encrypt() replaces the plaintext with a .gpg it does not
# register), which is why it survived review: the boxes anyone checked had
# backups.
#
# Since Arctic moved to Postgres it also pins which store gets backed up: the
# Postgres database once the box runs on it, the SQLite file only while the
# app still does, and never the SQLite file left frozen beside a moved box.
#
# Runs with no docker daemon: a stub `docker` on PATH answers the way the real
# containers would. Usage: deploy/tests/backup-retention.sh
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
SCRIPT="$HERE/../backup.sh"
pass=0 fail=0
ok()   { echo "PASS: $1"; pass=$((pass + 1)); }
bad()  { echo "FAIL: $1"; fail=$((fail + 1)); }

# A stub docker that answers the way the real daemon and containers would.
# Which store the box is on is set per case:
#   STUB_PG_RUNNING=1   a running `db` container (docker ps answers with an id)
#   STUB_PG_TABLES=t|f  whether Postgres holds Arctic's tables
#   STUB_VOLUMES="..."  the volumes `docker volume inspect` finds
#   STUB_SQLITE_FILE=1  recall.db exists in the recall-data volume
# The SQLite snapshot's filename is only knowable from the argv, because the
# script stamps it at run time — so it is lifted back out of the `sh -c` body.
make_stub_dir() {
  local dir=$1 mode=$2
  mkdir -p "$dir"
  cat > "$dir/docker" <<STUB
#!/usr/bin/env bash
echo "docker \$*" >> "\$STUB_LOG"
[ "$mode" = fail ] && exit 1
case "\$*" in
  "ps "*) [ "\${STUB_PG_RUNNING:-0}" = 1 ] && echo pgcid; exit 0 ;;
  "volume inspect "*)
    for v in \${STUB_VOLUMES:-}; do [ "\$v" = "\$3" ] && exit 0; done
    exit 1 ;;
  "exec -i pgcid psql "*) echo "\${STUB_PG_TABLES:-t}"; exit 0 ;;
  "exec pgcid pg_dump "*)
    [ "\${STUB_PG_DUMP:-ok}" = empty ] && exit 0
    printf 'PGDMP\001stub-custom-format'; exit 0 ;;
  "exec -i pgcid pg_restore -l"*)
    cat >/dev/null
    printf ';\n; Archive created by a stub\n4000; 0 16390 TABLE DATA public meetings arctic\n4001; 0 16400 TABLE DATA public users arctic\n'
    exit 0 ;;
  "run "*" test -f "*) [ "\${STUB_SQLITE_FILE:-0}" = 1 ]; exit ;;
  "run "*)
    out=""
    for a in "\$@"; do
      case "\$a" in *"/out/recall-"*) out=\$(printf '%s' "\$a" | grep -o "recall-[0-9]\{8\}-[0-9]\{6\}\.db" | head -1);; esac
    done
    [ -n "\$out" ] || exit 1
    # 'SQLite format 3\\0' is what the script's sanity gate greps for.
    printf 'SQLite format 3\\000padding-so-the-file-is-not-empty' > "\$OUTDIR/\$out"
    exit 0 ;;
esac
echo "stub docker: unexpected call: \$*" >&2
exit 99
STUB
  chmod +x "$dir/docker"
  # The script shreds with `shred -u ... || rm -f`; keep the real semantics but
  # make sure a missing shred (macOS) does not mask the behaviour under test.
  cat > "$dir/shred" <<'STUB'
#!/usr/bin/env bash
for a in "$@"; do [ -f "$a" ] && rm -f "$a"; done
exit 0
STUB
  chmod +x "$dir/shred"
}

# run_case <mode> [ENV=val ...] — prints "<rc> <tmpdir>". Unencrypted on
# purpose (BACKUP_ALLOW_PLAINTEXT=1): the plaintext IS the artifact then,
# which is the case the regression below is about.
run_case() {
  local mode=$1 tmp
  shift
  tmp=$(mktemp -d)
  make_stub_dir "$tmp/bin" "$mode"
  mkdir -p "$tmp/stack" "$tmp/stack/backups"
  printf 'STACK_NAME=codefox-recall\n' > "$tmp/stack/.env"
  env OUTDIR="$tmp/stack/backups" PATH="$tmp/bin:$PATH" STUB_LOG="$tmp/docker.log" \
    COMPOSE_DIR="$tmp/stack" BACKUP_DIR="$tmp/stack/backups" BACKUP_ALLOW_PLAINTEXT=1 \
    ${1+"$@"} bash "$SCRIPT" >"$tmp/out.log" 2>&1
  echo "$? $tmp"
}
count() { find "$1" -type f -name "$2" | wc -l | tr -d ' '; }

PRE_CUTOVER="STUB_VOLUMES=codefox-recall_recall-data STUB_SQLITE_FILE=1"
ON_PG="STUB_PG_RUNNING=1 STUB_PG_TABLES=t STUB_SQLITE_FILE=1"
BOTH_VOLUMES="STUB_VOLUMES=codefox-recall_recall-data codefox-recall_arctic-pg"

# --- the regression itself -------------------------------------------------
# shellcheck disable=SC2086 # the case's assignments, split on purpose.
read -r rc tmp <<<"$(run_case ok $PRE_CUTOVER)"
kept=$(count "$tmp/stack/backups" 'recall-*.db')
if [ "$rc" -eq 0 ] && [ "$kept" -eq 1 ]; then
  ok "an unencrypted run leaves its snapshot on disk"
else
  bad "unencrypted run: rc=$rc, artifacts kept=$kept (expected rc=0, kept=1)"
  sed -n '1,20p' "$tmp/out.log"
fi
grep -q "ok: recall-" "$tmp/out.log" \
  && ok "the run reports ok: for an artifact that exists" \
  || bad "expected an 'ok:' line naming the artifact"
# --- a box that has not moved to Postgres: the SQLite snapshot, as before ---
grep -q "store: SQLite (no db container or codefox-recall_arctic-pg volume yet" "$tmp/out.log" \
  && ok "pre-Postgres box: says it took the SQLite snapshot, and why" \
  || bad "pre-Postgres box: expected the SQLite store line"
grep -q "pg_dump" "$tmp/docker.log" && bad "pre-Postgres box: pg_dump was run" || ok "pre-Postgres box: no pg_dump"
rm -rf "$tmp"

# --- the property the shred was there to protect ---------------------------
# shellcheck disable=SC2086
read -r rc tmp <<<"$(run_case fail $PRE_CUTOVER)"
left=$(find "$tmp/stack/backups" -type f | wc -l | tr -d ' ')
if [ "$rc" -ne 0 ] && [ "$left" -eq 0 ]; then
  ok "a failed run leaves no plaintext behind"
else
  bad "failed run: rc=$rc, files left=$left (expected non-zero rc, 0 files)"
fi
rm -rf "$tmp"

# --- a box on Postgres: pg_dump, never the frozen SQLite file ---------------
# shellcheck disable=SC2086
read -r rc tmp <<<"$(run_case ok $ON_PG "$BOTH_VOLUMES")"
if [ "$rc" -eq 0 ] && [ "$(count "$tmp/stack/backups" 'recall-*.pgdump')" -eq 1 ] && [ "$(count "$tmp/stack/backups" 'recall-*.db*')" -eq 0 ]; then
  ok "Postgres box: one recall-<stamp>.pgdump and no SQLite snapshot"
else
  bad "Postgres box: rc=$rc, files: $(ls "$tmp/stack/backups" | tr '\n' ' ')"; sed -n '1,20p' "$tmp/out.log"
fi
grep -q "store: Postgres" "$tmp/out.log" && ok "Postgres box: says which store" || bad "Postgres box: no store line"
grep -q "exec pgcid pg_dump -U arctic -Fc arctic" "$tmp/docker.log" && ok "Postgres box: pg_dump -Fc of arctic, inside db" || bad "Postgres box: pg_dump argv"
grep -q "pg_restore -l" "$tmp/docker.log" && ok "Postgres box: the table of contents was read back" || bad "Postgres box: pg_restore -l not run"
grep -q "sqlite3\|test -f" "$tmp/docker.log" && bad "Postgres box: looked at the SQLite file" || ok "Postgres box: never touched the SQLite file"
[ "$(count "$tmp/stack/backups" '*.part')" -eq 0 ] && ok "Postgres box: no .part left" || bad "Postgres box: .part left behind"
rm -rf "$tmp"

# --- a move that rolled back: db runs but is empty, the app is on the file --
# shellcheck disable=SC2086
read -r rc tmp <<<"$(run_case ok STUB_PG_RUNNING=1 STUB_PG_TABLES=f "$BOTH_VOLUMES" STUB_SQLITE_FILE=1)"
if [ "$rc" -eq 0 ] && [ "$(count "$tmp/stack/backups" 'recall-*.db')" -eq 1 ]; then
  ok "rolled-back move: the SQLite file the app still runs on is what gets backed up"
else
  bad "rolled-back move: rc=$rc, files: $(ls "$tmp/stack/backups" | tr '\n' ' ')"
fi
grep -q "holds no Arctic tables" "$tmp/out.log" && ok "rolled-back move: says why" || bad "rolled-back move: no reason logged"
rm -rf "$tmp"

# --- moved, but db is down: refuse rather than back up the frozen file ------
# shellcheck disable=SC2086
read -r rc tmp <<<"$(run_case ok "$BOTH_VOLUMES" STUB_SQLITE_FILE=1)"
if [ "$rc" -ne 0 ] && [ "$(find "$tmp/stack/backups" -type f | wc -l | tr -d ' ')" -eq 0 ]; then
  ok "db down on a moved box: refused, nothing written"
else
  bad "db down on a moved box: rc=$rc, files: $(ls "$tmp/stack/backups" | tr '\n' ' ')"
fi
grep -q "refusing to back that up" "$tmp/out.log" && ok "db down on a moved box: says why" || bad "db down on a moved box: no reason"
rm -rf "$tmp"

# --- a dump that fails its gate leaves nothing behind ------------------------
# shellcheck disable=SC2086
read -r rc tmp <<<"$(run_case ok $ON_PG "$BOTH_VOLUMES" STUB_PG_DUMP=empty)"
if [ "$rc" -ne 0 ] && [ "$(find "$tmp/stack/backups" -type f | wc -l | tr -d ' ')" -eq 0 ]; then
  ok "empty pg_dump: refused, no plaintext or .part left"
else
  bad "empty pg_dump: rc=$rc, files: $(ls "$tmp/stack/backups" | tr '\n' ' ')"
fi
rm -rf "$tmp"

echo
echo "== $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
