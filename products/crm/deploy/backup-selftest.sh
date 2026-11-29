#!/usr/bin/env bash
# Local end-to-end proof of the backup + restore-verify mechanism. Uses throwaway
# Postgres containers and an on-disk rclone remote only — never touches any real
# database or cloud account. Run it before trusting the scripts on the box, or in CI.
#
#   ./deploy/backup-selftest.sh
#
# Covers: (1) happy path dump+uploads->encrypt->restore-verify; (2) wrong
# passphrase fails; (3) a TRUNCATED dump fails (the false-green the review
# reproduced); (4) the MIN_TABLES completeness floor fails a too-small restore;
# (5) the off-site path round-trips (upload -> prune -> pull -> restore);
# (6) a MISSING uploads sibling fails; (7) a TRUNCATED uploads archive fails;
# (8) a failing uploads half still gets the database off-site.
# Exit 0 only if all pass.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)

work=$(mktemp -d)
src="cfcrm-selftest-src-$$"
pass="$work/backup.pass"; printf 'selftest-pass-%s\n' "$$" > "$pass"
BK="$work/backups"
REMOTE="$work/offsite"          # rclone treats a bare path as a local remote

pass_n=0; fail_n=0
ok()  { echo "  [PASS] $*"; pass_n=$((pass_n+1)); }
bad() { echo "  [FAIL] $*"; fail_n=$((fail_n+1)); }

cleanup() { docker rm -f "$src" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

echo "[selftest] starting throwaway source postgres…"
docker run -d --rm --name "$src" \
  -e POSTGRES_USER=crm -e POSTGRES_PASSWORD=src -e POSTGRES_DB=codefox_crm \
  postgres:17-alpine >/dev/null
for _ in $(seq 1 30); do
  docker exec "$src" pg_isready -U crm -d codefox_crm >/dev/null 2>&1 && break
  sleep 1
done

echo "[selftest] seeding a known dataset (the core tables + a big one for truncation)…"
docker exec -i "$src" psql -U crm -d codefox_crm >/dev/null <<'SQL'
CREATE TABLE schema_migrations (name text PRIMARY KEY, checksum text);
INSERT INTO schema_migrations VALUES ('0000_init','x'), ('0009_google_sso','y');
CREATE TABLE users (id text PRIMARY KEY, email text);
INSERT INTO users VALUES ('u1','owner@codefox.ai'), ('u2','a@codefox.ai'), ('u3','b@codefox.ai');
CREATE TABLE leads (id text PRIMARY KEY);
INSERT INTO leads VALUES ('l1'), ('l2');
CREATE TABLE deals (id text PRIMARY KEY);
INSERT INTO deals VALUES ('d1');
CREATE TABLE contacts (id text PRIMARY KEY);
INSERT INTO contacts VALUES ('c1'), ('c2');
CREATE TABLE zz_activity (id serial PRIMARY KEY, blob text);
INSERT INTO zz_activity (blob) SELECT repeat('x', 200) FROM generate_series(1, 20000);
SQL

echo "[selftest] seeding uploaded files (the other half of a restore)…"
docker exec -i "$src" sh -c '
  mkdir -p /tmp/uploads/nested
  printf "a proposal PDF stand-in" > /tmp/uploads/proposal-a.pdf
  printf "a signed partner agreement stand-in" > /tmp/uploads/nested/agreement-b.pdf
'

# Thresholds sized for this small fixture (prod defaults are much higher).
export MIN_TABLES=3 MIN_MIGRATIONS=2 MIN_USERS=1 MIN_LEADS=2 MIN_DEALS=1 MIN_CONTACTS=2 MIN_UPLOAD_FILES=2
COMMON=(COMPOSE_DIR="$work" BACKUP_DIR="$BK" BACKUP_PASSPHRASE_FILE="$pass")
# Both seams the script exposes, pointed at the one throwaway container.
EXECS=(BACKUP_DB_EXEC="docker exec -i $src" BACKUP_FILES_EXEC="docker exec -i $src" UPLOADS_PATH=/tmp/uploads)

echo "[selftest] 1) happy path…"
env COMPOSE_DIR="$work" BACKUP_DIR="$BK" "${EXECS[@]}" \
    BACKUP_PASSPHRASE_FILE="$pass" bash "$here/backup.sh" >/dev/null
enc=$(ls -1 "$BK"/codefox_crm-*.dump.gpg 2>/dev/null | head -1 || true)
[ -n "$enc" ] && ! grep -qa 'PGDMP' "$enc" && ok "dump produced and genuinely encrypted" || bad "no encrypted dump / PGDMP leaked"

# The uploads half: same run, same passphrase, and no plaintext left behind.
stamp=$(basename "${enc:-x}" | sed -n 's/^codefox_crm-\([0-9]\{8\}-[0-9]\{6\}\)\.dump\.gpg$/\1/p')
up="$BK/codefox_crm-uploads-$stamp.tar.gpg"
[ -n "$stamp" ] && [ -f "$up" ] && ! tar -tf "$up" >/dev/null 2>&1 && ok "uploads archive produced and genuinely encrypted" || bad "no encrypted uploads archive / it is readable as a plain tar"
[ -z "$(ls -1 "$BK"/*.dump "$BK"/*.tar 2>/dev/null || true)" ] && ok "no plaintext left in the backup dir" || bad "plaintext dump/tar survived the run"

if env "${COMMON[@]}" bash "$here/restore-verify.sh" "$enc" >/dev/null 2>&1; then ok "restore-verify PASS on good backup"; else bad "restore-verify should PASS on good backup"; fi

echo "[selftest] 2) wrong passphrase must FAIL…"
wrong="$work/wrong.pass"; echo nope > "$wrong"
if env COMPOSE_DIR="$work" BACKUP_DIR="$BK" BACKUP_PASSPHRASE_FILE="$wrong" bash "$here/restore-verify.sh" "$enc" >/dev/null 2>&1
then bad "wrong passphrase should FAIL"; else ok "wrong passphrase FAILs"; fi

# Encrypt $1 -> $2 with the selftest passphrase.
gpg_to() {
  printf '%s' "$(cat "$pass")" | gpg --batch --quiet --yes --passphrase-fd 0 \
    --cipher-algo AES256 --symmetric -o "$2" "$1"
}
# Build a stamped, named PAIR in $1 so restore-verify sees a real backup run.
# Cases 3, 6 and 7 each break exactly one half of it — a case built from
# arbitrarily-named files would fail on the filename and prove nothing about
# the thing it claims to test.
docker exec -i "$src" tar -cf - -C /tmp/uploads . > "$work/uploads.tar"
docker exec "$src" pg_dump -U crm --format=custom codefox_crm > "$work/full.dump"
pair() {                      # pair <dir> <stamp> <dump-src> <uploads-src>
  mkdir -p "$1"
  gpg_to "$3" "$1/codefox_crm-$2.dump.gpg"
  gpg_to "$4" "$1/codefox_crm-uploads-$2.tar.gpg"
  printf '%s' "$1/codefox_crm-$2.dump.gpg"
}

echo "[selftest] 3) truncated dump must FAIL (--exit-on-error)…"
full=$(stat -c%s "$work/full.dump"); head -c $((full * 55 / 100)) "$work/full.dump" > "$work/trunc.dump"
c3=$(pair "$work/c3" 19990101-000000 "$work/trunc.dump" "$work/uploads.tar")
if env "${COMMON[@]}" bash "$here/restore-verify.sh" "$c3" >/dev/null 2>&1
then bad "truncated dump should FAIL"; else ok "truncated dump FAILs"; fi

echo "[selftest] 4) MIN_TABLES floor must FAIL a too-small restore…"
if env "${COMMON[@]}" MIN_TABLES=99 bash "$here/restore-verify.sh" "$enc" >/dev/null 2>&1
then bad "tables < MIN_TABLES should FAIL"; else ok "tables < MIN_TABLES FAILs"; fi

echo "[selftest] 5) off-site round-trip (upload -> prune -> pull -> restore)…"
mkdir -p "$REMOTE"
env COMPOSE_DIR="$work" BACKUP_DIR="$BK" "${EXECS[@]}" \
    BACKUP_PASSPHRASE_FILE="$pass" BACKUP_RCLONE_REMOTE="$REMOTE" bash "$here/backup.sh" >/dev/null
[ -n "$(ls -1 "$REMOTE"/codefox_crm-*.dump.gpg 2>/dev/null || true)" ] && ok "off-site copy uploaded" || bad "off-site copy missing"
[ -n "$(ls -1 "$REMOTE"/codefox_crm-uploads-*.tar.gpg 2>/dev/null || true)" ] && ok "off-site uploads archive uploaded" || bad "off-site uploads archive missing"
if env COMPOSE_DIR="$work" BACKUP_DIR="$work/none" BACKUP_PASSPHRASE_FILE="$pass" \
       BACKUP_RCLONE_REMOTE="$REMOTE" bash "$here/restore-verify.sh" --offsite >/dev/null 2>&1
then ok "restore-verify --offsite PASS from remote (both halves)"; else bad "restore-verify --offsite should PASS"; fi

echo "[selftest] 6) a dump with NO uploads sibling must FAIL…"
# The whole point of pairing them: a perfectly restorable database that would
# still lose every proposal must not be reported as a good backup.
mkdir -p "$work/c6"; gpg_to "$work/full.dump" "$work/c6/codefox_crm-19990102-000000.dump.gpg"
if env COMPOSE_DIR="$work" BACKUP_DIR="$work/c6" BACKUP_PASSPHRASE_FILE="$pass" \
       bash "$here/restore-verify.sh" "$work/c6/codefox_crm-19990102-000000.dump.gpg" >/dev/null 2>&1
then bad "a dump with no uploads archive should FAIL"; else ok "missing uploads archive FAILs"; fi

echo "[selftest] 7) truncated uploads archive must FAIL…"
utotal=$(stat -c%s "$work/uploads.tar"); head -c $((utotal * 40 / 100)) "$work/uploads.tar" > "$work/trunc-uploads.tar"
c7=$(pair "$work/c7" 19990103-000000 "$work/full.dump" "$work/trunc-uploads.tar")
if env COMPOSE_DIR="$work" BACKUP_DIR="$work/c7" BACKUP_PASSPHRASE_FILE="$pass" \
       bash "$here/restore-verify.sh" "$c7" >/dev/null 2>&1
then bad "truncated uploads archive should FAIL"; else ok "truncated uploads archive FAILs"; fi

echo "[selftest] 8) a failing uploads half must NOT cost the database its off-site copy…"
# The two artifacts are shipped independently for this reason. `set -e` used to
# abort the run before the off-site block, so a down app container meant the
# night's encrypted database dump never left the box.
R8="$work/offsite8"; mkdir -p "$R8"
set +e
env COMPOSE_DIR="$work" BACKUP_DIR="$work/bk8" \
    BACKUP_DB_EXEC="docker exec -i $src" BACKUP_FILES_EXEC="docker exec -i $src" \
    UPLOADS_PATH=/nonexistent-uploads \
    BACKUP_PASSPHRASE_FILE="$pass" BACKUP_RCLONE_REMOTE="$R8" bash "$here/backup.sh" >/dev/null 2>&1
rc8=$?
set -e
[ "$rc8" -ne 0 ] && ok "run FAILs when the uploads half cannot be read" || bad "a broken uploads half should FAIL the run"
[ -n "$(ls -1 "$R8"/codefox_crm-*.dump.gpg 2>/dev/null || true)" ] \
  && ok "database dump still reached off-site despite the uploads failure" \
  || bad "database dump did not reach off-site — the halves are coupled again"

echo
echo "[selftest] $pass_n passed, $fail_n failed"
[ "$fail_n" -eq 0 ] || { echo "[selftest] FAILURES ABOVE"; exit 1; }
echo "[selftest] ALL PASS — encrypt, restore, truncation-catch, completeness floor, and off-site all verified."
