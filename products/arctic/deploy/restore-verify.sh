#!/usr/bin/env bash
# shellcheck shell=bash disable=SC1091,SC2034,SC2154,SC2329  # facts and hooks for restore-drill.sh, sourced below
# Prove Arctic's newest backup restores, weekly, into a throwaway Postgres.
# The drill lives once in deploy/restore-drill.sh (scripts/restore-drill.sh in
# the repository, which says what it proves and how it is configured); this file
# is Arctic's facts for it.
#
# Cron (root), installed by the deploy and by `foxden init`:
#   10 3 * * 0 /opt/codefox-recall/deploy/restore-verify.sh >> /var/log/codefox-recall-restore-verify.log 2>&1
#
#   restore-verify.sh [PATH | --offsite | --local]
#   restore-verify.sh --cleanup-leaked [--apply] | --print-pg-image
#
# deploy/restore.sh, which puts a snapshot back, runs these same checks first.

RV_NAME=Arctic
RV_PREFIX=arctic-restore-verify-
RV_LABEL=arctic
# The stack's own name: one box can run more than one Arctic.
RV_ALERT_NAME=$(basename "${COMPOSE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}")
RV_ENV_PLAIN=yes
PG_IMAGE=${PG_IMAGE:-${BACKUP_PG_IMAGE:-}} # Arctic's older name for the override
PG_COMPOSE=docker-compose.yml PG_SERVICE=db
RV_STEM=recall
RV_EXT=pgdump
RV_FINGERPRINT=transcript_segments
RV_MIN_TABLES=20
# The db service's locale (docker-compose.yml), so a restored dump sorts and
# searches as it does live. Keep the two in step.
RV_INITDB_ARGS="--encoding=UTF8 --locale-provider=builtin --builtin-locale=C.UTF-8"

rv_checks() {
  rows users users MIN_USERS 1 "nobody could sign in to a restore of this"
  rows meetings meetings MIN_MEETINGS 1 "the product's actual content did not restore"
  rows "transcript segments" transcript_segments MIN_SEGMENTS 0
}

. "$(dirname "$0")/restore-drill.sh"
