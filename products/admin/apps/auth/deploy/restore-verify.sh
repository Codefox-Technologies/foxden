#!/usr/bin/env bash
# shellcheck shell=bash disable=SC1091,SC2034,SC2154,SC2329  # facts and hooks for restore-drill.sh, sourced below
# Prove Codefox Admin's newest backup restores, weekly, into a throwaway Postgres.
# The drill lives once in deploy/restore-drill.sh (scripts/restore-drill.sh in
# the repository, which says what it proves and how it is configured); this file
# is Codefox Admin's facts for it.
#
# Cron (root), installed by the deploy and by `foxden init`:
#   0 3 * * 0 /opt/codefox-auth/deploy/restore-verify.sh >> /var/log/codefox-auth-restore-verify.log 2>&1
#
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply] | --print-pg-image

RV_NAME=Admin
RV_PREFIX=cfauth-verify-
RV_LABEL="admin"
RV_ALERT_NAME=codefox-auth
RV_PASSPHRASE_DEFAULT=/etc/foxden/management-backup.pass
PG_COMPOSE=docker-compose.deploy.yml PG_SERVICE=db
RV_PGUSER=auth
RV_PGDATABASE=codefox_auth
RV_STEM=codefox_auth
RV_FINGERPRINT=signing_keys
RV_MIN_TABLES=15
RV_MIN_MIGRATIONS=12

# A restore nobody could sign in to is not a backup of this product.
rv_checks() {
  rows orgs orgs MIN_ORGS 1
  rows identities identities MIN_IDENTITIES 1 "nobody could sign in to a restore of this"
  rows "live app grants" "app_grants WHERE revoked_at IS NULL" MIN_APP_GRANTS 1 "nobody in a restore of this could sign in to any product"
  rows "signing keys" signing_keys MIN_SIGNING_KEYS 0 "the keyring did not restore"
}

. "$(dirname "$0")/restore-drill.sh"
