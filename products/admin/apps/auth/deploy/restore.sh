#!/usr/bin/env bash

# shellcheck shell=bash disable=SC2034,SC2154  # the BR_* facts and the hooks' variables live in backup-restore.sh, sourced below
# Restore Codefox Admin from one of deploy/backup.sh's artifacts — the half of
# the backup design that `foxden backup restore` runs. The flow lives once in
# deploy/backup-restore.sh (scripts/backup-restore.sh in the repo, shared
# across the fleet); this file is Admin's facts for it. Admin is the simplest
# of the five because it has exactly ONE store — no file volume, nothing
# hanging off the rows. `pgdata` is the whole product.
#
# **APP_SECRET must be the one the archive was made under.** The dump carries
# `signing_keys.private_key_encrypted` as ciphertext wrapped from APP_SECRET;
# it restores perfectly under a different secret and is unreadable ever after
# (backup.sh's header, and why management.yaml's `regenerateSecrets` is
# empty). This script cannot check that — it restores rows, not secrets.
#
# Usage:
#   restore.sh <archive> [--dry-run]
#   restore.sh --offsite [--dry-run]
#
#   <archive>   codefox_auth-YYYYmmdd-HHMMSS.dump[.gpg], from deploy/backup.sh.
#   --offsite   instead of a path: download the newest codefox_auth-*.dump.gpg
#               from BACKUP_RCLONE_REMOTE into a private workdir and restore
#               that — the box-loss path, where no local copy survives.
#               It restores into THIS install dir's stack (COMPOSE_DIR); a
#               recovery drill runs it from a separate install on a separate
#               machine, never the live one.
#   --dry-run   print the plan and exit 0 without running docker at all.

BR_ROLE=restore
BR_NOTIFY_FAIL_NAME=codefox-auth
BR_NOTIFY_LOCAL_NAME="admin"
BR_PASSPHRASE_DEFAULT=/etc/foxden/management-backup.pass
BR_PGUSER=auth
BR_PGDATABASE=codefox_auth
BR_DUMP_STEM=codefox_auth
BR_COMPOSE_FILE_DEFAULT=docker-compose.deploy.yml

# No files half: the rows hang off nothing.
BR_FILES_MODE=none
BR_OFFSITE_RESTORE=yes          # --offsite: pull the newest archive from the remote first

BR_APP_SERVICES="app"           # the one service holding a connection; db stays up
BR_ARCHIVE_WORD="an Admin"
BR_UP_PLAN_WORDS='migrate runs forward, then app'
BR_PRE_DB_ENCRYPT_FAIL='could not encrypt the pre-restore copy — nothing was dropped'
BR_PRE_DB_PLACE_FAIL='could not place the pre-restore copy — nothing was dropped'

# The same floors restore-verify.sh applies to its throwaway restore, applied
# here to the live one. Same names, same defaults, same override.
br_floor_defaults() {
  MIN_TABLES=${MIN_TABLES:-15}
  MIN_MIGRATIONS=${MIN_MIGRATIONS:-12}
  MIN_ORGS=${MIN_ORGS:-1}
  MIN_IDENTITIES=${MIN_IDENTITIES:-1}
  MIN_SIGNING_KEYS=${MIN_SIGNING_KEYS:-0}
  MIN_APP_GRANTS=${MIN_APP_GRANTS:-1}
}

br_floors_plan_line() {
  log "  6. require >= $MIN_TABLES tables, >= $MIN_MIGRATIONS migrations, >= $MIN_ORGS orgs, >= $MIN_IDENTITIES identities, >= $MIN_APP_GRANTS live app grants, >= $MIN_SIGNING_KEYS signing keys on the live database"
}

br_plan_extra_notes() {
  log "  NOTE: APP_SECRET in $COMPOSE_DIR/.env must be the one the archive was made under, or the keyring restores as unreadable ciphertext"
}

br_floor_checks() {
  orgs=$(q "SELECT count(*) FROM orgs" 2>/dev/null) || fail "orgs table missing — restore incomplete"
  identities=$(q "SELECT count(*) FROM identities" 2>/dev/null) || fail "identities table missing — restore incomplete"
  keys=$(q "SELECT count(*) FROM signing_keys" 2>/dev/null) || fail "signing_keys table missing — the keyring did not restore"
  grants=$(q "SELECT count(*) FROM app_grants WHERE revoked_at IS NULL" 2>/dev/null) || fail "app_grants table missing — access records did not restore"

  [ "${orgs:-0}"       -ge "$MIN_ORGS" ]         || fail "orgs has ${orgs:-0} rows (< $MIN_ORGS) — data did not restore"
  [ "${identities:-0}" -ge "$MIN_IDENTITIES" ]   || fail "identities has ${identities:-0} rows (< $MIN_IDENTITIES) — nobody could sign in to this"
  [ "${keys:-0}"       -ge "$MIN_SIGNING_KEYS" ] || fail "signing_keys has ${keys:-0} rows (< $MIN_SIGNING_KEYS) — the keyring did not restore"
  [ "${grants:-0}"     -ge "$MIN_APP_GRANTS" ]   || fail "app_grants has ${grants:-0} live rows (< $MIN_APP_GRANTS) — nobody could sign in to any product"
}

br_ok_log() {
  log "OK: restored $base — $tables tables, $migrations migrations applied, $orgs orgs, $identities identities, $keys signing keys, $grants live app grants. Previous data kept at $(basename "$pre_db")."
}

. "$(dirname "$0")/backup-restore.sh" "$@"
