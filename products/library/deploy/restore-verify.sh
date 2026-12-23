#!/usr/bin/env bash
# shellcheck shell=bash disable=SC1091,SC2034,SC2154,SC2329  # facts and hooks for restore-drill.sh, sourced below
# Prove Library's newest backup restores, weekly, into a throwaway Postgres.
# The drill lives once in deploy/restore-drill.sh (scripts/restore-drill.sh in
# the repository, which says what it proves and how it is configured); this file
# is Library's facts for it.
#
# Cron (root), installed by the deploy and by `foxden init`:
#   50 3 * * 0 /opt/library/deploy/restore-verify.sh >> /var/log/library-restore-verify.log 2>&1
#
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply] | --print-pg-image
#
# A PATH names a library-*.dump.gpg, its manifest beside it. The off-site copy is
# the default only when LIBRARY_FILES_REMOTE is set too, and beside the dump the
# drill proves:
#   - the manifest backup.sh kept beside it names exactly the files the restored
#     database refers to, so the manifest is the dump's;
#   - every one of those files is in the copy. Locally each is read and must hash
#     to its name; off the box each must be listed, and SAMPLE of them (40) are
#     fetched and hashed.
# The verdict goes to BACKUP_DIR/last-drill too, for box-facts to show.

RV_NAME=Library
RV_PREFIX=library-restore-verify-
RV_LABEL=library
RV_ENV_PLAIN=yes
RV_ENV_KEYS='|LIBRARY_FILES_REMOTE|'
RV_OFFSITE_NEEDS=LIBRARY_FILES_REMOTE
PG_COMPOSE=docker-compose.deploy.yml PG_SERVICE=db
RV_SEALED_ONLY=yes
RV_STEM=library
RV_MIN_MIGRATIONS=8

rv_verdict() {
  [ -d "${BACKUP_DIR:-}" ] || return 0
  if printf 'at=%s result=%s detail=%s\n' "$(date -Is)" "$1" "$2" > "$BACKUP_DIR/.last-drill.tmp" 2>/dev/null; then
    mv -f "$BACKUP_DIR/.last-drill.tmp" "$BACKUP_DIR/last-drill" 2>/dev/null || true
  fi
}

rv_dump_ready() {
  manifest="${src%.dump.gpg}.manifest"
  copy="$BACKUP_DIR/files"
  if [ "$from" = offsite ]; then fetch "$(basename "$manifest")"; copy=$LIBRARY_FILES_REMOTE; fi
  [ -f "$manifest" ] || fail "$base has no manifest beside it ($(basename "$manifest")): backup.sh keeps them together"
}

rv_checks() {
  has_tables organisations users spaces pages versions blobs blob_refs doc_state doc_updates clashes file_texts job_outbox audit
  rows pages pages MIN_PAGES 0
  rows versions versions MIN_VERSIONS 0
  check_manifest
  check_files
}

check_manifest() {
  local objects=""
  # Every other product's files (0074) are referrers too, where the restored schema has them.
  [ "$(q "SELECT to_regclass('public.suite_objects') IS NOT NULL")" != t ] || objects=" UNION SELECT hash FROM suite_objects"
  q "SELECT hash FROM blob_refs UNION SELECT blob_hash FROM versions WHERE blob_hash IS NOT NULL$objects" | sort -u > "$work/referenced"
  sort -u "$manifest" > "$work/manifest"
  cmp -s "$work/referenced" "$work/manifest" && return 0
  log "the restored database refers to $(wc -l < "$work/referenced") file(s), the manifest names $(wc -l < "$work/manifest"):"
  diff "$work/manifest" "$work/referenced" | grep '^[<>]' | head -10 | sed 's/^/    /' || true
  fail "the manifest beside $base does not name the files its dump refers to"
}

check_files() {
  local h got bad=0 hashed=0 files
  files=$(wc -l < "$work/manifest")
  if [ "$from" = offsite ]; then
    rclone lsf -R --files-only "$copy/blobs" 2>/dev/null | sed 's|.*/||' | sort -u > "$work/listed" || fail "could not list $copy/blobs"
    while IFS= read -r h; do log "missing off the box: $h"; bad=$((bad + 1)); done < <(comm -23 "$work/manifest" "$work/listed")
    while IFS= read -r h; do
      got=$(rclone cat "$copy/blobs/${h:0:2}/$h" 2>/dev/null </dev/null | sha256sum | cut -d' ' -f1)
      hashed=$((hashed + 1))
      [ "$got" = "$h" ] || { log "off the box, $h hashes to $got"; bad=$((bad + 1)); }
    done < <(comm -12 "$work/manifest" "$work/listed" | shuf -n "${SAMPLE:-40}")
  else
    while IFS= read -r h; do
      if [ ! -f "$copy/blobs/${h:0:2}/$h" ]; then log "missing from the copy: $h"; bad=$((bad + 1)); continue; fi
      got=$(sha256sum < "$copy/blobs/${h:0:2}/$h" | cut -d' ' -f1)
      hashed=$((hashed + 1))
      [ "$got" = "$h" ] || { log "the copy of $h hashes to $got"; bad=$((bad + 1)); }
    done < "$work/manifest"
  fi
  [ "$bad" -eq 0 ] || fail "$bad of the $files file(s) the database refers to are missing or damaged in $copy"
  counted "$files files ($hashed hashed) from $copy"
}

. "$(dirname "$0")/restore-drill.sh"
