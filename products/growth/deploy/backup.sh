#!/usr/bin/env bash

# shellcheck shell=bash disable=SC2034  # the BR_* facts are read by backup-restore.sh, sourced below
# Nightly encrypted, off-site backup for Growth: the database AND the data
# volume. The flow lives once in deploy/backup-restore.sh
# (scripts/backup-restore.sh in the repo, shared across the fleet); this file
# is Growth's facts for it.
#
# Cron (root), installed by the deploy and by `foxden init`
# (tools/foxden/manifests/growth.yaml's backup.cron):
#   0 2 * * * /opt/growth/deploy/backup.sh >> /var/log/growth-backup.log 2>&1
#
# **Two artifacts, because a pg_dump alone does not restore this product.**
# The images a member uploads for their emails, while Growth keeps its own
# files, and a list waiting to be imported live on a local disk volume
# (STORAGE_DIR -> the `growth-data` volume); the database stores only their
# keys. Restore the dump on its own and every image in every email already
# sent is a link to nothing, which is the kind of loss you discover from a
# reader, not from a monitor. Linked to Library, new files are kept there and
# backed up with it; whatever is still on the volume is backed up here.
#
# The files are read through the running `app` container rather than off the
# host, because they live in a Docker named volume: the host path is under
# /var/lib/docker/volumes/<project>_growth-data/_data, and hardcoding that
# means guessing the compose project prefix and reaching into Docker's own
# storage. `docker compose exec` is how this script already reaches Postgres.
#
# Configure in /opt/growth/.env (the same file compose reads):
#   BACKUP_PASSPHRASE_FILE=/etc/foxden/growth-backup.pass       # chmod 600, root-only
#   BACKUP_RCLONE_REMOTE=s3growth:growth-backups/db             # run `rclone config` first
#   BACKUP_KEEP_DAYS=14                                         # optional (default 14)
#   BACKUP_ALERT_CMD='curl -fsS -m10 https://hc-ping.com/<id>/fail'   # run on failure ($BACKUP_ALERT_MSG set)
#   BACKUP_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'    # run on success (dead-man's switch)

BR_ROLE=backup
BR_NOTIFY_FAIL_NAME=growth
BR_NOTIFY_LOCAL_NAME=growth
BR_PASSPHRASE_DEFAULT=/etc/foxden/growth-backup.pass
BR_PGUSER=growth
BR_PGDATABASE=growth
BR_DUMP_STEM=growth
BR_COMPOSE_FILE_DEFAULT=docker-compose.deploy.yml

# The data volume's half, through the running app container.
BR_FILES_MODE=app
BR_FILES_STEM=growth-uploads
BR_FILES_NOUN=uploads
BR_FILES_PATH_DEFAULT=/data
BR_FILES_EMPTY_FMT='uploads archive is empty: is %s mounted in the %s container?'
BR_APP_SERVICE=app

BR_RETAIN_DUMP_GLOB='growth-*'
BR_RETAIN_FILES_GLOB='growth-uploads-*'
BR_OFFSITE_WORD=off-site

. "$(dirname "$0")/backup-restore.sh"
