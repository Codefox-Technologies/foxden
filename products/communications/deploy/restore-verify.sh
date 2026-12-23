#!/usr/bin/env bash
# shellcheck shell=bash disable=SC1091,SC2034,SC2154,SC2329  # facts and hooks for restore-drill.sh, sourced below
# Prove Culpeo's newest backup restores, weekly, into a throwaway Postgres.
# The drill lives once in deploy/restore-drill.sh (scripts/restore-drill.sh in
# the repository, which says what it proves and how it is configured); this file
# is Culpeo's facts for it.
#
# Cron (root), installed by the deploy and by `foxden init`:
#   40 3 * * 0 /opt/communications/deploy/restore-verify.sh >> /var/log/communications-restore-verify.log 2>&1
#
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply] | --print-pg-image

RV_NAME=Communications
RV_PREFIX=communications-verify-
RV_LABEL=communications
RV_PASSPHRASE_DEFAULT=/etc/foxden/communications-backup.pass
PG_COMPOSE=docker-compose.deploy.yml PG_SERVICE=db
RV_STEM=communications
RV_FINGERPRINT=knowledge_chunks
RV_MIN_TABLES=20
RV_MIN_MIGRATIONS=14
RV_FILES_STEM=communications-attachments
RV_FILES_LOSE="every attachment a visitor or a member sent"

rv_checks() { rows users users MIN_USERS 1; }

. "$(dirname "$0")/restore-drill.sh"
