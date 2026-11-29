---
title: Corsac settings
type: reference
generated: tools/foxden/manifests/corsac.yaml
order: 10
---

# Corsac settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Corsac's `.env` file on your server, 60 in all: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks |
| --- | --- | --- |
| `ORG_NAME` |  | Organisation name (shown in the app and on outbound email) |
| `UPDATER_REGISTRY_USERNAME` |  | Registry username (from Codefox) |
| `UPDATER_REGISTRY_TOKEN` | Yes | Registry pull token |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret |
| --- | --- |
| `POSTGRES_PASSWORD` | Yes |
| `APP_SECRET` | Yes |
| `CORSAC_DB_APP_PASSWORD` | Yes |
| `CORSAC_SETUP_TOKEN` | Yes |
| `UPDATER_SECRET` | Yes |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret |
| --- | --- |
| `BASE_URL` |  |
| `EMAIL_FROM` |  |
| `ALLOWED_EMAIL_DOMAINS` |  |
| `SEED_OWNER_EMAIL` |  |

## Optional

The app works without these. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one, unless the installer sets it for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | Starts as |
| --- | --- | --- |
| `EMAIL_BACKEND` |  | `none` |
| `HOSTING_PROVIDER` |  |  |
| `TAG` |  |  |
| `UPDATER_MIN_FREE_GB` |  |  |
| `UPDATER_SNAPSHOT_KEEP` |  |  |
| `UPDATER_AUTO_UPDATE` |  |  |
| `UPDATER_CHECK` |  |  |
| `COMPOSE_FILE` |  |  |
| `CODEFOX_APEX` |  |  |
| `ACCESS_ENFORCEMENT` |  |  |
| `PEOPLE_MANAGED_BY` |  |  |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret |
| --- | --- |
| `COMPOSE_PROFILES` |  |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one.

| Setting | Secret | Starts as |
| --- | --- | --- |
| `RESEND_API_KEY` | Yes |  |
| `SMTP_URL` | Yes |  |
| `RESEND_WEBHOOK_SECRET` | Yes |  |
| `OPS_EMAIL` |  |  |
| `BACKUP_PASSPHRASE_FILE` |  | `/opt/corsac/secrets/backup.pass` |
| `BACKUP_RCLONE_REMOTE` | Yes |  |
| `GOOGLE_CLIENT_ID` |  |  |
| `GOOGLE_CLIENT_SECRET` | Yes |  |
| `ENTRA_CLIENT_ID` |  |  |
| `ENTRA_CLIENT_SECRET` | Yes |  |
| `ENTRA_ALLOWED_TENANTS` |  |  |
| `CODEFOX_AUTH_FEED_SECRET` | Yes |  |
| `CODEFOX_AUTH_ORIGIN` |  |  |
| `CODEFOX_AUTH_ISSUER` |  |  |
| `CODEFOX_EVENT_URL` |  |  |
| `CODEFOX_EVENT_SECRET` | Yes |  |
| `FENNEC_SERVICE_KEY` | Yes |  |
| `FENNEC_ACTIVITY_WEBHOOK_URL` |  |  |
| `FENNEC_ACTIVITY_WEBHOOK_SECRET` | Yes |  |
| `LIBRARY_SERVICE_KEY` | Yes |  |
| `LIBRARY_WEBHOOK_SECRET` | Yes |  |
| `SUITE_FILE_READERS` |  |  |
| `SUITE_FILE_SECRETS` | Yes |  |
| `LIBRARY_CORSAC_SECRET` | Yes |  |
| `LIBRARY_ORIGIN` |  |  |
| `LIBRARY_FILES_SECRET` | Yes |  |
| `CODEFOX_SUITE` |  |  |
| `RECALL_ORIGIN` |  |  |
| `FENNEC_ORIGIN` |  |  |
| `PAMPAS_ORIGIN` |  |  |
| `COMMUNICATIONS_ORIGIN` |  |  |
| `CAPE_ORIGIN` |  |  |
| `EMBED_ALLOWED_ORIGINS` |  |  |
| `SUITE_EVENTS_PRIVATE_TARGETS` |  |  |
| `TSA_ENABLED` |  |  |
| `TSA_SPKI_PINS` |  |  |
