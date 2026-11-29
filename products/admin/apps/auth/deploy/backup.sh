#!/usr/bin/env bash

# shellcheck shell=bash disable=SC2034  # the BR_* facts are read by backup-restore.sh, sourced below
# Nightly encrypted, off-site backup for Codefox Admin — the identity database.
# The flow lives once in deploy/backup-restore.sh (scripts/backup-restore.sh
# in the repo, shared across the fleet); this file is Admin's facts for it.
# Admin is the simplest of the five because it has exactly ONE store: there is
# no file volume, no object bucket, nothing hanging off the rows. `pgdata` is
# the whole product.
#
# THIS DATABASE IS THE IDENTITY CROWN JEWEL. Losing it loses every org, every
# grant and the signing keyring — for all products at once. The previous
# version of this file said it "ships with a backup from day one for that
# reason"; on 2026-08-23 the box had /opt/codefox-auth/backups missing
# entirely, no cron anywhere, and not one dump ever taken. Nothing installed
# the schedule. That is why the schedule now ships from admin-deploy.yml
# rather than from a comment asking a human to add a crontab line:
#   30 1 * * * /opt/codefox-auth/deploy/backup.sh >> /var/log/codefox-auth-backup.log 2>&1
# (01:30, staggered off Fennec's 01:15, Pulse's 01:20 and Corsac's 01:25 so no
# two pg_dumps overlap on the shared box.)
#
# Configure in /opt/codefox-auth/.env (the same file compose reads):
#   BACKUP_PASSPHRASE_FILE=/etc/codefox-auth/backup.pass        # chmod 600, root-only
#   BACKUP_RCLONE_REMOTE=s3auth:acme-auth-backups               # run `rclone config` first
#   BACKUP_KEEP_DAYS=14                                         # optional (default 14)
#   BACKUP_ALERT_CMD='curl -fsS -m10 https://hc-ping.com/<id>/fail'   # on failure ($BACKUP_ALERT_MSG set)
#   BACKUP_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'    # on success (dead-man's switch)
#
# The passphrase lives outside /opt/codefox-auth by convention, matching Pulse.
# Admin's deploy only scp's a compose file (no `rsync --delete`), so a file
# under the stack directory would survive today — but the convention is what
# stops the next person from relying on that and losing every backup to a
# deploy shape change nobody connected to encryption.
#
# **RESTORING: `APP_SECRET` is not in here, and that is deliberate.** The dump
# contains `signing_keys.private_key_encrypted`, AES-256-GCM under a key
# derived from APP_SECRET. A restore into a deployment with a DIFFERENT
# APP_SECRET cannot decrypt the keyring — every stored key is lost and the
# service must mint a new one, invalidating assertions in flight. Escrow
# APP_SECRET separately, with the same care as these dumps and never beside
# them (Corsac's runbook §6 documents the same reasoning and the 1Password
# procedure to copy).
#
# **The passphrase must also live off this box.** Every artifact off-site is
# ciphertext under it, so a copy that exists only in BACKUP_PASSPHRASE_FILE
# dies with the box and takes every remote backup with it.

BR_ROLE=backup
BR_NOTIFY_FAIL_NAME=codefox-auth
BR_NOTIFY_LOCAL_NAME="admin"
BR_PASSPHRASE_DEFAULT=/etc/foxden/management-backup.pass
BR_PGUSER=auth
BR_PGDATABASE=codefox_auth
BR_DUMP_STEM=codefox_auth
BR_COMPOSE_FILE_DEFAULT=docker-compose.deploy.yml

# No files half: the rows hang off nothing.
BR_FILES_MODE=none
# A failed upload FAILS the run: this half decides whether box loss is
# survivable, and "run FAILED rc=1" without the reason is worse than the
# retry the next night.
BR_OFFSITE_FAIL=yes
BR_RETAIN_DUMP_GLOB='codefox_auth-*'
BR_OFFSITE_WORD=off-site

. "$(dirname "$0")/backup-restore.sh"
