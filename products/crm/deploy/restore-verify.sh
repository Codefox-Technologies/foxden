#!/usr/bin/env bash
# shellcheck shell=bash disable=SC1091,SC2034,SC2154,SC2329  # facts and hooks for restore-drill.sh, sourced below
# Prove Fennec's newest backup restores, weekly, into a throwaway Postgres.
# The drill lives once in deploy/restore-drill.sh (scripts/restore-drill.sh in
# the repository, which says what it proves and how it is configured); this file
# is Fennec's facts for it.
#
# Cron (root), installed by the deploy and by `foxden init`:
#   30 2 * * 0 /opt/codefox-crm/deploy/restore-verify.sh >> /var/log/codefox-crm-restore-verify.log 2>&1
#
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply] | --print-pg-image

RV_NAME=Fennec
RV_PREFIX=cfcrm-verify-
RV_LABEL=crm
RV_ALERT_NAME=codefox-crm
RV_PASSPHRASE_DEFAULT=/etc/foxden/fennec-backup.pass
PG_COMPOSE=docker-compose.deploy.yml PG_SERVICE=db
RV_PGDATABASE=codefox_crm
RV_STEM=codefox_crm
RV_FINGERPRINT=pipeline_stages
RV_MIN_TABLES=30
RV_MIN_MIGRATIONS=9
RV_FILES_STEM=codefox_crm-uploads
RV_FILES_LOSE="every proposal and partner agreement"

# The tables a sales team would miss. Their floors are 0 until the box sets
# them in .env, but the counts are said at any value, so a drill that restored
# an empty CRM shows it.
rv_checks() {
  rows users users MIN_USERS 1
  rows leads leads MIN_LEADS 0
  rows deals deals MIN_DEALS 0
  rows contacts contacts MIN_CONTACTS 0
}

. "$(dirname "$0")/restore-drill.sh"
