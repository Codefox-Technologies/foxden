#!/usr/bin/env bash
# Contract test for the off-site half of Fennec's backups: deploy/backup.sh's
# upload, deploy/restore-verify.sh's drill against the remote copy, and
# deploy/restore.sh fetching the uploads half that `foxden restore
# --from-remote` leaves behind. Self-contained like restore-contract.sh: a stub
# `docker` answers pg_dump / tar / pg_restore / psql, a stub `rclone` maps
# `remote:path` onto a local directory (the "bucket"), and gpg is real, so what
# lands off-site is real ciphertext.
#
# What it pins:
#   - both halves of a run reach the remote, as ciphertext only, and a run that
#     uploads pings the heartbeat and not the alert;
#   - a failed upload and an unset remote are both LOUD: alert fired, no
#     heartbeat, and the failed upload exits non-zero;
#   - what became of the copy is left in backups/.offsite-copy (the run's
#     stamp, ok or failed, rclone's last line), and a failed upload leaves the
#     dump it took on the box;
#   - a .env line copied from the old header (quoted, trailing comment) still
#     delivers the alert;
#   - restore-verify drills the NEWEST pair on the remote and its OK record
#     names the artifact, where it came from and every count; a remote it
#     cannot list, a download that fails and a sibling that is not there each
#     leave a `restore-verify: FAIL` record and fire the alert;
#   - restore.sh fetches a missing uploads sibling from the remote, and refuses
#     (exit 2, docker never called) when it cannot;
#   - a floor the box keeps in .env binds both the drill and the restore;
#   - with no passphrase named, all three scripts use the /etc/foxden default
#     (BACKUP_PASSPHRASE_DEFAULT points it into the test's own tree, and at
#     nothing in every other case, so the host's own file never leaks in).
#
# Usage: deploy/tests/offsite-contract.sh
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
BACKUP="$HERE/../backup.sh"
VERIFY="$HERE/../restore-verify.sh"
RESTORE="$HERE/../restore.sh"
pass=0 fail=0
ok()   { echo "PASS: $1"; pass=$((pass + 1)); }
bad()  { echo "FAIL: $1"; fail=$((fail + 1)); }
assert_eq()       { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got [$2], want [$3])"; fi; }
assert_contains() { case "$2" in *"$3"*) ok "$1" ;; *) bad "$1 (missing: $3)" ;; esac; }
assert_absent()   { case "$2" in *"$3"*) bad "$1 (unexpectedly present: $3)" ;; *) ok "$1" ;; esac; }

WORK=$(mktemp -d)
# gpg stays real at a cheap key stretch, as in restore-contract.sh: each of
# this test's ~79 calls cost 0.3 to 0.5 s of CPU at gpg's default count.
export GNUPGHOME="$WORK/gnupg"
mkdir -m 700 "$GNUPGHOME"
echo 's2k-count 65536' > "$GNUPGHOME/gpg.conf"
trap 'gpgconf --kill gpg-agent 2>/dev/null; [ -n "${KEEP:-}" ] && echo "kept $WORK" || rm -rf "$WORK"' EXIT

STUB="$WORK/bin"; mkdir -p "$STUB"
# One stub for all three scripts: backup.sh and restore.sh reach the stack
# through `docker compose`, restore-verify.sh runs its own throwaway container.
cat > "$STUB/docker" <<'STUBEOF'
#!/usr/bin/env bash
echo "docker $*" >> "$STUB_LOG"
case "$*" in
  *" pg_dump "*) printf 'PGDMP-live-crm-db'; exit 0 ;;
  # The backup reads the volume itself: on a box that runs the suite container there is no `app` to exec into.
  "run --rm -v codefox-crm_proposals-data:/app/uploads:ro alpine tar -cf - "*|*" --entrypoint sh app -c tar -cf - "*)
    tar -cf - -C "$STUB_UPLOADS" .; exit 0 ;;
  *" pg_restore "*) cat > "$STUB_RESTORED_DUMP"; exit 0 ;;
  *" --entrypoint sh app -c set -e; d="*) cat > "$STUB_RESTORED_TAR"; exit 0 ;;
  *" --entrypoint sh app -c find "*) echo 2; exit 0 ;;
  *"select 1"*|*"DROP DATABASE"*) exit 0 ;;
  *"information_schema.tables"*) echo 44; exit 0 ;;
  *"FROM schema_migrations"*)  echo 90; exit 0 ;;
  *"FROM users"*)              echo 5; exit 0 ;;
  *"FROM leads"*)              echo "${STUB_LEADS:-120}"; exit 0 ;;
  *"FROM deals"*)              echo 30; exit 0 ;;
  *"FROM contacts"*)           echo 200; exit 0 ;;
  *"has_table_privilege('fennec_app'"*) echo t; exit 0 ;;
  "volume inspect "*) exit "${STUB_NO_VOLUME:-0}" ;;
  "run -d "*|"rm -f "*|"volume "*|"ps -a "*) exit 0 ;;
  "compose "*" stop "*|"compose "*" up -d"*) exit 0 ;;
esac
echo "stub docker: unexpected call: $*" >&2
exit 99
STUBEOF
# `remote:path` is a directory under STUB_REMOTE_ROOT. A missing object copies
# nothing and exits 0, the way an S3-style remote (R2) answers, which is the
# case a script can only catch by looking for the file.
cat > "$STUB/rclone" <<'STUBEOF'
#!/usr/bin/env bash
echo "rclone $*" >> "$STUB_LOG"
path() { printf '%s/%s' "$STUB_REMOTE_ROOT" "${1#*:}"; }
denied() { echo "stub rclone: 403 Forbidden" >&2; exit 7; }
case "$1" in
  lsf)
    [ "${STUB_RCLONE_LSF_FAIL:-0}" = 1 ] && denied
    d=$(path "$2"); pat='*'; [ "${3:-}" = --include ] && pat=$4
    for f in "$d"/*; do
      [ -f "$f" ] || continue; f=${f##*/}
      # shellcheck disable=SC2254
      case "$f" in $pat) echo "$f" ;; esac
    done
    exit 0 ;;
  copy)
    case "$2" in
      *:*) # remote -> local; STUB_RCLONE_GET_FAIL=<substring> denies matching objects
        [ -n "${STUB_RCLONE_GET_FAIL:-}" ] && case "$2" in *"$STUB_RCLONE_GET_FAIL"*) denied ;; esac
        [ -f "$(path "$2")" ] && cp "$(path "$2")" "$3/"; exit 0 ;;
      *)   # local -> remote
        [ "${STUB_RCLONE_PUT_FAIL:-0}" = 1 ] && denied
        mkdir -p "$(path "$3")" && cp "$2" "$(path "$3")/"; exit $? ;;
    esac ;;
  delete) exit 0 ;;
esac
echo "stub rclone: unexpected call: $*" >&2; exit 99
STUBEOF
chmod +x "$STUB/docker" "$STUB/rclone"

PASS="stub-pass-$$"
REMOTE=r2:acme-fleet-backups/fennec
DOTENV=''
# One scenario = one fresh stack dir, remote, alert/heartbeat record and run.
# DOTENV is written as the stack's .env (@CASE@ -> the case dir); SEED names a
# function that fills the remote or the stack first.
run() { # <name> <script> [ENV=val ...] -- [args...]
  local name=$1 script=$2; shift 2
  CASE="$WORK/$name"; mkdir -p "$CASE/stack/backups" "$CASE/remote" "$CASE/uploads/nested"
  : > "$CASE/stack/docker-compose.deploy.yml"
  printf '%s\n' "${DOTENV//@CASE@/$CASE}" > "$CASE/stack/.env"
  printf 'proposal' > "$CASE/uploads/proposal.pdf"; printf 'agreement' > "$CASE/uploads/nested/agreement.pdf"
  LOG="$CASE/calls.log"; : > "$LOG"; : > "$CASE/alerts"; : > "$CASE/beats"
  [ -n "${SEED:-}" ] && "$SEED"
  local envs=()
  while [ $# -gt 0 ] && [ "$1" != "--" ]; do envs+=("$1"); shift; done
  [ "${1:-}" = "--" ] && shift
  OUT="$CASE/out.log"
  env PATH="$STUB:$PATH" STUB_LOG="$LOG" STUB_REMOTE_ROOT="$CASE/remote" STUB_UPLOADS="$CASE/uploads" \
      STUB_RESTORED_DUMP="$CASE/restored.dump" STUB_RESTORED_TAR="$CASE/restored.tar" \
      COMPOSE_DIR="$CASE/stack" PG_IMAGE=postgres:19-alpine BACKUP_PASSPHRASE="$PASS" BACKUP_RCLONE_REMOTE="$REMOTE" \
      BACKUP_PASSPHRASE_DEFAULT="$WORK/no-default.pass" \
      BACKUP_ALERT_CMD="echo \"\$BACKUP_ALERT_MSG\" >> '$CASE/alerts'" \
      BACKUP_HEARTBEAT_CMD="echo beat >> '$CASE/beats'" \
      "${envs[@]}" bash "$script" "$@" > "$OUT" 2>&1
  RC=$?
}
bucket() { printf '%s' "$CASE/remote/${REMOTE#*:}"; }
remote_files() { ls -1 "$(bucket)" 2>/dev/null; }
unseal() { printf '%s' "$PASS" | gpg --batch --quiet --passphrase-fd 0 --decrypt "$@" 2>/dev/null; }
seal() { # <plaintext file> <dest.gpg>
  printf '%s' "$PASS" | gpg --batch --quiet --yes --passphrase-fd 0 --cipher-algo AES256 --symmetric -o "$2" "$1"
}
seal_pair() { # <dir> <stamp> <dump text> <uploads dir>
  printf '%s' "$3" > "$WORK/seal.dump"; tar -cf "$WORK/seal.tar" -C "$4" .
  seal "$WORK/seal.dump" "$1/codefox_crm-$2.dump.gpg"
  seal "$WORK/seal.tar" "$1/codefox_crm-uploads-$2.tar.gpg"
}
# The remote as two nightly runs left it. The older run's uploads are empty, so
# a drill that paired the newest dump with the wrong sibling counts 0 files.
two_nights() {
  mkdir -p "$(bucket)" "$WORK/empty"
  seal_pair "$(bucket)" 20260906-011500 PGDMP-older "$WORK/empty"
  seal_pair "$(bucket)" 20260907-011500 PGDMP-newest "$CASE/uploads"
}
# The newest run's uploads half never reached the remote.
dump_only() { two_nights; rm -f "$(bucket)/$SIBLING"; }
NEWEST=codefox_crm-20260907-011500.dump.gpg
SIBLING=codefox_crm-uploads-20260907-011500.tar.gpg
# The old header's own example lines, trailing comments and all: an operator
# who copied them into .env must still get what they configured.
HEADER_REMOTE="BACKUP_RCLONE_REMOTE=$REMOTE             # run \`rclone config\` first"

# ---- backup.sh: the upload -------------------------------------------------
run up_ok "$BACKUP" --
assert_eq "upload: exit 0" "$RC" 0
assert_eq "upload: two objects on the remote" "$(remote_files | wc -l | tr -d ' ')" 2
assert_eq "upload: both of them .gpg" "$(remote_files | grep -c '\.gpg$')" 2
db=$(remote_files | grep -v uploads); files=$(remote_files | grep uploads)
[ -n "$db" ] && assert_eq "upload: the remote dump decrypts to the dump" "$(unseal "$(bucket)/$db")" "PGDMP-live-crm-db"
[ -n "$files" ] && { unseal -o "$CASE/up.tar" "$(bucket)/$files"; grep -q 'nested/agreement.pdf' <<<"$(tar -tf "$CASE/up.tar" 2>/dev/null)" && ok "upload: the remote uploads archive decrypts to the files" || bad "upload: the remote uploads archive is not the files"; }
assert_contains "upload: logs where it went" "$(cat "$OUT")" "off-site -> $REMOTE/"
assert_eq "upload: heartbeat sent" "$(cat "$CASE/beats")" "beat"
assert_eq "upload: no alert" "$(cat "$CASE/alerts")" ""
[ -z "$(ls "$CASE/stack/backups"/*.dump "$CASE/stack/backups"/*.tar 2>/dev/null)" ] && ok "upload: no plaintext left locally" || bad "upload: plaintext left locally"
# What became of the copy is left beside the backups, for `foxden backup`.
state="$CASE/stack/backups/.offsite-copy"
assert_eq "upload: the copy is recorded as made" "$(grep '^result=' "$state" 2>/dev/null)" "result=ok"
assert_eq "upload: recorded under this run's stamp" "codefox_crm-$(sed -n 's/^stamp=//p' "$state" 2>/dev/null).dump.gpg" "$db"

run up_fails "$BACKUP" STUB_RCLONE_PUT_FAIL=1 --
[ "$RC" -ne 0 ] && ok "upload fails: exit non-zero" || bad "upload fails: exit 0"
assert_contains "upload fails: alert fired" "$(cat "$CASE/alerts")" "backup FAILED"
assert_eq "upload fails: no heartbeat" "$(cat "$CASE/beats")" ""
assert_absent "upload fails: never logs ok" "$(cat "$OUT")" "backup: ok:"
state="$CASE/stack/backups/.offsite-copy"
assert_eq "upload fails: the copy is recorded as failed" "$(grep '^result=' "$state" 2>/dev/null)" "result=failed"
assert_eq "upload fails: with what rclone said last" "$(grep '^detail=' "$state" 2>/dev/null)" "detail=stub rclone: 403 Forbidden"
assert_contains "upload fails: rclone's words still reach the log" "$(cat "$OUT")" "stub rclone: 403 Forbidden"
assert_eq "upload fails: the dump taken stays on the box, sealed" "$(ls "$CASE/stack/backups" | grep -c '^codefox_crm-[0-9-]*\.dump\.gpg$')" 1
assert_eq "upload fails: recorded under that dump's stamp" "codefox_crm-$(sed -n 's/^stamp=//p' "$state" 2>/dev/null).dump.gpg" "$(ls "$CASE/stack/backups" | grep '\.dump\.gpg$')"

run up_unset "$BACKUP" BACKUP_RCLONE_REMOTE= --
assert_eq "no remote: exit 0 (the local copy is still taken)" "$RC" 0
assert_contains "no remote: alert says LOCAL ONLY" "$(cat "$CASE/alerts")" "LOCAL ONLY"
assert_eq "no remote: no heartbeat" "$(cat "$CASE/beats")" ""
assert_absent "no remote: rclone never called" "$(cat "$LOG")" "rclone"
[ ! -e "$CASE/stack/backups/.offsite-copy" ] && ok "no remote: no copy is recorded" || bad "no remote: a copy was recorded"

# `docker run -v` would make the missing volume and archive nothing.
run no_volume "$BACKUP" STUB_NO_VOLUME=1 --
[ "$RC" -ne 0 ] && ok "no volume: exit non-zero" || bad "no volume: exit 0"
assert_contains "no volume: names it" "$(cat "$OUT")" "no volume named codefox-crm_proposals-data"
assert_absent "no volume: never mounted" "$(cat "$LOG")" "docker run"
assert_eq "no volume: the database half still left the box" "$(remote_files | grep -c '\.dump\.gpg$')" 1

# The alert command comes from .env (the environment's is blank), written the
# way the header used to show it. The old loader kept the trailing comment and
# a dangling quote, and notify() swallowed the sh syntax error.
DOTENV="BACKUP_ALERT_CMD='echo \"\$BACKUP_ALERT_MSG\" >> @CASE@/alerts'   # run on failure (\$BACKUP_ALERT_MSG set)" \
  run up_header_env "$BACKUP" BACKUP_RCLONE_REMOTE= BACKUP_ALERT_CMD= --
assert_eq "commented .env alert line: exit 0" "$RC" 0
assert_contains "commented .env alert line: the alert still arrives" "$(cat "$CASE/alerts")" "LOCAL ONLY"

# ---- restore-verify.sh: the drill against the remote copy -----------------
# No argument, as cron runs it: with a remote set, the default is off-site.
# The remote itself comes from a commented .env line.
DOTENV=$HEADER_REMOTE SEED=two_nights run v_ok "$VERIFY" BACKUP_RCLONE_REMOTE= --
assert_eq "drill: exit 0" "$RC" 0
assert_eq "drill: restored the NEWEST remote dump, decrypted" "$(cat "$CASE/restored.dump" 2>/dev/null)" "PGDMP-newest"
assert_contains "drill: the OK record names artifact, origin and counts" "$(cat "$OUT")" \
  "restore-verify: OK: $NEWEST (off-site $REMOTE): 44 tables, 90 migrations applied, 5 users, 120 leads, 30 deals, 200 contacts, 2 uploaded files"
assert_contains "drill: pulled the sibling from the remote too" "$(cat "$OUT")" "pulled off-site $SIBLING"
assert_absent "drill: never touches the live stack (no docker compose)" "$(cat "$LOG")" "docker compose"
assert_contains "drill: throwaway container torn down with its volume" "$(cat "$LOG")" "docker rm -f -v cfcrm-verify-"
assert_eq "drill: no alert" "$(cat "$CASE/alerts")" ""

SEED=two_nights run v_list "$VERIFY" STUB_RCLONE_LSF_FAIL=1 --
assert_eq "remote cannot be listed: exit 1" "$RC" 1
assert_contains "remote cannot be listed: a FAIL record that says so" "$(cat "$OUT")" "restore-verify: FAIL: cannot list $REMOTE"
assert_absent "remote cannot be listed: not mistaken for an empty remote" "$(cat "$OUT")" "no off-site backup found"
assert_contains "remote cannot be listed: alert fired" "$(cat "$CASE/alerts")" "restore-verify FAILED"

SEED=two_nights run v_dl "$VERIFY" STUB_RCLONE_GET_FAIL=.dump.gpg --
assert_eq "dump download fails: exit 1" "$RC" 1
assert_contains "dump download fails: a FAIL record, not a silent death" "$(cat "$OUT")" "restore-verify: FAIL: download of $NEWEST from $REMOTE failed"
assert_contains "dump download fails: alert fired" "$(cat "$CASE/alerts")" "restore-verify FAILED"

SEED=two_nights run v_sib_dl "$VERIFY" STUB_RCLONE_GET_FAIL=codefox_crm-uploads- --
assert_eq "sibling download fails: exit 1" "$RC" 1
assert_contains "sibling download fails: named as a failed download" "$(cat "$OUT")" "restore-verify: FAIL: download of $SIBLING from $REMOTE failed"
assert_contains "sibling download fails: alert fired" "$(cat "$CASE/alerts")" "restore-verify FAILED"

SEED=dump_only run v_sib_gone "$VERIFY" --
assert_eq "sibling not on the remote: exit 1" "$RC" 1
assert_contains "sibling not on the remote: named as absent" "$(cat "$OUT")" "restore-verify: FAIL: no uploads archive for run 20260907-011500"
assert_contains "sibling not on the remote: alert fired" "$(cat "$CASE/alerts")" "restore-verify FAILED"

# The floor comes from .env: the cron line carries no environment and the
# deploy rewrites it, so .env is where a box keeps one.
DOTENV="MIN_LEADS=1" SEED=two_nights run v_floor "$VERIFY" STUB_LEADS=0 --
assert_eq "below a .env MIN_LEADS: exit 1" "$RC" 1
assert_contains "below a .env MIN_LEADS: a FAIL record naming the floor" "$(cat "$OUT")" "restore-verify: FAIL: leads has 0 rows (< 1)"

# ---- restore.sh: the uploads half of a dump pulled on its own -------------
# What `foxden restore --from-remote` leaves in backups/: the dump, alone. The
# remote (again from a commented .env line) holds the pair.
pulled_dump() { two_nights; cp "$(bucket)/$NEWEST" "$CASE/stack/backups/"; }
DOTENV=$HEADER_REMOTE SEED=pulled_dump run r_fetch "$RESTORE" BACKUP_RCLONE_REMOTE= -- "$WORK/r_fetch/stack/backups/$NEWEST"
assert_eq "restore of a lone dump: exit 0" "$RC" 0
assert_contains "restore of a lone dump: says it fetched the sibling" "$(cat "$OUT")" "fetched $SIBLING from $REMOTE"
[ -f "$CASE/stack/backups/$SIBLING" ] && ok "restore of a lone dump: the sibling now sits beside the dump" || bad "restore of a lone dump: no sibling beside the dump"
grep -q 'nested/agreement.pdf' <<<"$(tar -tf "$CASE/restored.tar" 2>/dev/null)" && ok "restore of a lone dump: the unpack was fed the remote's uploads" || bad "restore of a lone dump: the remote's uploads never reached the unpack"
assert_contains "restore of a lone dump: the OK line carries the business counts" "$(cat "$OUT")" "5 users, 120 leads, 30 deals, 200 contacts, 2 uploaded files"

lone_dump() { dump_only; cp "$(bucket)/$NEWEST" "$CASE/stack/backups/"; }
SEED=lone_dump run r_gone "$RESTORE" -- "$WORK/r_gone/stack/backups/$NEWEST"
assert_eq "sibling on neither side: refused (exit 2)" "$RC" 2
assert_contains "sibling on neither side: says what it tried" "$(cat "$OUT")" "fetching $SIBLING from $REMOTE failed"
assert_absent "sibling on neither side: docker never called" "$(cat "$LOG")" "docker "

SEED=pulled_dump run r_denied "$RESTORE" STUB_RCLONE_GET_FAIL=codefox_crm-uploads- -- "$WORK/r_denied/stack/backups/$NEWEST"
assert_eq "sibling fetch denied: refused (exit 2)" "$RC" 2
assert_absent "sibling fetch denied: docker never called" "$(cat "$LOG")" "docker "

DOTENV="MIN_LEADS=1" SEED=pulled_dump run r_floor "$RESTORE" STUB_LEADS=0 -- "$WORK/r_floor/stack/backups/$NEWEST"
assert_eq "restore below a .env MIN_LEADS: exit 1" "$RC" 1
assert_contains "restore below a .env MIN_LEADS: says which floor" "$(cat "$OUT")" "leads has 0 rows (< 1)"

# ---- the /etc/foxden passphrase default ------------------------------------
# A box that names no passphrase in .env but has /etc/foxden/fennec-backup.pass:
# all three scripts must use that file, or the drill and the restore cannot
# open what the backups wrote.
printf '%s' "$PASS" > "$WORK/default.pass"
NOPASS=(BACKUP_PASSPHRASE= BACKUP_PASSPHRASE_DEFAULT="$WORK/default.pass")
run up_default "$BACKUP" "${NOPASS[@]}" --
assert_eq "default passphrase: backup exit 0" "$RC" 0
db=$(remote_files | grep -v uploads)
[ -n "$db" ] && assert_eq "default passphrase: the backup is sealed with it" "$(unseal "$(bucket)/$db")" "PGDMP-live-crm-db"
SEED=two_nights run v_default "$VERIFY" "${NOPASS[@]}" --
assert_eq "default passphrase: the drill decrypts (exit 0)" "$RC" 0
SEED=pulled_dump run r_default "$RESTORE" "${NOPASS[@]}" -- "$WORK/r_default/stack/backups/$NEWEST"
assert_eq "default passphrase: the restore decrypts (exit 0)" "$RC" 0

echo
echo "== $pass passed, $fail failed =="
[ "$fail" -eq 0 ]
