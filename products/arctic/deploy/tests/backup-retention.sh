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
# Arctic is Postgres-only: it also pins that the database is dumped from its
# own container (or the box server), never the SQLite file an older box left,
# and that a stack with no running database is refused.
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
  printf 'STACK_NAME=codefox-recall\n%s\n' "${ENV_EXTRA-}" > "$tmp/stack/.env"
  env OUTDIR="$tmp/stack/backups" PATH="$tmp/bin:$PATH" STUB_LOG="$tmp/docker.log" \
    COMPOSE_DIR="$tmp/stack" BACKUP_DIR="$tmp/stack/backups" BACKUP_ALLOW_PLAINTEXT=1 \
    ${1+"$@"} bash "$SCRIPT" >"$tmp/out.log" 2>&1
  echo "$? $tmp"
}
count() { find "$1" -type f -name "$2" | wc -l | tr -d ' '; }

ON_PG="STUB_PG_RUNNING=1 STUB_PG_TABLES=t"
BOTH_VOLUMES="STUB_VOLUMES=codefox-recall_recall-data codefox-recall_arctic-pg"

# --- the regression itself -------------------------------------------------
# shellcheck disable=SC2086 # the case's assignments, split on purpose.
read -r rc tmp <<<"$(run_case ok $ON_PG "$BOTH_VOLUMES")"
kept=$(count "$tmp/stack/backups" 'recall-*.pgdump')
if [ "$rc" -eq 0 ] && [ "$kept" -eq 1 ]; then
  ok "an unencrypted run leaves its snapshot on disk"
else
  bad "unencrypted run: rc=$rc, artifacts kept=$kept (expected rc=0, kept=1)"
  sed -n '1,20p' "$tmp/out.log"
fi
grep -q "ok: recall-" "$tmp/out.log" \
  && ok "the run reports ok: for an artifact that exists" \
  || bad "expected an 'ok:' line naming the artifact"
rm -rf "$tmp"

rm -rf "$tmp"

# --- the property the shred was there to protect ---------------------------
# shellcheck disable=SC2086
read -r rc tmp <<<"$(run_case fail $ON_PG "$BOTH_VOLUMES")"
left=$(find "$tmp/stack/backups" -type f | wc -l | tr -d ' ')
if [ "$rc" -ne 0 ] && [ "$left" -eq 0 ]; then
  ok "a failed run leaves no plaintext behind"
else
  bad "failed run: rc=$rc, files left=$left (expected non-zero rc, 0 files)"
fi
rm -rf "$tmp"

# --- a box on Postgres: pg_dump, never the SQLite file an older box left -----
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
grep -q "sqlite3\|alpine" "$tmp/docker.log" && bad "Postgres box: reached for SQLite" || ok "Postgres box: never touched SQLite"
[ "$(count "$tmp/stack/backups" '*.part')" -eq 0 ] && ok "Postgres box: no .part left" || bad "Postgres box: .part left behind"
rm -rf "$tmp"

# --- the stack has a Postgres volume but db is down: refuse ----------------
# shellcheck disable=SC2086
read -r rc tmp <<<"$(run_case ok "$BOTH_VOLUMES")"
if [ "$rc" -ne 0 ] && [ "$(find "$tmp/stack/backups" -type f | wc -l | tr -d ' ')" -eq 0 ]; then
  ok "db down: refused, nothing written"
else
  bad "db down: rc=$rc, files: $(ls "$tmp/stack/backups" | tr '\n' ' ')"
fi
grep -q "is not running: refusing to record a backup" "$tmp/out.log" && ok "db down: says why" || bad "db down: no reason"
rm -rf "$tmp"

# --- no db and no Postgres volume: nothing to back up (an old SQLite-only box) --
# shellcheck disable=SC2086
read -r rc tmp <<<"$(run_case ok STUB_VOLUMES=codefox-recall_recall-data)"
if [ "$rc" -ne 0 ] && [ "$(find "$tmp/stack/backups" -type f | wc -l | tr -d ' ')" -eq 0 ]; then
  ok "no database at all: refused, nothing written"
else
  bad "no database at all: rc=$rc, files: $(ls "$tmp/stack/backups" | tr '\n' ' ')"
fi
grep -q "nothing to back up" "$tmp/out.log" && ok "no database at all: says why" || bad "no database at all: no reason"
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

# --- on the box's one Postgres (BOX_POSTGRES, read from the stack's .env) ----
# The box server is found by name, the dump is taken from it, and the stack's own db service and volumes are never asked.
ENV_EXTRA='BOX_POSTGRES=foxden-postgres'
# shellcheck disable=SC2086
read -r rc tmp <<<"$(run_case ok $ON_PG)"
if [ "$rc" -eq 0 ] && [ "$(count "$tmp/stack/backups" 'recall-*.pgdump')" -eq 1 ] && [ "$(count "$tmp/stack/backups" 'recall-*.db*')" -eq 0 ]; then
  ok "box server: one recall-<stamp>.pgdump and no SQLite snapshot"
else
  bad "box server: rc=$rc, files: $(ls "$tmp/stack/backups" | tr '\n' ' ')"; sed -n '1,20p' "$tmp/out.log"
fi
grep -qF 'name=^/foxden-postgres$' "$tmp/docker.log" && ok "box server: found by name, from .env" || bad "box server: not looked up by name"
grep -q "com.docker.compose.service=db" "$tmp/docker.log" && bad "box server: asked about the own db service" || ok "box server: the own db service is not asked about"
grep -q "exec pgcid pg_dump -U arctic -Fc arctic" "$tmp/docker.log" && ok "box server: pg_dump -Fc as the owner" || bad "box server: pg_dump argv"
rm -rf "$tmp"
# The server is down: refused with its name, even though the old own-db volume is still there.
# shellcheck disable=SC2086
read -r rc tmp <<<"$(run_case ok "$BOTH_VOLUMES")"
if [ "$rc" -ne 0 ] && [ "$(find "$tmp/stack/backups" -type f | wc -l | tr -d ' ')" -eq 0 ]; then
  ok "box server down: refused, nothing written"
else
  bad "box server down: rc=$rc, files: $(ls "$tmp/stack/backups" | tr '\n' ' ')"
fi
grep -q "BOX_POSTGRES=foxden-postgres is not running" "$tmp/out.log" && ok "box server down: names the server" || bad "box server down: no reason"
rm -rf "$tmp"
ENV_EXTRA=

echo
echo "== $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
