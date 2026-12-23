#!/usr/bin/env bash
# shellcheck shell=bash disable=SC1091,SC2034,SC2154,SC2329  # facts and hooks for restore-drill.sh, sourced below
# Prove Sechura's newest backup restores, weekly, into a throwaway Postgres.
# The drill lives once in deploy/restore-drill.sh (scripts/restore-drill.sh in
# the repository, which says what it proves and how it is configured); this file
# is Sechura's facts for it.
#
# Cron (root), installed by the deploy and by `foxden init`:
#   30 2 * * 0 /opt/sechura/deploy/restore-verify.sh >> /var/log/sechura-restore-verify.log 2>&1
#
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply] | --print-pg-image

RV_NAME=Sechura
RV_PREFIX=sechura-verify-
RV_LABEL=sechura
RV_ENV_PLAIN=yes
PG_COMPOSE=docker-compose.deploy.yml PG_SERVICE=db
RV_STEM=sechura
RV_MIN_TABLES=80
RV_MIN_MIGRATIONS=30
RV_FILES_STEM=sechura-data
RV_FILES_LOSE="every file on every record"

# Roles are not in a -Fc dump, but since migration 0039 the schema names them:
# its row-security policies are `TO wl_app`, and the grants that let the app and
# the portal in are what the dump's privileges carry. So the four roles are made
# first (NOLOGIN, as lib/db/roles.sql makes them) and the privileges restored.
RV_PRIVILEGES=yes
rv_before_restore() {
  local r
  for r in wl_owner wl_ddl wl_app wl_portal; do
    q "CREATE ROLE $r NOLOGIN" >/dev/null || fail "could not make the database roles on the throwaway db"
  done
}

rv_checks() {
  # At least the System principal and the first admin.
  rows principals principal MIN_USERS 2
  # A dump taken under the roles must bring their grants back: the app reads and
  # writes, the portal reads none of the staff tables.
  if [ "$(q "SELECT count(*) FROM schema_migrations WHERE name LIKE '0039\\_%'")" = 1 ]; then
    [ "$(q "SELECT has_table_privilege('wl_app', 'principal', 'SELECT') AND has_table_privilege('wl_app', 'principal', 'INSERT')")" = t ] \
      || fail "the app's role (wl_app) has no rights on the restored tables: the dump's privileges did not come back"
    [ "$(q "SELECT has_table_privilege('wl_portal', 'principal', 'SELECT')")" = f ] \
      || fail "the portal's role (wl_portal) can read the staff tables on the restore"
    counted "wl_app reads and writes, wl_portal reads no staff table"
  fi
}

. "$(dirname "$0")/restore-drill.sh"
