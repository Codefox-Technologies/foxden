#!/usr/bin/env bash

# shellcheck shell=bash disable=SC2034,SC2154  # the BR_* facts and the hooks' variables live in backup-restore.sh, sourced below
# Restore the CRM from one of deploy/backup.sh's artifacts — the half of the
# backup design that `foxden backup restore` runs. The flow lives once in
# deploy/backup-restore.sh (scripts/backup-restore.sh in the repo, shared
# across the fleet); this file is Fennec's facts for it.
#
# Usage:
#   restore.sh <archive> [--dry-run]
#
#   <archive>   codefox_crm-YYYYmmdd-HHMMSS.dump[.gpg] — the database half of a
#               backup.sh run. Its uploads sibling
#               (codefox_crm-uploads-<stamp>.tar[.gpg]) must sit beside it, or
#               be on BACKUP_RCLONE_REMOTE, where backup.sh ships the pair — it
#               is then fetched in beside the dump first. A dump alone restores
#               rows that point at proposals and partner agreements which are
#               not there, which is why restore-verify.sh refuses the same pair.
#   --dry-run   print the plan and exit 0 without running docker at all. A
#               sibling on the remote is still fetched: it is ciphertext, the
#               real run needs it, and a plan naming a file nobody fetched
#               proves nothing.
#
# After the restore, `up -d` migrates forward over the restored schema (an
# older archive on a newer image is the normal case), then makes the runtime
# login fennec_app again and re-grants it (the dump is restored
# --no-privileges, and the database was recreated).

BR_ROLE=restore
BR_NOTIFY_FAIL_NAME=codefox-crm
BR_NOTIFY_LOCAL_NAME=fennec
BR_PASSPHRASE_DEFAULT=/etc/foxden/fennec-backup.pass
BR_PGUSER=crm
BR_PGDATABASE=codefox_crm
BR_DUMP_STEM=codefox_crm
BR_COMPOSE_FILE_DEFAULT=docker-compose.deploy.yml
BR_FILES_MODE=app
BR_FILES_STEM=codefox_crm-uploads
BR_FILES_PATH_DEFAULT=/app/uploads
BR_APP_SERVICE=app

BR_APP_SERVICES="app worker"   # every service holding a connection (worker only behind its profile); db stays up
BR_ARCHIVE_WORD="a CRM"
BR_UP_PLAN_WORDS='migrate runs forward, then the rest'
BR_PRE_DB_ENCRYPT_FAIL='could not encrypt the pre-restore database copy — nothing was dropped'
BR_PRE_DB_PLACE_FAIL='could not encrypt the pre-restore database copy — nothing was dropped'
BR_R_FILES_NOUN=uploads
BR_R_FILES_LABEL=uploads
BR_LOSE_WORDS='every proposal and partner agreement'
BR_PRE_COPY_NOUN=uploads
BR_PRE_COPY_SHORT=uploads
BR_SIBLING_FETCH=yes                 # a missing uploads sibling is fetched from the remote
BR_OVERLAY_TELL=docker-compose.foxden.yml   # staged by `foxden init`; `up -d` needs it too
# A floor a box keeps in .env binds the live restore as it binds the drill.
BR_RESTORE_ENV_EXTRA_KEYS='|MIN_TABLES|MIN_MIGRATIONS|MIN_USERS|MIN_LEADS|MIN_DEALS|MIN_CONTACTS|MIN_UPLOAD_FILES'

# The same floors restore-verify.sh applies to its throwaway restore, applied
# here to the live one. Same names, same defaults, same override.
br_floor_defaults() {
  MIN_TABLES=${MIN_TABLES:-30}
  MIN_MIGRATIONS=${MIN_MIGRATIONS:-9}
  MIN_USERS=${MIN_USERS:-1}
  MIN_LEADS=${MIN_LEADS:-0}
  MIN_DEALS=${MIN_DEALS:-0}
  MIN_CONTACTS=${MIN_CONTACTS:-0}
  MIN_UPLOAD_FILES=${MIN_UPLOAD_FILES:-0}
}

br_floors_plan_line() {
  log "  7. require >= $MIN_TABLES tables, >= $MIN_MIGRATIONS migrations, >= $MIN_USERS users, >= $MIN_LEADS leads, >= $MIN_DEALS deals, >= $MIN_CONTACTS contacts, >= $MIN_UPLOAD_FILES files on the live stack"
}

br_floor_checks() {
  users=$(q "SELECT count(*) FROM users" 2>/dev/null) || fail "users table missing — restore incomplete"
  leads=$(q "SELECT count(*) FROM leads" 2>/dev/null) || fail "leads table missing — restore incomplete"
  deals=$(q "SELECT count(*) FROM deals" 2>/dev/null) || fail "deals table missing — restore incomplete"
  contacts=$(q "SELECT count(*) FROM contacts" 2>/dev/null) || fail "contacts table missing — restore incomplete"
  # The runtime login the app and worker connect as: the migrate one-shot
  # re-grants it on every `up -d`. Without its grants the stack is up and every
  # page is refused, so say so here, by name, rather than leave it to the
  # health check.
  grants=$(q "SELECT has_database_privilege('fennec_app', current_database(), 'CONNECT') AND has_table_privilege('fennec_app', 'users', 'SELECT, INSERT, UPDATE, DELETE')" 2>/dev/null) \
    || fail "role fennec_app is missing: the migrate one-shot did not make it (is FENNEC_DB_APP_PASSWORD in .env? docker compose logs migrate)"
  # shellcheck disable=SC2086
  files=$($FILES_RUN -c 'find "$1" -type f | wc -l' sh "$BR_FILES_PATH" | tr -d '[:space:]') || fail "cannot count the restored uploads"

  [ "${users:-0}"      -ge "$MIN_USERS" ]        || fail "users has ${users:-0} rows (< $MIN_USERS) — data did not restore"
  [ "${leads:-0}"      -ge "$MIN_LEADS" ]        || fail "leads has ${leads:-0} rows (< $MIN_LEADS) — data did not restore"
  [ "${deals:-0}"      -ge "$MIN_DEALS" ]        || fail "deals has ${deals:-0} rows (< $MIN_DEALS) — data did not restore"
  [ "${contacts:-0}"   -ge "$MIN_CONTACTS" ]     || fail "contacts has ${contacts:-0} rows (< $MIN_CONTACTS) — data did not restore"
  [ "${files:-0}"      -ge "$MIN_UPLOAD_FILES" ] || fail "uploads holds ${files:-0} files (< $MIN_UPLOAD_FILES)"
  [ "$grants" = "t" ]                           || fail "fennec_app cannot read and write the restored tables: the migrate one-shot did not re-grant it (docker compose logs migrate)"
}

br_ok_log() {
  log "OK: restored $base — $tables tables, $migrations migrations applied, $users users, $leads leads, $deals deals, $contacts contacts, $files uploaded files. Previous data kept at $(basename "$pre_db") + $(basename "$pre_files")."
}

. "$(dirname "$0")/backup-restore.sh" "$@"
