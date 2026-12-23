#!/usr/bin/env bash
# End-to-end proof of one product's backup.sh and restore-verify.sh: real gpg,
# a throwaway Postgres and an on-disk rclone remote. It touches no real
# database, volume or cloud account.
#
#   scripts/tests/backup-selftest.sh <product>
#
#   1  dump and files, encrypted, restore-verify passes
#   2  a wrong passphrase fails
#   3  a TRUNCATED dump fails (the false green a review reproduced)
#   4  the MIN_TABLES floor fails a too-small restore
#   5  the off-site path round-trips (upload, pull, restore)
#   6  a dump with no files archive from its run fails
#   7  a truncated files archive fails
#   8  a files half that cannot be read still gets the database off-site
#   9  a failing gpg fails the run instead of logging `ok:`
#  10  a local-only run sends no success heartbeat, an off-site run does
#  11  Corsac: an archive missing one referenced file_key fails, and passes,
#      saying so, once Corsac's files are kept in Library
#
# Needs docker, gpg and rclone.
set -euo pipefail

PRODUCT=${1:-}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
DB=$PRODUCT STEM=$PRODUCT FILES=$PRODUCT-uploads PATH_VAR=UPLOADS_PATH
FLOORS=(MIN_TABLES=3 MIN_MIGRATIONS=2 MIN_USERS=1 MIN_UPLOAD_FILES=2)
SQL="CREATE TABLE users (id text); INSERT INTO users VALUES ('u1'), ('u2'), ('u3');"
case "$PRODUCT" in
  pampas) ;;
  growth) ;;
  sechura) FILES=sechura-data SQL="CREATE TABLE principal (id text); INSERT INTO principal VALUES ('p1'), ('p2');" ;;
  communications) FILES=communications-attachments ;;
  crm)
    DB=codefox_crm STEM=codefox_crm FILES=codefox_crm-uploads
    FLOORS+=(MIN_LEADS=2 MIN_DEALS=1 MIN_CONTACTS=2)
    SQL="$SQL
      CREATE TABLE leads (id text); INSERT INTO leads VALUES ('l1'), ('l2');
      CREATE TABLE deals (id text); INSERT INTO deals VALUES ('d1');
      CREATE TABLE contacts (id text); INSERT INTO contacts VALUES ('c1'), ('c2');" ;;
  corsac)
    FILES=corsac-data PATH_VAR=DATA_PATH FLOORS=(MIN_TABLES=5 MIN_MIGRATIONS=2)
    # doc_2 is a draft: its keys are null, and must not be asked for.
    SQL="CREATE TABLE seal_certificates (id text); INSERT INTO seal_certificates VALUES ('crt_1');
      CREATE TABLE documents (id text, source_file_key text, certificate_file_key text);
      INSERT INTO documents VALUES ('doc_1', 'a.pdf', NULL), ('doc_2', NULL, NULL);
      CREATE TABLE artifact_revisions (file_key text); INSERT INTO artifact_revisions VALUES ('nested/b.pdf');" ;;
  *) echo "usage: scripts/tests/backup-selftest.sh <product>" >&2; exit 2 ;;
esac
DEPLOY="$ROOT/products/$PRODUCT/deploy"

work=$(mktemp -d)
src="$PRODUCT-selftest-src-$$"
pass="$work/backup.pass"; printf 'selftest-pass-%s\n' "$$" > "$pass"
pass_n=0 fail_n=0
ok()  { echo "  [PASS] $*"; pass_n=$((pass_n + 1)); }
bad() { echo "  [FAIL] $*"; fail_n=$((fail_n + 1)); }
expect() { # <label> <command...>: it succeeds; expect_not: it fails
  local label=$1; shift
  if "$@"; then ok "$label"; else bad "$label"; fi
}
expect_not() { local label=$1; shift; if "$@"; then bad "$label"; else ok "$label"; fi; }
has() { compgen -G "$1" >/dev/null; } # <glob>
trap 'docker rm -f -v "$src" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT

echo "[selftest] a throwaway source database and its files"
docker run -d --rm --name "$src" --network none -e POSTGRES_USER="$PRODUCT" -e POSTGRES_PASSWORD=src -e POSTGRES_DB="$DB" \
  postgres:19-alpine >/dev/null
for _ in $(seq 1 60); do
  docker exec "$src" psql -h 127.0.0.1 -U "$PRODUCT" -d "$DB" -tAc 'select 1' >/dev/null 2>&1 && break
  sleep 1
done
# The big table is so that a percentage truncation of the dump cuts data.
docker exec -i "$src" psql -q -v ON_ERROR_STOP=1 -U "$PRODUCT" -d "$DB" >/dev/null <<SQL
CREATE TABLE schema_migrations (name text PRIMARY KEY, checksum text);
INSERT INTO schema_migrations VALUES ('0000_init', 'x'), ('0001_next', 'y');
$SQL
CREATE TABLE zz_bulk (id serial PRIMARY KEY, blob text);
INSERT INTO zz_bulk (blob) SELECT repeat('x', 200) FROM generate_series(1, 20000);
SQL
docker exec "$src" sh -c 'mkdir -p /tmp/files/nested; printf one > /tmp/files/a.pdf; printf two > /tmp/files/nested/b.pdf'

# Both seams backup.sh exposes, pointed at the one throwaway container.
# backup <backup dir> [ENV=val...]; verify <backup dir> [ENV=val...] -- [args...]
backup() {
  local dir=$1; shift
  env COMPOSE_DIR="$work" BACKUP_DIR="$dir" BACKUP_PASSPHRASE_FILE="$pass" BACKUP_DB_EXEC="docker exec -i $src" \
    BACKUP_FILES_EXEC="docker exec -i $src" "$PATH_VAR=/tmp/files" "$@" bash "$DEPLOY/backup.sh" > "$work/out" 2>&1
}
verify() {
  local dir=$1 envs=(); shift
  while [ "$1" != -- ]; do envs+=("$1"); shift; done; shift
  env COMPOSE_DIR="$work" BACKUP_DIR="$dir" BACKUP_PASSPHRASE_FILE="$pass" PG_IMAGE=postgres:19-alpine "${FLOORS[@]}" \
    ${envs[@]+"${envs[@]}"} bash "$DEPLOY/restore-verify.sh" "$@" > "$work/out" 2>&1
}
gpg_to() { gpg --batch --quiet --yes --passphrase-file "$pass" --pinentry-mode loopback --cipher-algo AES256 --symmetric -o "$2" "$1"; }
# A stamped, named pair, as a real run leaves it: a case that broke the names
# as well would fail on those and prove nothing about what it claims to test.
pair() { # <dir> <dump> [files archive]; prints the dump's path
  local stamp=19990101-000000
  mkdir -p "$1"
  gpg_to "$2" "$1/$STEM-$stamp.dump.gpg"
  [ -z "${3:-}" ] || gpg_to "$3" "$1/$FILES-$stamp.tar.gpg"
  printf '%s' "$1/$STEM-$stamp.dump.gpg"
}
cut_to() { head -c $(($(wc -c < "$1") * $2 / 100)) "$1" > "$3"; } # <file> <percent> <to>
docker exec "$src" pg_dump -U "$PRODUCT" --format=custom "$DB" > "$work/full.dump"
docker exec "$src" tar -cf - -C /tmp/files . > "$work/files.tar"

echo "[selftest] 1) dump and files, encrypted, restored"
BK="$work/backups"
backup "$BK"
enc=$(compgen -G "$BK/$STEM-2*.dump.gpg" | head -1 || true)
arc=${enc/"$BK/$STEM-"/"$BK/$FILES-"}; arc=${arc%.dump.gpg}.tar.gpg
expect "a dump was made" test -n "$enc"
expect_not "the dump is encrypted" grep -qa PGDMP "$enc"
expect "the files archive of the same run was made" test -f "$arc"
expect_not "the files archive is encrypted" tar -tf "$arc" 2>/dev/null
expect_not "no plaintext dump left" has "$BK/*.dump"
expect_not "no plaintext archive left" has "$BK/*.tar"
expect "restore-verify passes" verify "$BK" -- "$enc"

echo "[selftest] 2) a wrong passphrase"
echo nope > "$work/wrong.pass"
expect_not "wrong passphrase fails" verify "$BK" BACKUP_PASSPHRASE_FILE="$work/wrong.pass" -- "$enc"

echo "[selftest] 3) a truncated dump"
cut_to "$work/full.dump" 55 "$work/trunc.dump"
expect_not "truncated dump fails" verify "$work/c3" -- "$(pair "$work/c3" "$work/trunc.dump" "$work/files.tar")"

echo "[selftest] 4) below the MIN_TABLES floor"
expect_not "too few tables fails" verify "$BK" MIN_TABLES=99 -- "$enc"

echo "[selftest] 5) off-site round trip"
mkdir -p "$work/r5"
backup "$BK" BACKUP_RCLONE_REMOTE="$work/r5"
expect "the dump was uploaded" has "$work/r5/$STEM-2*.dump.gpg"
expect "the files archive was uploaded" has "$work/r5/$FILES-2*.tar.gpg"
expect "restore-verify --offsite passes" verify "$work/none" BACKUP_RCLONE_REMOTE="$work/r5" -- --offsite

echo "[selftest] 6) a dump with no files archive"
expect_not "missing files archive fails" verify "$work/c6" -- "$(pair "$work/c6" "$work/full.dump")"

echo "[selftest] 7) a truncated files archive"
cut_to "$work/files.tar" 40 "$work/trunc.tar"
expect_not "truncated files archive fails" verify "$work/c7" -- "$(pair "$work/c7" "$work/full.dump" "$work/trunc.tar")"

echo "[selftest] 8) files that cannot be read"
mkdir -p "$work/r8"
expect_not "the run fails" backup "$work/bk8" "$PATH_VAR=/nonexistent" BACKUP_RCLONE_REMOTE="$work/r8"
expect "the database still reached off-site" has "$work/r8/$STEM-2*.dump.gpg"

echo "[selftest] 9) a failing gpg"
# `set -e` does not reach into the command substitution of an assignment, so a
# failed gpg once logged `ok:` nightly with no artifact on disk.
mkdir -p "$work/shim"; printf '#!/bin/sh\nexit 1\n' > "$work/shim/gpg"; chmod +x "$work/shim/gpg"
expect_not "the run fails" backup "$work/bk9" PATH="$work/shim:$PATH"
expect_not "and does not log ok" grep -q 'backup: ok:' "$work/out"
expect_not "and leaves no .gpg behind" has "$work/bk9/*.gpg"

echo "[selftest] 10) the heartbeat means the backup left the box"
backup "$work/bk10" BACKUP_HEARTBEAT_CMD="touch $work/hb-local"
expect_not "a local-only run sends none" test -f "$work/hb-local"
expect "and says so" grep -q 'LOCAL ONLY' "$work/out"
expect "and still backs up" has "$work/bk10/$STEM-2*.dump.gpg"
mkdir -p "$work/r10"
backup "$work/bk10b" BACKUP_RCLONE_REMOTE="$work/r10" BACKUP_HEARTBEAT_CMD="touch $work/hb-remote"
expect "an off-site run sends it" test -f "$work/hb-remote"

if [ "$PRODUCT" = corsac ]; then
  echo "[selftest] 11) a readable archive, short one sealed PDF"
  docker exec "$src" tar -cf - -C /tmp/files --exclude=./nested/b.pdf . > "$work/short.tar"
  c11=$(pair "$work/c11" "$work/full.dump" "$work/short.tar")
  expect_not "a missing file_key fails" verify "$work/c11" -- "$c11"
  # Corsac keeps its files in Library once both keys are set; Library's own
  # backup then proves their bytes.
  mkdir -p "$work/lib" "$work/half"
  printf 'LIBRARY_ORIGIN=https://library.example.test\nLIBRARY_FILES_SECRET="selftest-files-secret-0123456789abcdef"\n' > "$work/lib/.env"
  printf 'LIBRARY_ORIGIN=https://library.example.test\n#LIBRARY_FILES_SECRET=\n' > "$work/half/.env"
  expect "with Library keeping the files it passes" verify "$work/c11" COMPOSE_DIR="$work/lib" -- "$c11"
  expect "and says how many it left to Library" grep -q 'the other 1 are kept in Vulpes Library' "$work/out"
  expect_not "and does not print the secret" grep -q selftest-files-secret "$work/out"
  expect_not "Library's origin alone excuses nothing" verify "$work/c11" COMPOSE_DIR="$work/half" -- "$c11"
fi

echo "[selftest] $PRODUCT: $pass_n passed, $fail_n failed"
[ "$fail_n" -eq 0 ]
