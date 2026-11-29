#!/usr/bin/env bash
# Local end-to-end proof of the backup + restore-verify mechanism. Uses throwaway
# Postgres containers and an on-disk rclone remote only — never touches any real
# database or cloud account. Run it before trusting the scripts on the box, or in CI.
#
#   ./deploy/backup-selftest.sh
#
# Covers: (1) happy path dump+attachments->encrypt->restore-verify; (2) wrong
# passphrase fails; (3) a TRUNCATED dump fails (the false-green the review
# reproduced); (4) the MIN_TABLES completeness floor fails a too-small restore;
# (5) the off-site path round-trips (upload -> pull -> restore, the default
# restore-verify takes when a remote is configured); (6) a MISSING attachments
# sibling fails; (7) a TRUNCATED attachments archive fails; (8) a failing
# attachments half still gets the database off-site.
# Exit 0 only if all pass.
#
# CUL-4: this is the "repeatable check" that was missing — backup.sh and
# restore-verify.sh already match (and in places exceed) the fleet's mature
# pattern (encrypted, off-site, paired database+attachments artifacts), they
# just had no local proof harness the way Pampas/Corsac/CRM/Pulse do.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)

work=$(mktemp -d)
src="communications-selftest-src-$$"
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
  -e POSTGRES_USER=communications -e POSTGRES_PASSWORD=src -e POSTGRES_DB=communications \
  postgres:17-alpine >/dev/null
for _ in $(seq 1 30); do
  docker exec "$src" pg_isready -U communications -d communications >/dev/null 2>&1 && break
  sleep 1
done

echo "[selftest] seeding a known dataset (2 core tables + a big one for truncation)…"
docker exec -i "$src" psql -U communications -d communications >/dev/null <<'SQL'
CREATE TABLE schema_migrations (name text PRIMARY KEY, checksum text);
INSERT INTO schema_migrations VALUES ('0001_identity','x'), ('0002_conversations','y');
CREATE TABLE users (id text PRIMARY KEY, email text);
INSERT INTO users VALUES ('u1','operator@example.test'), ('u2','a@example.test'), ('u3','b@example.test');
CREATE TABLE zz_activity (id serial PRIMARY KEY, blob text);
INSERT INTO zz_activity (blob) SELECT repeat('x', 200) FROM generate_series(1, 20000);
SQL

echo "[selftest] seeding attachment files (the other half of a restore)…"
docker exec -i "$src" sh -c '
  mkdir -p /tmp/uploads/nested
  printf "a visitor attachment stand-in" > /tmp/uploads/attachment-a.png
  printf "a staff-shared file stand-in" > /tmp/uploads/nested/attachment-b.pdf
'

# Thresholds sized for this 3-table fixture (prod defaults are much higher).
export MIN_TABLES=3 MIN_MIGRATIONS=2 MIN_USERS=1 MIN_UPLOAD_FILES=2
COMMON=(COMPOSE_DIR="$work" BACKUP_DIR="$BK" BACKUP_PASSPHRASE_FILE="$pass")
# Both seams the script exposes, pointed at the one throwaway container.
EXECS=(BACKUP_DB_EXEC="docker exec -i $src" BACKUP_FILES_EXEC="docker exec -i $src" UPLOADS_PATH=/tmp/uploads)

echo "[selftest] 1) happy path…"
env COMPOSE_DIR="$work" BACKUP_DIR="$BK" "${EXECS[@]}" \
    BACKUP_PASSPHRASE_FILE="$pass" bash "$here/backup.sh" >/dev/null
enc=$(ls -1 "$BK"/communications-*.dump.gpg 2>/dev/null | head -1 || true)
[ -n "$enc" ] && ! grep -qa 'PGDMP' "$enc" && ok "dump produced and genuinely encrypted" || bad "no encrypted dump / PGDMP leaked"

# The attachments half: same run, same passphrase, and no plaintext left behind.
stamp=$(basename "${enc:-x}" | sed -n 's/^communications-\([0-9]\{8\}-[0-9]\{6\}\)\.dump\.gpg$/\1/p')
attach="$BK/communications-attachments-$stamp.tar.gpg"
[ -n "$stamp" ] && [ -f "$attach" ] && ! tar -tf "$attach" >/dev/null 2>&1 && ok "attachments archive produced and genuinely encrypted" || bad "no encrypted attachments archive / it is readable as a plain tar"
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
docker exec "$src" pg_dump -U communications --format=custom communications > "$work/full.dump"
pair() {                      # pair <dir> <stamp> <dump-src> <uploads-src>
  mkdir -p "$1"
  gpg_to "$3" "$1/communications-$2.dump.gpg"
  gpg_to "$4" "$1/communications-attachments-$2.tar.gpg"
  printf '%s' "$1/communications-$2.dump.gpg"
}

echo "[selftest] 3) truncated dump must FAIL (--exit-on-error)…"
full=$(stat -c%s "$work/full.dump"); head -c $((full * 55 / 100)) "$work/full.dump" > "$work/trunc.dump"
c3=$(pair "$work/c3" 19990101-000000 "$work/trunc.dump" "$work/uploads.tar")
if env "${COMMON[@]}" bash "$here/restore-verify.sh" "$c3" >/dev/null 2>&1
then bad "truncated dump should FAIL"; else ok "truncated dump FAILs"; fi

echo "[selftest] 4) MIN_TABLES floor must FAIL a too-small restore…"
if env "${COMMON[@]}" MIN_TABLES=99 bash "$here/restore-verify.sh" "$enc" >/dev/null 2>&1
then bad "tables < MIN_TABLES should FAIL"; else ok "tables < MIN_TABLES FAILs"; fi

echo "[selftest] 5) off-site round-trip (upload -> pull -> restore)…"
mkdir -p "$REMOTE"
env COMPOSE_DIR="$work" BACKUP_DIR="$BK" "${EXECS[@]}" \
    BACKUP_PASSPHRASE_FILE="$pass" BACKUP_RCLONE_REMOTE="$REMOTE" bash "$here/backup.sh" >/dev/null
[ -n "$(ls -1 "$REMOTE"/communications-*.dump.gpg 2>/dev/null || true)" ] && ok "off-site copy uploaded" || bad "off-site copy missing"
[ -n "$(ls -1 "$REMOTE"/communications-attachments-*.tar.gpg 2>/dev/null || true)" ] && ok "off-site attachments archive uploaded" || bad "off-site attachments archive missing"
if env COMPOSE_DIR="$work" BACKUP_DIR="$work/none" BACKUP_PASSPHRASE_FILE="$pass" \
       BACKUP_RCLONE_REMOTE="$REMOTE" bash "$here/restore-verify.sh" --offsite >/dev/null 2>&1
then ok "restore-verify --offsite PASS from remote (both halves)"; else bad "restore-verify --offsite should PASS"; fi

echo "[selftest] 6) a dump with NO attachments sibling must FAIL…"
# The whole point of pairing them: a perfectly restorable database that would
# still lose every attachment must not be reported as a good backup.
mkdir -p "$work/c6"; gpg_to "$work/full.dump" "$work/c6/communications-19990102-000000.dump.gpg"
if env COMPOSE_DIR="$work" BACKUP_DIR="$work/c6" BACKUP_PASSPHRASE_FILE="$pass" \
       bash "$here/restore-verify.sh" "$work/c6/communications-19990102-000000.dump.gpg" >/dev/null 2>&1
then bad "a dump with no attachments archive should FAIL"; else ok "missing attachments archive FAILs"; fi

echo "[selftest] 7) truncated attachments archive must FAIL…"
utotal=$(stat -c%s "$work/uploads.tar"); head -c $((utotal * 40 / 100)) "$work/uploads.tar" > "$work/trunc-uploads.tar"
c7=$(pair "$work/c7" 19990103-000000 "$work/full.dump" "$work/trunc-uploads.tar")
if env COMPOSE_DIR="$work" BACKUP_DIR="$work/c7" BACKUP_PASSPHRASE_FILE="$pass" \
       bash "$here/restore-verify.sh" "$c7" >/dev/null 2>&1
then bad "truncated attachments archive should FAIL"; else ok "truncated attachments archive FAILs"; fi

echo "[selftest] 8) a failing attachments half must NOT cost the database its off-site copy…"
# The two artifacts are shipped independently for this reason: a down app
# container (attachments unreadable) must not cost the night's encrypted
# database dump its trip off-site.
R8="$work/offsite8"; mkdir -p "$R8"
set +e
env COMPOSE_DIR="$work" BACKUP_DIR="$work/bk8" \
    BACKUP_DB_EXEC="docker exec -i $src" BACKUP_FILES_EXEC="docker exec -i $src" \
    UPLOADS_PATH=/nonexistent-uploads \
    BACKUP_PASSPHRASE_FILE="$pass" BACKUP_RCLONE_REMOTE="$R8" bash "$here/backup.sh" >/dev/null 2>&1
rc8=$?
set -e
[ "$rc8" -ne 0 ] && ok "run FAILs when the attachments half cannot be read" || bad "a broken attachments half should FAIL the run"
[ -n "$(ls -1 "$R8"/communications-*.dump.gpg 2>/dev/null || true)" ] \
  && ok "database dump still reached off-site despite the attachments failure" \
  || bad "database dump did not reach off-site — the halves are coupled again"

echo
echo "[selftest] $pass_n passed, $fail_n failed"
[ "$fail_n" -eq 0 ] || { echo "[selftest] FAILURES ABOVE"; exit 1; }
echo "[selftest] ALL PASS — encrypt, restore, truncation-catch, completeness floor, and off-site all verified."
