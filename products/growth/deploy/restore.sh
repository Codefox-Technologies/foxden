#!/usr/bin/env bash

# shellcheck shell=bash disable=SC2034,SC2154  # the BR_* facts and the hooks' variables live in backup-restore.sh, sourced below
# Restore Growth from one of deploy/backup.sh's artifacts: the half of the
# backup design that `foxden backup restore` runs. The flow lives once in
# deploy/backup-restore.sh (scripts/backup-restore.sh in the repo, shared
# across the fleet); this file is Growth's facts for it.
#
# Usage:
#   restore.sh <archive> [--dry-run]
#
#   <archive>   growth-YYYYmmdd-HHMMSS.dump[.gpg], the database half of a
#               backup.sh run. Its uploads sibling
#               (growth-uploads-<stamp>.tar[.gpg]) must sit beside it: a dump
#               alone restores rows that point at uploaded images which are not
#               there, which is why restore-verify.sh refuses the same pair.
#   --dry-run   print the plan and exit 0 without running docker at all.
#
# APP_SECRET must be the one the backup was taken under, or that one must be in
# APP_SECRET_PREVIOUS: every unsubscribe, preferences and tracked link already in
# someone's inbox is signed with it.

BR_ROLE=restore
BR_NOTIFY_FAIL_NAME=growth
BR_NOTIFY_LOCAL_NAME=growth
BR_PASSPHRASE_DEFAULT=/etc/foxden/growth-backup.pass
BR_PGUSER=growth
BR_PGDATABASE=growth
BR_DUMP_STEM=growth
BR_COMPOSE_FILE_DEFAULT=docker-compose.deploy.yml
BR_FILES_MODE=app
BR_FILES_STEM=growth-uploads
BR_FILES_PATH_DEFAULT=/data
BR_APP_SERVICE=app

BR_APP_SERVICES="app worker sender"   # every service holding a connection; db stays up
BR_ARCHIVE_WORD="a Growth"
BR_UP_PLAN_WORDS='migrate runs forward, then the rest'
BR_PRE_DB_ENCRYPT_FAIL='could not encrypt the pre-restore database copy: nothing was dropped'
BR_PRE_DB_PLACE_FAIL='could not encrypt the pre-restore database copy: nothing was dropped'
BR_R_FILES_NOUN=uploads
BR_R_FILES_LABEL=uploads
BR_LOSE_WORDS='every uploaded image and every list waiting to import'
BR_PRE_COPY_NOUN=uploads
BR_PRE_COPY_SHORT=uploads

# The same floors restore-verify.sh applies to its throwaway restore, applied
# here to the live one. Same names, same defaults, same override.
br_floor_defaults() {
  MIN_TABLES=${MIN_TABLES:-30}
  MIN_MIGRATIONS=${MIN_MIGRATIONS:-16}
  MIN_USERS=${MIN_USERS:-1}
  MIN_UPLOAD_FILES=${MIN_UPLOAD_FILES:-0}
}

br_floors_plan_line() {
  log "  7. require >= $MIN_TABLES tables, >= $MIN_MIGRATIONS migrations, >= $MIN_USERS users, >= $MIN_UPLOAD_FILES files on the live stack"
}

br_floor_checks() {
  users=$(q "SELECT count(*) FROM users" 2>/dev/null) || fail "users table missing: restore incomplete"
  # shellcheck disable=SC2086
  files=$($FILES_RUN -c 'find "$1" -type f | wc -l' sh "$BR_FILES_PATH" | tr -d '[:space:]') || fail "cannot count the restored uploads"

  [ "${users:-0}"      -ge "$MIN_USERS" ]        || fail "users has ${users:-0} rows (< $MIN_USERS): data did not restore"
  [ "${files:-0}"      -ge "$MIN_UPLOAD_FILES" ] || fail "uploads holds ${files:-0} files (< $MIN_UPLOAD_FILES)"
}

br_ok_log() {
  log "OK: restored $base: $tables tables, $migrations migrations applied, $users users, $files uploaded files. Previous data kept at $(basename "$pre_db") + $(basename "$pre_files")."
}

. "$(dirname "$0")/backup-restore.sh" "$@"
