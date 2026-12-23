#!/usr/bin/env bash
# shellcheck shell=bash disable=SC1091,SC2034,SC2154,SC2329  # facts and hooks for restore-drill.sh, sourced below
# Prove Pampas's newest backup restores, weekly, into a throwaway Postgres.
# The drill lives once in deploy/restore-drill.sh (scripts/restore-drill.sh in
# the repository, which says what it proves and how it is configured); this file
# is Pampas's facts for it.
#
# Cron (root), installed by the deploy and by `foxden init`:
#   30 2 * * 0 /opt/pampas/deploy/restore-verify.sh >> /var/log/pampas-restore-verify.log 2>&1
#
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply] | --print-pg-image

RV_NAME=Pampas
RV_PREFIX=pampas-verify-
RV_LABEL=pampas
RV_PASSPHRASE_DEFAULT=/etc/foxden/pampas-backup.pass
PG_COMPOSE=docker-compose.deploy.yml PG_SERVICE=db
RV_STEM=pampas
RV_FINGERPRINT=form_versions
RV_MIN_TABLES=20
RV_MIN_MIGRATIONS=9
RV_FILES_STEM=pampas-uploads
RV_FILES_LOSE="every respondent upload and signature"

rv_checks() { rows users users MIN_USERS 1; }

. "$(dirname "$0")/restore-drill.sh"
