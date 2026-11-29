#!/usr/bin/env bash

# shellcheck shell=bash disable=SC2034  # the BR_* facts are read by backup-restore.sh, sourced below
# Nightly encrypted, off-box backup for Corsac — the database AND the artifact
# volume. The flow lives once in deploy/backup-restore.sh
# (scripts/backup-restore.sh in the repo, shared across the fleet); this file
# is Corsac's facts for it. The schedule is /etc/cron.d/corsac-backup,
# installed by corsac-deploy.yml (the slot lives there, not in this header).
#
# **Two artifacts, because a pg_dump alone does not restore this product.**
# Every uploaded source PDF, every sealed artifact revision, every signature
# image and every generated certificate lives in the `corsac-data` Docker
# volume; the database stores only their `file_key`s. Restore the dump on its
# own and `artifact_revisions` is a catalogue of evidence whose bytes are gone
# — a sealed document that cannot be produced is not evidence at all.
#
# The volume is read through a throwaway `alpine` container mounting it
# read-only, NOT through `docker compose exec app`: a backup must not depend on
# the app container being up, and this is the same incantation the runbook's
# manual recipe already uses. **The volume name is namespaced by the compose
# project** — `corsac_corsac-data`, not `corsac-data`.
#
# This does NOT replace the compose `backup` service's nightly
# corsac-YYYY-MM-DD.sql.gz (protection against a bad migration, local only).
# The retention globs below are disjoint from it and from the deploy's
# pre-deploy-*.gz, so neither prunes the other (which is why the dump glob is
# `corsac-2*`, not `corsac-*`).
#
# Configure in /opt/corsac/.env (the same file compose reads):
#   BACKUP_PASSPHRASE_FILE=/opt/corsac/secrets/backup.pass  # chmod 600, root-only
#   BACKUP_RCLONE_REMOTE=s3corsac:acme-corsac-backups       # run `rclone config` first
#   BACKUP_KEEP_DAYS=14                                     # optional (default 14)
#   BACKUP_ALERT_CMD='curl -fsS -m10 https://hc-ping.com/<id>/fail'   # on failure ($BACKUP_ALERT_MSG set)
#   BACKUP_HEARTBEAT_CMD='curl -fsS -m10 https://hc-ping.com/<id>'    # on success (dead-man's switch)
#
# **The passphrase file must NOT live under /opt/corsac.** The deploy workflow
# rsyncs the product tree with `-aL --delete`, which erases anything hand-made
# there that is not on its exclude list. `secrets/` is now on that list
# (.github/workflows/corsac-deploy.yml) so /opt/corsac/secrets/backup.pass
# survives — but a file anywhere else under /opt/corsac disappears on the next
# deploy, silently, and the first symptom is an unencrypted backup that never
# ships.
#
# APP_SECRET is deliberately NOT in these artifacts. It wraps
# seal_certificates.encrypted_key_pem, so a restore without it is ciphertext
# nobody can open — but putting it beside the ciphertext it protects defeats
# the wrapping. It is escrowed separately.

BR_ROLE=backup
BR_NOTIFY_FAIL_NAME=corsac
BR_NOTIFY_LOCAL_NAME=corsac
BR_PASSPHRASE_DEFAULT=/etc/foxden/corsac-backup.pass
BR_PGUSER=corsac
BR_PGDATABASE=corsac
BR_DUMP_STEM=corsac
BR_COMPOSE_FILE_DEFAULT=compose.prod.yaml

# The artifact volume, through a throwaway container mounting it read-only.
BR_FILES_MODE=volume
BR_FILES_STEM=corsac-data
BR_FILES_NOUN=artifact
BR_FILES_PATH_DEFAULT=/data
BR_FILES_EMPTY_FMT='artifact archive is empty — is the %s volume present?'
BR_DATA_VOLUME=corsac_corsac-data
BR_VOLUME_IMAGE=alpine

# corsac-2*, not corsac-*: disjoint from the compose backup service's
# corsac-YYYY-MM-DD.sql.gz and the deploy's pre-deploy-*.gz.
BR_RETAIN_DUMP_GLOB='corsac-2*'
BR_RETAIN_FILES_GLOB='corsac-data-*'
BR_OFFSITE_WORD=off-box

. "$(dirname "$0")/backup-restore.sh"
