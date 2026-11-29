#!/usr/bin/env bash

# shellcheck shell=bash disable=SC2034  # the BR_* facts are read by backup-restore.sh, sourced below
# Nightly encrypted, off-site backup for the CRM — the database AND the files.
# The flow lives once in deploy/backup-restore.sh (scripts/backup-restore.sh
# in the repo, shared across the fleet); this file is Fennec's facts for it.
#
# Cron (root), installed by the deploy. Both streams go to the log — this box
# runs no MTA, so cron's MAILTO is a mail spool nobody reads; the log is the
# record and BACKUP_ALERT_CMD is the active channel:
#   15 1 * * * /opt/codefox-crm/deploy/backup.sh >> /var/log/codefox-crm-backup.log 2>&1
#
# **Two artifacts, because a pg_dump alone does not restore this product.**
# Proposals and partner agreements are uploaded to a local disk volume
# (/app/uploads -> the `proposals-data` volume) and the database stores only
# their generated on-disk names. Restore the dump on its own and every
# proposal and every signed partner agreement in the CRM is a link to nothing —
# which is the kind of loss you discover from a customer, not from a monitor.
#
# The files are read through the running `app` container rather than off the
# host, because they live in a Docker named volume: the host path is under
# /var/lib/docker/volumes/<project>_proposals-data/_data, and hardcoding that
# means guessing the compose project prefix and reaching into Docker's own
# storage. `docker compose exec` is how this script already reaches Postgres.
# `mcp` mounts the same volume to write a client's documents under documents/
# (21 Oct 2026), so one tar of it covers both.
#
# `acquisition-spool` is deliberately NOT backed up: it is the Python worker's
# in-flight queue, rebuilt from the campaigns in the database.
#
# Configure in /opt/codefox-crm/.env (the same file compose reads). Each note
# sits on a line of its own, so any line here can be copied into .env as is:
#   # chmod 600, root-only (blank: /etc/foxden/fennec-backup.pass if present)
#   BACKUP_PASSPHRASE_FILE=/opt/codefox-crm/secrets/backup.pass
#   # run `rclone config` first
#   BACKUP_RCLONE_REMOTE=r2:<bucket>/fennec
#   # optional (default 14)
#   BACKUP_KEEP_DAYS=14
#   # run on failure ($BACKUP_ALERT_MSG set)
#   BACKUP_ALERT_CMD='curl -fsS -m10 https://hc-ping.com/<id>/fail'
#   # run on success (dead-man's switch)
#   BACKUP_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'
#
# gpg symmetric (not age): gpg is already on the box, gives authenticated
# encryption, and a dump is decryptable anywhere with just the passphrase.

BR_ROLE=backup
BR_NOTIFY_FAIL_NAME=codefox-crm          # the failure alert names the stack
BR_NOTIFY_LOCAL_NAME=fennec              # the local-only alert names the product
BR_PASSPHRASE_DEFAULT=/etc/foxden/fennec-backup.pass
BR_PGUSER=crm
BR_PGDATABASE=codefox_crm
BR_DUMP_STEM=codefox_crm                 # artifacts: codefox_crm-<stamp>.dump[.gpg]
BR_COMPOSE_FILE_DEFAULT=docker-compose.deploy.yml

# The uploads half, through the running app container.
BR_FILES_MODE=app
BR_FILES_STEM=codefox_crm-uploads        # the sibling: codefox_crm-uploads-<stamp>.tar[.gpg]
BR_FILES_NOUN=uploads
BR_FILES_PATH_DEFAULT=/app/uploads
BR_FILES_EMPTY_FMT='uploads archive is empty — is %s mounted in the %s container?'
BR_APP_SERVICE=app

BR_RETAIN_DUMP_GLOB='codefox_crm-*'
BR_RETAIN_FILES_GLOB='codefox_crm-uploads-*'
BR_OFFSITE_WORD=off-site

. "$(dirname "$0")/backup-restore.sh"
