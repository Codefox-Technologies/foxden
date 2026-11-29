#!/usr/bin/env bash

# shellcheck shell=bash disable=SC2034,SC2154  # the BR_* facts and the hooks' variables live in backup-restore.sh, sourced below
# Restore Corsac Sign from one of deploy/backup.sh's artifacts — the half of
# the backup design that `foxden backup restore` runs. The flow lives once in
# deploy/backup-restore.sh (scripts/backup-restore.sh in the repo, shared
# across the fleet); this file is Corsac's facts for it.
#
# Usage:
#   restore.sh <archive> [--dry-run]
#
#   <archive>   corsac-YYYYmmdd-HHMMSS.dump[.gpg] — the database half of a
#               backup.sh run. Its data sibling (corsac-data-<stamp>.tar[.gpg])
#               must sit beside it: a dump alone restores rows that point at
#               sealed artifacts, signature images and certificates which are
#               not there, which is why restore-verify.sh refuses the same pair.
#   --dry-run   print the plan and exit 0 without running docker at all.
#
# APP_SECRET must be the one the archive was made under (backup.sh's header):
# seal_certificates.encrypted_key_pem restores as unreadable ciphertext without
# it, and it is escrowed separately on purpose.

BR_ROLE=restore
BR_NOTIFY_FAIL_NAME=corsac
BR_NOTIFY_LOCAL_NAME=corsac
BR_PASSPHRASE_DEFAULT=/etc/foxden/corsac-backup.pass
BR_PGUSER=corsac
BR_PGDATABASE=corsac
BR_DUMP_STEM=corsac
BR_COMPOSE_FILE_DEFAULT=compose.prod.yaml
BR_FILES_MODE=app                 # the restore may run the app: a one-off container, not a live exec
BR_FILES_STEM=corsac-data
BR_FILES_PATH_DEFAULT=/data
BR_APP_SERVICE=app

BR_APP_SERVICES="app worker"          # every service holding a connection; db stays up (compose has no backup service since #2192)
BR_ARCHIVE_WORD="a Corsac"
BR_UP_PLAN_WORDS='migrate runs forward, then the rest'
BR_PRE_DB_ENCRYPT_FAIL='could not encrypt the pre-restore database copy — nothing was dropped'
BR_PRE_DB_PLACE_FAIL='could not encrypt the pre-restore database copy — nothing was dropped'
BR_R_FILES_NOUN=data
BR_R_FILES_LABEL=data
BR_LOSE_WORDS='every sealed artifact, signature image and certificate'
BR_PRE_COPY_NOUN='data volume'
BR_PRE_COPY_SHORT=data

# The same floors restore-verify.sh applies to its throwaway restore, applied
# here to the live one. Same names, same defaults, same override.
br_floor_defaults() {
  MIN_TABLES=${MIN_TABLES:-20}
  MIN_MIGRATIONS=${MIN_MIGRATIONS:-9}
  MIN_DATA_FILES=${MIN_DATA_FILES:-0}
}

br_floors_plan_line() {
  log "  7. require >= $MIN_TABLES tables, >= $MIN_MIGRATIONS migrations, >= $MIN_DATA_FILES data files on the live stack"
}

br_floor_checks() {
  # shellcheck disable=SC2086
  files=$($FILES_RUN -c 'find "$1" -type f | wc -l' sh "$BR_FILES_PATH" | tr -d '[:space:]') || fail "cannot count the restored data files"

  [ "${files:-0}"      -ge "$MIN_DATA_FILES" ]   || fail "the data volume holds ${files:-0} files (< $MIN_DATA_FILES)"
}

br_ok_log() {
  log "OK: restored $base — $tables tables, $migrations migrations applied, $files data files. Previous data kept at $(basename "$pre_db") + $(basename "$pre_files")."
}

. "$(dirname "$0")/backup-restore.sh" "$@"
