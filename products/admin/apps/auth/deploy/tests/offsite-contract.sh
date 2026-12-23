#!/usr/bin/env bash
# Contract test for the off-site half of Admin's backups: deploy/backup.sh's
# upload and deploy/restore-verify.sh's drill against the remote copy.
# Self-contained like restore-contract.sh: a stub `docker` answers pg_dump /
# pg_restore / psql, a stub `rclone` maps `remote:path` onto a local directory
# (the "bucket"), and gpg is real, so what lands off-site is real ciphertext.
#
# What it pins:
#   - only ciphertext ever reaches the remote, and a run that uploads pings the
#     heartbeat and not the alert;
#   - an unset remote and a failed upload are both LOUD: alert fired, no
#     heartbeat, and the failed upload names itself and exits non-zero;
#   - restore-verify --offsite drills the NEWEST remote object, in a throwaway
#     container (never `docker compose`, i.e. never the live stack), checks
#     identities, orgs, live app_grants and the signing keyring, and leaves a
#     `restore-verify: OK|FAIL` record line; every failure fires the alert.
#
# Usage: deploy/tests/offsite-contract.sh
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
BACKUP="$HERE/../backup.sh"
VERIFY="$HERE/../restore-verify.sh"
pass=0 fail=0
ok()   { echo "PASS: $1"; pass=$((pass + 1)); }
bad()  { echo "FAIL: $1"; fail=$((fail + 1)); }
assert_eq()       { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got [$2], want [$3])"; fi; }
assert_contains() { case "$2" in *"$3"*) ok "$1" ;; *) bad "$1 (missing: $3)" ;; esac; }
assert_absent()   { case "$2" in *"$3"*) bad "$1 (unexpectedly present: $3)" ;; *) ok "$1" ;; esac; }

WORK=$(mktemp -d)
trap '[ -n "${KEEP:-}" ] && echo "kept $WORK" || rm -rf "$WORK"' EXIT

STUB="$WORK/bin"; mkdir -p "$STUB"
cat > "$STUB/docker" <<'STUBEOF'
#!/usr/bin/env bash
echo "docker $*" >> "$STUB_LOG"
case "$*" in
  *" exec -T db pg_dump "*) printf 'PGDMP-live-identity-db'; exit 0 ;;
  "run -d "*) exit 0 ;;
  "rm -f "*|"volume "*|"ps -a "*) exit 0 ;;
  "exec -i "*" pg_restore "*) cat > "$STUB_RESTORED_DUMP"; exit 0 ;;
  "exec "*"select 1"*) exit 0 ;;
  "exec "*"information_schema.tables"*) echo 28; exit 0 ;;
  "exec "*"FROM schema_migrations"*)  echo 21; exit 0 ;;
  "exec "*"FROM orgs"*)               echo 1; exit 0 ;;
  "exec "*"FROM identities"*)         echo 6; exit 0 ;;
  "exec "*"FROM signing_keys"*)       echo 2; exit 0 ;;
  "exec "*"FROM app_grants"*)         echo "${STUB_GRANTS:-9}"; exit 0 ;;
esac
echo "stub docker: unexpected call: $*" >&2
exit 99
STUBEOF
cat > "$STUB/rclone" <<'STUBEOF'
#!/usr/bin/env bash
echo "rclone $*" >> "$STUB_LOG"
path() { printf '%s/%s' "$STUB_REMOTE_ROOT" "${1#*:}"; }
case "$1" in
  lsf)    d=$(path "$2"); [ -d "$d" ] && (cd "$d" && ls -1 codefox_auth-*.dump.gpg 2>/dev/null); exit 0 ;;
  copy)   [ "${STUB_RCLONE_COPY_FAIL:-0}" = 1 ] && { echo "stub rclone: 403" >&2; exit 7; }
          case "$2" in
            *:*) cp "$(path "$2")" "$3/" ;;                         # remote -> local
            *)   mkdir -p "$(path "$3")" && cp "$2" "$(path "$3")/" ;; # local -> remote
          esac; exit $? ;;
  delete) exit 0 ;;
esac
echo "stub rclone: unexpected call: $*" >&2; exit 99
STUBEOF
chmod +x "$STUB/docker" "$STUB/rclone"

PASS="stub-pass-$$"
# One scenario = one fresh stack dir, remote, alert/heartbeat record and run.
run() { # <name> <script> [ENV=val ...] -- [args...]
  local name=$1 script=$2; shift 2
  CASE="$WORK/$name"; mkdir -p "$CASE/stack/backups" "$CASE/remote"
  : > "$CASE/stack/docker-compose.deploy.yml"
  LOG="$CASE/calls.log"; : > "$LOG"; : > "$CASE/alerts"; : > "$CASE/beats"
  [ -n "${SEED:-}" ] && "$SEED"   # SEED=<fn> run ...: fill the remote first
  local envs=()
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done
  [ "${1:-}" = "--" ] && shift
  OUT="$CASE/out.log"
  env PATH="$STUB:$PATH" STUB_LOG="$LOG" STUB_REMOTE_ROOT="$CASE/remote" \
      STUB_RESTORED_DUMP="$CASE/restored.dump" COMPOSE_DIR="$CASE/stack" PG_IMAGE=postgres:19-alpine \
      BACKUP_PASSPHRASE="$PASS" BACKUP_RCLONE_REMOTE=r2:bucket/admin \
      BACKUP_ALERT_CMD="echo \"\$BACKUP_ALERT_MSG\" >> '$CASE/alerts'" \
      BACKUP_HEARTBEAT_CMD="echo beat >> '$CASE/beats'" \
      "${envs[@]}" bash "$script" "$@" > "$OUT" 2>&1
  RC=$?
}
remote_files() { ls -1 "$CASE/remote/bucket/admin" 2>/dev/null; }
seal() { # <plaintext> <dest.gpg>
  printf '%s' "$1" > "$WORK/seal.tmp"
  printf '%s' "$PASS" | gpg --batch --quiet --yes --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$2" "$WORK/seal.tmp"
}

# ---- backup.sh: the upload ---------------------------------------------------
run up_ok "$BACKUP" --
assert_eq "upload: exit 0" "$RC" 0
up=$(remote_files)
case "$up" in codefox_auth-*.dump.gpg) ok "upload: one encrypted artifact on the remote" ;; *) bad "upload: remote holds [$up]" ;; esac
if [ -n "$up" ]; then
  got=$(printf '%s' "$PASS" | gpg --batch --quiet --passphrase-fd 0 --decrypt "$CASE/remote/bucket/admin/$up" 2>/dev/null)
  assert_eq "upload: the remote copy decrypts to the dump" "$got" "PGDMP-live-identity-db"
fi
assert_contains "upload: logs where it went" "$(cat "$OUT")" "off-site -> r2:bucket/admin/"
assert_eq "upload: heartbeat sent" "$(cat "$CASE/beats")" "beat"
assert_eq "upload: no alert" "$(cat "$CASE/alerts")" ""
[ -z "$(ls "$CASE/stack/backups"/*.dump 2>/dev/null)" ] && ok "upload: no plaintext left locally" || bad "upload: plaintext left locally"

run up_fails "$BACKUP" STUB_RCLONE_COPY_FAIL=1 --
assert_eq "upload fails: exit 1" "$RC" 1
assert_contains "upload fails: names the off-site step" "$(cat "$OUT")" "off-site upload of codefox_auth-"
assert_contains "upload fails: says it is on this box only" "$(cat "$OUT")" "ONLY on this box"
assert_contains "upload fails: alert fired" "$(cat "$CASE/alerts")" "backup FAILED"
assert_eq "upload fails: no heartbeat" "$(cat "$CASE/beats")" ""
assert_absent "upload fails: never logs ok" "$(cat "$OUT")" "backup: ok:"

run up_unset "$BACKUP" BACKUP_RCLONE_REMOTE= --
assert_eq "no remote: exit 0 (the local copy is still taken)" "$RC" 0
assert_contains "no remote: alert says LOCAL ONLY" "$(cat "$CASE/alerts")" "LOCAL ONLY"
assert_eq "no remote: no heartbeat" "$(cat "$CASE/beats")" ""

run up_plain "$BACKUP" BACKUP_PASSPHRASE= BACKUP_ALLOW_PLAINTEXT=1 --
assert_eq "plaintext run: exit 0" "$RC" 0
assert_eq "plaintext run: nothing uploaded" "$(remote_files)" ""
assert_absent "plaintext run: rclone copy never called" "$(cat "$LOG")" "rclone copy"

run up_nopass "$BACKUP" BACKUP_PASSPHRASE= --
assert_eq "no passphrase: exit 1" "$RC" 1
assert_contains "no passphrase: alert fired" "$(cat "$CASE/alerts")" "backup FAILED"

# ---- restore-verify.sh --offsite: the drill against the remote copy ----------
drill_remote() { # two objects; the newer must win
  mkdir -p "$CASE/remote/bucket/admin"
  seal 'PGDMP-older' "$CASE/remote/bucket/admin/codefox_auth-20260906-013000.dump.gpg"
  seal 'PGDMP-newest' "$CASE/remote/bucket/admin/codefox_auth-20260907-013000.dump.gpg"
}
SEED=drill_remote run v_ok "$VERIFY" -- --offsite
assert_eq "drill: exit 0" "$RC" 0
assert_eq "drill: restored the NEWEST remote object, decrypted" "$(cat "$CASE/restored.dump")" "PGDMP-newest"
assert_contains "drill: the OK record names artifact, origin and counts" "$(cat "$OUT")" \
  "restore-verify: OK: codefox_auth-20260907-013000.dump.gpg (off-site r2:bucket/admin): 28 tables, 21 migrations applied, 1 orgs, 6 identities, 9 live app grants, 2 signing keys"
assert_absent "drill: never touches the live stack (no docker compose)" "$(cat "$LOG")" "docker compose"
assert_contains "drill: throwaway container torn down with its volume" "$(cat "$LOG")" "docker rm -f -v cfauth-verify-"
assert_eq "drill: no alert" "$(cat "$CASE/alerts")" ""

SEED=drill_remote run v_grants "$VERIFY" STUB_GRANTS=0 -- --offsite
assert_eq "no live grants: exit 1" "$RC" 1
assert_contains "no live grants: FAIL record says why" "$(cat "$OUT")" "restore-verify: FAIL: app_grants has 0 rows (< 1): nobody in a restore of this could sign in to any product"
assert_contains "no live grants: alert fired" "$(cat "$CASE/alerts")" "restore-verify FAILED"

SEED=drill_remote run v_wrongpass "$VERIFY" BACKUP_PASSPHRASE=not-the-one -- --offsite
assert_eq "wrong passphrase: exit 1" "$RC" 1
assert_contains "wrong passphrase: FAIL record" "$(cat "$OUT")" "restore-verify: FAIL: decryption failed"
assert_contains "wrong passphrase: alert fired" "$(cat "$CASE/alerts")" "restore-verify FAILED"

run v_empty "$VERIFY" -- --offsite
assert_eq "empty remote: exit 1" "$RC" 1
assert_contains "empty remote: FAIL record" "$(cat "$OUT")" "restore-verify: FAIL: no off-site backup found"
assert_contains "empty remote: alert fired" "$(cat "$CASE/alerts")" "restore-verify FAILED"

SEED=drill_remote run v_dl "$VERIFY" STUB_RCLONE_COPY_FAIL=1 -- --offsite
assert_eq "download fails: exit 1" "$RC" 1
assert_contains "download fails: a FAIL record, not a silent death" "$(cat "$OUT")" "restore-verify: FAIL: download of codefox_auth-20260907-013000.dump.gpg"
assert_contains "download fails: alert fired" "$(cat "$CASE/alerts")" "restore-verify FAILED"

echo
echo "== $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
