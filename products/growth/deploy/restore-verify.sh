#!/usr/bin/env bash
# shellcheck shell=bash disable=SC1091,SC2034,SC2154,SC2329  # facts and hooks for restore-drill.sh, sourced below
# Prove Swift's newest backup restores, weekly, into a throwaway Postgres.
# The drill lives once in deploy/restore-drill.sh (scripts/restore-drill.sh in
# the repository, which says what it proves and how it is configured); this file
# is Swift's facts for it.
#
# Cron (root), installed by the deploy and by `foxden init`:
#   0 4 * * 0 /opt/growth/deploy/restore-verify.sh >> /var/log/growth-restore-verify.log 2>&1
#
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply] | --print-pg-image

RV_NAME=Growth
RV_PREFIX=growth-verify-
RV_LABEL=growth
RV_PASSPHRASE_DEFAULT=/etc/foxden/growth-backup.pass
PG_COMPOSE=docker-compose.deploy.yml PG_SERVICE=db
RV_STEM=growth
RV_FINGERPRINT=campaign_recipients
RV_MIN_TABLES=30
RV_MIN_MIGRATIONS=16
RV_FILES_STEM=growth-uploads
RV_FILES_LOSE="every uploaded image"

rv_checks() { rows users users MIN_USERS 1; }

. "$(dirname "$0")/restore-drill.sh"
