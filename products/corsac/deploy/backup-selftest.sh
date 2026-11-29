#!/usr/bin/env bash
# Local end-to-end proof of the backup + restore-verify mechanism. Uses a
# throwaway Postgres container and an on-disk rclone remote only — never
# touches the real database, the real volume, or any cloud account. Run it
# before trusting the scripts on the box.
#
#   ./deploy/backup-selftest.sh
#
# Covers: (1) happy path dump+artifacts->encrypt->restore-verify; (2) wrong
# passphrase fails; (3) a TRUNCATED dump fails; (4) the MIN_TABLES completeness
# floor fails a too-small restore; (5) the off-box path round-trips (upload ->
# pull -> restore); (6) a MISSING artifact sibling fails; (7) a TRUNCATED
# artifact archive fails; (8) a failing artifact half still gets the database
# off-box; (9) **an artifact archive missing one referenced file_key fails** —
# the corsac-specific check, and the one a plain "the tar is readable" gate
# would wave through; (10) a failing gpg fails the run instead of logging `ok:`;
# (11) **a local-only run does not send the success heartbeat** and (12) an
# off-site run still does — the pair that keeps "nothing left the box" visible;
# (13) **with its files kept in Vulpes Library, that same short archive passes**
# and says so, while Library's origin alone (no files secret) still fails it.
# Exit 0 only if all pass.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)

work=$(mktemp -d)
src="corsac-selftest-src-$$"
pass="$work/backup.pass"; printf 'selftest-pass-%s\n' "$$" > "$pass"
BK="$work/backups"
REMOTE="$work/offbox"          # rclone treats a bare path as a local remote

pass_n=0; fail_n=0
ok()  { echo "  [PASS] $*"; pass_n=$((pass_n+1)); }
bad() { echo "  [FAIL] $*"; fail_n=$((fail_n+1)); }

cleanup() { docker rm -f "$src" >/dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT

echo "[selftest] starting throwaway source postgres…"
docker run -d --rm --name "$src" \
  -e POSTGRES_USER=corsac -e POSTGRES_PASSWORD=src -e POSTGRES_DB=corsac \
  postgres:16-alpine >/dev/null
for _ in $(seq 1 30); do
  docker exec "$src" psql -U corsac -d corsac -tAc 'select 1' >/dev/null 2>&1 && break
  sleep 1
done

# A miniature of the real schema: just the columns restore-verify reads. The
# big table exists so a percentage truncation of the dump actually cuts data.
echo "[selftest] seeding a known dataset…"
docker exec -i "$src" psql -U corsac -d corsac >/dev/null <<'SQL'
CREATE TABLE schema_migrations (name text PRIMARY KEY, checksum text);
INSERT INTO schema_migrations
  SELECT 'migration-' || i, 'x' FROM generate_series(1, 9) AS i;
CREATE TABLE seal_certificates (id text PRIMARY KEY, fingerprint_sha256 text);
INSERT INTO seal_certificates VALUES ('crt_1','deadbeef');
CREATE TABLE documents (
  id text PRIMARY KEY, source_file_key text, certificate_file_key text);
INSERT INTO documents VALUES
  ('doc_1','originals/doc_1.pdf','certificates/doc_1-a.pdf'),
  ('doc_2', NULL, NULL);                       -- a draft: nullable, must not be demanded
CREATE TABLE artifact_revisions (
  id text PRIMARY KEY, document_id text, revision int, file_key text NOT NULL);
INSERT INTO artifact_revisions VALUES
  ('ar_1','doc_1',1,'artifacts/doc_1/r1-a.pdf'),
  ('ar_2','doc_1',2,'artifacts/doc_1/r2-b.pdf');
CREATE TABLE zz_bulk (id serial PRIMARY KEY, blob text);
INSERT INTO zz_bulk (blob) SELECT repeat('x', 200) FROM generate_series(1, 20000);
SQL

# The other half — a stand-in corsac-data tree holding exactly the keys above.
echo "[selftest] seeding the artifact volume stand-in…"
docker exec -i "$src" sh -c '
  mkdir -p /tmp/data/originals /tmp/data/artifacts/doc_1 /tmp/data/certificates /tmp/data/signatures
  printf "source pdf"      > /tmp/data/originals/doc_1.pdf
  printf "sealed pdf"      > /tmp/data/artifacts/doc_1/r1-a.pdf
  printf "timestamped pdf" > /tmp/data/artifacts/doc_1/r2-b.pdf
  printf "certificate pdf" > /tmp/data/certificates/doc_1-a.pdf
  printf "signature png"   > /tmp/data/signatures/rcp_1-1.png
'

# Thresholds sized for this 5-table fixture (prod defaults are higher).
export MIN_TABLES=5 MIN_MIGRATIONS=9
COMMON=(COMPOSE_DIR="$work" BACKUP_DIR="$BK" BACKUP_PASSPHRASE_FILE="$pass")
# Both seams the script exposes, pointed at the one throwaway container.
EXECS=(BACKUP_DB_EXEC="docker exec -i $src" BACKUP_FILES_EXEC="docker exec -i $src" DATA_PATH=/tmp/data)

echo "[selftest] 1) happy path…"
env COMPOSE_DIR="$work" BACKUP_DIR="$BK" "${EXECS[@]}" \
    BACKUP_PASSPHRASE_FILE="$pass" bash "$here/backup.sh" >/dev/null
enc=$(ls -1 "$BK"/corsac-2*.dump.gpg 2>/dev/null | head -1 || true)
[ -n "$enc" ] && ! grep -qa 'PGDMP' "$enc" && ok "dump produced and genuinely encrypted" || bad "no encrypted dump / PGDMP leaked"

stamp=$(basename "${enc:-x}" | sed -n 's/^corsac-\([0-9]\{8\}-[0-9]\{6\}\)\.dump\.gpg$/\1/p')
arc="$BK/corsac-data-$stamp.tar.gpg"
[ -n "$stamp" ] && [ -f "$arc" ] && ! tar -tf "$arc" >/dev/null 2>&1 && ok "artifact archive produced and genuinely encrypted" || bad "no encrypted artifact archive / it is readable as a plain tar"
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
# Cases 3, 7 and 9 each break exactly one half of it — a case built from
# arbitrarily-named files would fail on the filename and prove nothing about
# the thing it claims to test.
docker exec -i "$src" tar -cf - -C /tmp/data . > "$work/data.tar"
docker exec "$src" pg_dump -U corsac --format=custom corsac > "$work/full.dump"
pair() {                      # pair <dir> <stamp> <dump-src> <archive-src>
  mkdir -p "$1"
  gpg_to "$3" "$1/corsac-$2.dump.gpg"
  gpg_to "$4" "$1/corsac-data-$2.tar.gpg"
  printf '%s' "$1/corsac-$2.dump.gpg"
}

echo "[selftest] 3) truncated dump must FAIL (--exit-on-error)…"
full=$(wc -c < "$work/full.dump" | tr -d ' '); head -c $((full * 55 / 100)) "$work/full.dump" > "$work/trunc.dump"
c3=$(pair "$work/c3" 19990101-000000 "$work/trunc.dump" "$work/data.tar")
if env COMPOSE_DIR="$work" BACKUP_DIR="$work/c3" BACKUP_PASSPHRASE_FILE="$pass" bash "$here/restore-verify.sh" "$c3" >/dev/null 2>&1
then bad "truncated dump should FAIL"; else ok "truncated dump FAILs"; fi

echo "[selftest] 4) MIN_TABLES floor must FAIL a too-small restore…"
if env "${COMMON[@]}" MIN_TABLES=99 bash "$here/restore-verify.sh" "$enc" >/dev/null 2>&1
then bad "tables < MIN_TABLES should FAIL"; else ok "tables < MIN_TABLES FAILs"; fi

echo "[selftest] 5) off-box round-trip (upload -> pull -> restore)…"
mkdir -p "$REMOTE"
env COMPOSE_DIR="$work" BACKUP_DIR="$BK" "${EXECS[@]}" \
    BACKUP_PASSPHRASE_FILE="$pass" BACKUP_RCLONE_REMOTE="$REMOTE" bash "$here/backup.sh" >/dev/null
[ -n "$(ls -1 "$REMOTE"/corsac-2*.dump.gpg 2>/dev/null || true)" ] && ok "off-box dump uploaded" || bad "off-box dump missing"
[ -n "$(ls -1 "$REMOTE"/corsac-data-*.tar.gpg 2>/dev/null || true)" ] && ok "off-box artifact archive uploaded" || bad "off-box artifact archive missing"
if env COMPOSE_DIR="$work" BACKUP_DIR="$work/none" BACKUP_PASSPHRASE_FILE="$pass" \
       BACKUP_RCLONE_REMOTE="$REMOTE" bash "$here/restore-verify.sh" --offsite >/dev/null 2>&1
then ok "restore-verify --offsite PASS from remote (both halves)"; else bad "restore-verify --offsite should PASS"; fi

echo "[selftest] 6) a dump with NO artifact sibling must FAIL…"
mkdir -p "$work/c6"; gpg_to "$work/full.dump" "$work/c6/corsac-19990102-000000.dump.gpg"
if env COMPOSE_DIR="$work" BACKUP_DIR="$work/c6" BACKUP_PASSPHRASE_FILE="$pass" \
       bash "$here/restore-verify.sh" "$work/c6/corsac-19990102-000000.dump.gpg" >/dev/null 2>&1
then bad "a dump with no artifact archive should FAIL"; else ok "missing artifact archive FAILs"; fi

echo "[selftest] 7) truncated artifact archive must FAIL…"
utotal=$(wc -c < "$work/data.tar" | tr -d ' '); head -c $((utotal * 40 / 100)) "$work/data.tar" > "$work/trunc-data.tar"
c7=$(pair "$work/c7" 19990103-000000 "$work/full.dump" "$work/trunc-data.tar")
if env COMPOSE_DIR="$work" BACKUP_DIR="$work/c7" BACKUP_PASSPHRASE_FILE="$pass" \
       bash "$here/restore-verify.sh" "$c7" >/dev/null 2>&1
then bad "truncated artifact archive should FAIL"; else ok "truncated artifact archive FAILs"; fi

echo "[selftest] 8) a failing artifact half must NOT cost the database its off-box copy…"
# The two artifacts are shipped independently for this reason: `set -e` would
# otherwise abort the run before the off-box block, so an unreadable volume
# would mean the night's encrypted database dump never left the box.
R8="$work/offbox8"; mkdir -p "$R8"
set +e
env COMPOSE_DIR="$work" BACKUP_DIR="$work/bk8" \
    BACKUP_DB_EXEC="docker exec -i $src" BACKUP_FILES_EXEC="docker exec -i $src" \
    DATA_PATH=/nonexistent-data \
    BACKUP_PASSPHRASE_FILE="$pass" BACKUP_RCLONE_REMOTE="$R8" bash "$here/backup.sh" >/dev/null 2>&1
rc8=$?
set -e
[ "$rc8" -ne 0 ] && ok "run FAILs when the artifact half cannot be read" || bad "a broken artifact half should FAIL the run"
[ -n "$(ls -1 "$R8"/corsac-2*.dump.gpg 2>/dev/null || true)" ] \
  && ok "database dump still reached off-box despite the artifact failure" \
  || bad "database dump did not reach off-box — the halves are coupled again"

echo "[selftest] 9) an archive missing ONE referenced file_key must FAIL…"
# The whole reason this product needs both halves. The archive here is a
# perfectly valid, fully readable tar — it is simply short one sealed PDF that
# artifact_revisions still points at. A gate that only asks "is the tar
# readable" passes this; a restore from it serves a broken /verify page.
docker exec -i "$src" tar -cf - -C /tmp/data --exclude='./artifacts/doc_1/r2-b.pdf' . > "$work/short-data.tar"
c9=$(pair "$work/c9" 19990104-000000 "$work/full.dump" "$work/short-data.tar")
if env COMPOSE_DIR="$work" BACKUP_DIR="$work/c9" BACKUP_PASSPHRASE_FILE="$pass" \
       bash "$here/restore-verify.sh" "$c9" >/dev/null 2>&1
then bad "an archive missing a referenced file_key should FAIL"; else ok "missing file_key bytes FAIL"; fi

echo "[selftest] 10) a failing gpg must FAIL the run, not log 'ok'…"
# Regression for the bug found on the CRM box, 22-23 Aug 2026: `set -e` does
# not reach into the command substitution of an assignment, so a failed gpg
# inside `encrypt()` left `printf` as the last command, the function returned
# 0, and the run logged `encrypted ->` and `ok:` with no artifact on disk. A
# whole product's backups were "succeeding" nightly and decrypting to nothing.
#
# Injected with a gpg shim on PATH rather than by corrupting a file: the point
# is that ANY gpg failure is fatal, whatever caused it.
shim="$work/shim"; mkdir -p "$shim"
printf '#!/bin/sh\nexit 1\n' > "$shim/gpg"; chmod +x "$shim/gpg"
set +e
out10=$(env PATH="$shim:$PATH" COMPOSE_DIR="$work" BACKUP_DIR="$work/bk10" \
    "${EXECS[@]}" BACKUP_PASSPHRASE_FILE="$pass" bash "$here/backup.sh" 2>&1)
rc10=$?
set -e
[ "$rc10" -ne 0 ] && ok "a failing gpg FAILs the run" || bad "a failing gpg should FAIL the run"
! printf '%s' "$out10" | grep -q 'backup: ok:' && ok "no 'ok:' logged for a run that encrypted nothing" \
  || bad "run logged 'ok:' despite encrypting nothing"
[ -z "$(ls -1 "$work/bk10"/*.gpg 2>/dev/null || true)" ] && ok "no .gpg artifact left behind by the failed run" \
  || bad "a .gpg artifact exists despite gpg failing"

echo "[selftest] 11) a local-only run must NOT send the success heartbeat…"
# Regression for the gap that made every other guarantee in this script moot:
# with no BACKUP_RCLONE_REMOTE the run still logged `ok:` and pinged the
# heartbeat, so a fleet whose backups never left the disk read green for a
# month. The local copy is still worth taking — what
# the run must not do is report success upstream, because the absence of that
# ping is the only thing that tells anyone.
hb="$work/hb11"
env COMPOSE_DIR="$work" BACKUP_DIR="$work/bk11" "${EXECS[@]}" \
    BACKUP_PASSPHRASE_FILE="$pass" \
    BACKUP_HEARTBEAT_CMD="touch $hb" bash "$here/backup.sh" >"$work/out11" 2>&1
[ ! -f "$hb" ] && ok "no heartbeat sent for a local-only backup" || bad "local-only backup sent the success heartbeat"
grep -q 'LOCAL ONLY' "$work/out11" && ok "local-only run says so in the log" || bad "local-only run did not warn"
[ -n "$(ls -1 "$work/bk11"/corsac-2*.dump.gpg 2>/dev/null || true)" ] \
  && ok "local-only run still produced an encrypted local backup" \
  || bad "local-only run produced no backup at all"

echo "[selftest] 12) an off-site run MUST still send the heartbeat…"
# The other half of 11. Without this, "suppress the heartbeat" could be
# implemented by never sending one, and the dead-man's switch would page
# forever once the remote was finally configured.
hb2="$work/hb12"; R12="$work/offbox12"; mkdir -p "$R12"
env COMPOSE_DIR="$work" BACKUP_DIR="$work/bk12" "${EXECS[@]}" \
    BACKUP_PASSPHRASE_FILE="$pass" BACKUP_RCLONE_REMOTE="$R12" \
    BACKUP_HEARTBEAT_CMD="touch $hb2" bash "$here/backup.sh" >/dev/null 2>&1
[ -f "$hb2" ] && ok "heartbeat sent when the backup reached off-site" || bad "off-site backup did not send the heartbeat"

echo "[selftest] 13) files kept in Library: the short archive of case 9 PASSes and says why…"
# Once LIBRARY_FILES_SECRET and LIBRARY_ORIGIN are set, Corsac writes its files
# to Library, so the volume (and its archive) lacks them by design; Library's
# own backup proves their bytes. Both keys, as the app needs both.
mkdir -p "$work/lib13" "$work/half13"
printf 'LIBRARY_ORIGIN=https://library.example.test\nLIBRARY_FILES_SECRET="selftest-files-secret-0123456789abcdef"\n' > "$work/lib13/.env"
printf 'LIBRARY_ORIGIN=https://library.example.test\n#LIBRARY_FILES_SECRET=\n' > "$work/half13/.env"
if env COMPOSE_DIR="$work/lib13" BACKUP_DIR="$work/c9" BACKUP_PASSPHRASE_FILE="$pass" \
       bash "$here/restore-verify.sh" "$c9" >"$work/out13" 2>&1
then ok "a short archive PASSes when Library keeps the files"; else bad "a short archive should PASS when Library keeps the files"; fi
grep -q 'the other 1 are kept in Vulpes Library' "$work/out13" && ok "the drill says how many it left to Library" || bad "the drill did not say what it left to Library"
! grep -q 'selftest-files-secret' "$work/out13" && ok "the files secret is not in the drill's output" || bad "the drill printed the files secret"
if env COMPOSE_DIR="$work/half13" BACKUP_DIR="$work/c9" BACKUP_PASSPHRASE_FILE="$pass" \
       bash "$here/restore-verify.sh" "$c9" >/dev/null 2>&1
then bad "Library's origin alone should not excuse a missing file_key"; else ok "Library's origin alone still FAILs a missing file_key"; fi

echo
echo "[selftest] $pass_n passed, $fail_n failed"
[ "$fail_n" -eq 0 ] || { echo "[selftest] FAILURES ABOVE"; exit 1; }
echo "[selftest] ALL PASS — encrypt, restore, truncation-catch, completeness floor, off-box, the file_key cross-check and the off-site heartbeat contract all verified."
