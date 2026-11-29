---
title: Fennec settings
type: reference
generated: tools/foxden/manifests/fennec.yaml
order: 10
---

# Fennec settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Fennec's `.env` file on your server, 88 in all: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` |  | Google OAuth client id (Google sign-in and the Workspace integration) |
| `GOOGLE_CLIENT_SECRET` | Yes | Google OAuth client secret |
| `ENTRA_CLIENT_ID` |  | Microsoft Entra app (client) id |
| `ENTRA_CLIENT_SECRET` | Yes | Microsoft Entra client secret |
| `ENTRA_ALLOWED_TENANTS` |  | Microsoft Entra directory (tenant) id |
| `SEED_ORG_NAME` |  | Organisation name (shown in the app and on outbound email) |
| `UPDATER_REGISTRY_USERNAME` |  | Registry username (from Codefox) |
| `UPDATER_REGISTRY_TOKEN` | Yes | Registry pull token |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret |
| --- | --- |
| `POSTGRES_PASSWORD` | Yes |
| `FENNEC_DB_APP_PASSWORD` | Yes |
| `APP_SECRET` | Yes |
| `ACQUISITION_WORKER_SECRET` | Yes |
| `UPDATER_SECRET` | Yes |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret |
| --- | --- |
| `APP_ORIGIN` |  |
| `MCP_ALLOWED_HOSTS` |  |
| `DATABASE_URL` | Yes |
| `SEED_OWNER_EMAIL` |  |
| `ALLOWED_EMAIL_DOMAINS` |  |

## Optional

The app works without these. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one, unless the installer sets it for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `TAG` |  |  |
| `UPDATER_MIN_FREE_GB` |  |  |
| `UPDATER_SNAPSHOT_KEEP` |  |  |
| `UPDATER_AUTO_UPDATE` |  |  |
| `UPDATER_CHECK` |  |  |
| `COMPOSE_FILE` |  |  |
| `CODEFOX_APEX` |  |  |
| `PEOPLE_MANAGED_BY` |  |  |
| `CAPE_DIAL` |  | Call with Cape: on makes Cape this server's dialler, so every call button hands the number to Cape and Cape's calls move leads. Off keeps the buttons as they are. Needs Fennec linked to Cape. |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret |
| --- | --- |
| `GOOGLE_PROVIDER` |  |
| `COMPOSE_PROFILES` |  |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one.

| Setting | Secret | Starts as |
| --- | --- | --- |
| `MICROSOFT_PROVIDER` |  |  |
| `MICROSOFT_APPLICATION_MAIL` |  |  |
| `CODEFOX_SUITE` |  |  |
| `PAMPAS_ORIGIN` |  |  |
| `RESEND_API_KEY` | Yes |  |
| `RESEND_WEBHOOK_SECRET` | Yes |  |
| `EMAIL_FROM` |  |  |
| `SMTP_URL` | Yes |  |
| `VAPID_PUBLIC_KEY` | Yes |  |
| `VAPID_PRIVATE_KEY` | Yes |  |
| `VAPID_SUBJECT` |  |  |
| `WEBSITE_WEBHOOK_SECRET` | Yes |  |
| `SEED_OWNER_NAME` |  |  |
| `ARCTIC_WEBHOOK_SECRET` | Yes |  |
| `RECALL_WEBHOOK_SECRET` | Yes |  |
| `CLOUDTALK_WEBHOOK_TOKEN` | Yes |  |
| `CLOUDTALK_WEBHOOK_TOKEN_PREVIOUS` | Yes |  |
| `CLOUDTALK_API_KEY_ID` | Yes |  |
| `CLOUDTALK_API_SECRET` | Yes |  |
| `CALL_SIGNAL_EXTRACTION` |  | `false` |
| `CALL_TRANSCRIPTION` |  |  |
| `GOOGLE_SA_KEY_BASE64` | Yes |  |
| `ENGAGEMENT_MAILBOXES` |  |  |
| `GOOGLE_SIGNIN_ONLY` |  |  |
| `PHONE_REGION` |  |  |
| `BUSINESS_TIMEZONE` |  |  |
| `BUSINESS_WEEK` |  |  |
| `BUSINESS_HOURS` |  |  |
| `BUSINESS_HOLIDAYS` |  |  |
| `DISABLED_MODULES` |  | `acquisition` |
| `BACKUP_PASSPHRASE_FILE` |  |  |
| `BACKUP_RCLONE_REMOTE` | Yes |  |
| `BACKUP_KEEP_DAYS` |  | `14` |
| `BACKUP_ALERT_CMD` |  |  |
| `BACKUP_HEARTBEAT_CMD` |  |  |
| `LUSHA_API_KEY` | Yes |  |
| `SLACK_BOT_TOKEN` | Yes |  |
| `OUTBOUND_SLACK_CHANNEL` |  |  |
| `SLACK_API_ORIGIN` |  |  |
| `CODEFOX_AUTH_FEED_SECRET` | Yes |  |
| `CODEFOX_AUTH_ORIGIN` |  |  |
| `ACCESS_ENFORCEMENT` |  | `shadow` |
| `CODEFOX_AUTH_ISSUER` |  |  |
| `CORSAC_WEBHOOK_SECRET` | Yes |  |
| `CORSAC_ACTIVITY_WEBHOOK_SECRET` | Yes |  |
| `CORSAC_API_KEY` | Yes |  |
| `CORSAC_ORIGIN` |  |  |
| `CAPE_FENNEC_SECRET` | Yes |  |
| `CAPE_ORIGIN` |  |  |
| `LIBRARY_FENNEC_SECRET` | Yes |  |
| `LIBRARY_ORIGIN` |  |  |
| `CULPEO_FENNEC_SECRET` | Yes |  |
| `LIBRARY_FILES_SECRET` | Yes |  |
| `FENNEC_RENDERER_URL` |  |  |
| `ADMIN_ORIGIN` |  |  |
| `FENNEC_ORIGIN` |  |  |
| `RECALL_ORIGIN` |  |  |
| `COMMUNICATIONS_ORIGIN` |  |  |
| `BUSINESS_WEEK_START` |  |  |
