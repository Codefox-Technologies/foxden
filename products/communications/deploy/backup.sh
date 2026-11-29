#!/usr/bin/env bash

# shellcheck shell=bash disable=SC2034  # the BR_* facts are read by backup-restore.sh, sourced below
# Nightly encrypted, off-site backup for Culpeo Agent — the database AND the
# conversation attachments. The flow lives once in deploy/backup-restore.sh
# (scripts/backup-restore.sh in the repo, shared across the fleet); this file
# is Culpeo's facts for it.
#
# Cron (root), installed by the deploy:
#   50 1 * * * /opt/communications/deploy/backup.sh >> /var/log/communications-backup.log 2>&1
#
# **Two artifacts, because a pg_dump alone does not restore this product.**
# Attachments pasted into a conversation live on a local disk volume
# (STORAGE_DIR -> the `culpeo-data` volume) and the database stores only their
# storage keys. Restore the dump on its own and every screenshot a visitor
# sent is a link to nothing — which is the kind of loss you discover from a
# customer, not from a monitor.
#
# The files are read through the running `app` container rather than off the
# host, because they live in a Docker named volume: the host path is under
# /var/lib/docker/volumes/<project>_culpeo-data/_data, and hardcoding that
# means guessing the compose project prefix and reaching into Docker's own
# storage. `docker compose exec` is how this script already reaches Postgres.
#
# Configure in /opt/communications/.env (the same file compose reads):
#   BACKUP_PASSPHRASE_FILE=/opt/communications/secrets/backup.pass   # chmod 600, root-only
#   BACKUP_RCLONE_REMOTE=s3culpeo:culpeo-backups/db             # run `rclone config` first
#   BACKUP_KEEP_DAYS=14                                           # optional (default 14)
#   BACKUP_ALERT_CMD='curl -fsS -m10 https://hc-ping.com/<id>/fail'   # run on failure ($BACKUP_ALERT_MSG set)
#   BACKUP_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'    # run on success (dead-man's switch)

BR_ROLE=backup
BR_NOTIFY_FAIL_NAME=communications
BR_NOTIFY_LOCAL_NAME=communications
BR_PASSPHRASE_DEFAULT=/etc/foxden/communications-backup.pass
BR_PGUSER=communications
BR_PGDATABASE=communications
BR_DUMP_STEM=communications
BR_COMPOSE_FILE_DEFAULT=docker-compose.deploy.yml

# The attachments half, through the running app container.
BR_FILES_MODE=app
BR_FILES_STEM=communications-attachments
BR_FILES_NOUN=uploads
BR_FILES_PATH_DEFAULT=/data
BR_FILES_EMPTY_FMT='uploads archive is empty — is %s mounted in the %s container?'
BR_APP_SERVICE=app

BR_RETAIN_DUMP_GLOB='communications-*'
BR_RETAIN_FILES_GLOB='communications-attachments-*'
BR_OFFSITE_WORD=off-site

. "$(dirname "$0")/backup-restore.sh"
