#!/usr/bin/env bash
# shellcheck shell=bash disable=SC1091,SC2034,SC2154,SC2329  # facts and hooks for restore-drill.sh, sourced below
# Prove Corsac's newest backup restores, weekly, into a throwaway Postgres.
# The drill lives once in deploy/restore-drill.sh (scripts/restore-drill.sh in
# the repository, which says what it proves and how it is configured); this file
# is Corsac's facts for it.
#
# Cron (root), installed by the deploy and by `foxden init`:
#   30 2 * * 0 /opt/corsac/deploy/restore-verify.sh >> /var/log/corsac-restore-verify.log 2>&1
#
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply] | --print-pg-image

RV_NAME=Corsac
RV_PREFIX=corsac-verify-
RV_LABEL=corsac
RV_PASSPHRASE_DEFAULT=/etc/foxden/corsac-backup.pass
PG_COMPOSE=compose.prod.yaml PG_SERVICE=db
RV_STEM=corsac
RV_FINGERPRINT=seal_certificates
RV_MIN_TABLES=20
RV_MIN_MIGRATIONS=9
RV_FILES_STEM=corsac-data
RV_FILES_NOUN=artifact
RV_FILES_WORDS="stored objects"
RV_FILES_LOSE="every sealed PDF, every source upload and every signature image"
RV_FILES_MIN=MIN_DATA_FILES

rv_checks() {
  rows "seal certificates" seal_certificates MIN_SEAL_CERTIFICATES 1 "this database never booted, or the restore lost the seal identity"
}

# Is a key set, in the environment or in the last line of .env that names it?
env_set() {
  [ -n "${!1:-}" ] && return 0
  sed -n "s/^[[:space:]]*$1[[:space:]]*=//p" "$COMPOSE_DIR/.env" 2>/dev/null | tail -1 \
    | sed 's/[[:space:]]#.*//' | tr -d "\"'[:space:]" | grep -q .
}

# The check that matters most here: every file_key the restored database names
# has its bytes in the archive. A dump that restores perfectly is otherwise a
# catalogue of evidence nobody can produce.
#
# Once Corsac keeps its files in Vulpes Library (LIBRARY_FILES_SECRET and
# LIBRARY_ORIGIN both set), a key missing here is in Library's store, which
# Library's own backup proves; the drill says how many it left to Library.
rv_files_check() {
  local expected missing
  sed 's|^\./||' "$work/files.list" | grep -v '/$' | sort -u > "$work/keys.list" || true
  q "SELECT file_key FROM artifact_revisions
     UNION SELECT source_file_key FROM documents WHERE source_file_key IS NOT NULL
     UNION SELECT certificate_file_key FROM documents WHERE certificate_file_key IS NOT NULL" \
    | sed '/^$/d' | sort -u > "$work/expected.list"
  comm -23 "$work/expected.list" "$work/keys.list" > "$work/missing.list"
  expected=$(wc -l < "$work/expected.list" | tr -d ' ')
  missing=$(wc -l < "$work/missing.list" | tr -d ' ')
  if [ "$missing" -eq 0 ]; then
    counted "all $expected referenced file_keys present"
  elif env_set LIBRARY_FILES_SECRET && env_set LIBRARY_ORIGIN; then
    counted "$((expected - missing)) of $expected referenced file_keys in this archive and the other $missing are kept in Vulpes Library (whose own backup proves them, so they are not checked here)"
  else
    log "first missing keys:"; sed 's/^/    /' "$work/missing.list" | head -10
    fail "$missing of $expected file_keys in the restored database have no bytes in the archive: this backup restores a catalogue of evidence that cannot be produced"
  fi
}

. "$(dirname "$0")/restore-drill.sh"
