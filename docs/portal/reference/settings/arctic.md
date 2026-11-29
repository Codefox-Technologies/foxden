---
title: Arctic settings
type: reference
generated: tools/foxden/manifests/recall.yaml
order: 10
---

# Arctic settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Arctic's `.env` file on your server, 99 in all: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks |
| --- | --- | --- |
| `RECALL_REGISTRY_USERNAME` |  | Registry username (from Codefox) |
| `RECALL_REGISTRY_TOKEN` | Yes | Registry pull token |
| `ARCTIC_BASIC_AUTH_USER` |  | Basic-Auth username for the interim gate |
| `AUTH_GOOGLE_ID` |  | Google OAuth client id |
| `AUTH_GOOGLE_SECRET` | Yes | Google OAuth client secret |
| `AUTH_MICROSOFT_ID` |  | Microsoft Entra app (client) id |
| `AUTH_MICROSOFT_SECRET` | Yes | Microsoft Entra client secret |
| `AUTH_MICROSOFT_TENANT` |  | Microsoft Entra directory (tenant) id |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret |
| --- | --- |
| `BOT_SERVICE_SECRET` | Yes |
| `AUTH_SECRET` | Yes |
| `ARCTIC_UPDATER_SECRET` | Yes |
| `ARCTIC_BASIC_AUTH_HASH` | Yes |
| `CRON_SECRET` | Yes |
| `ARCTIC_SETUP_TOKEN` | Yes |
| `POSTGRES_PASSWORD` | Yes |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret |
| --- | --- |
| `APP_URL` |  |
| `ARCTIC_DOMAIN` |  |
| `ADMIN_EMAILS` |  |
| `ARCTIC_ACME_EMAIL` |  |
| `ALLOWED_EMAIL_DOMAINS` |  |

## Optional

The app works without these. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one, unless the installer sets it for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `FOXDEN_INGRESS` |  |  |
| `TAG` |  |  |
| `COMPOSE_FILE` |  |  |
| `UPDATER_MIN_FREE_GB` |  |  |
| `ARCTIC_AUTO_UPDATE` |  |  |
| `CRM_WEBHOOK_SCOPED` |  |  |
| `IMPORT_DIR` |  | Folder where an imported recording waits while it is converted and transcribed (blank is the system's temporary folder) |
| `ARCTIC_IMPORTS` |  | off turns recording imports off for everyone, on a server open to strangers (blank is on) |
| `YT_DLP_PATH` |  | The yt-dlp program that reads YouTube, Vimeo and Loom links (blank is the one in the image) |
| `CODEFOX_APEX` |  |  |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret |
| --- | --- |
| `COMPOSE_PROFILES` |  |

## Set once

Written at install and never changed afterwards.

| Setting | Secret |
| --- | --- |
| `STACK_NAME` |  |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one.

| Setting | Secret | Starts as |
| --- | --- | --- |
| `ARCTIC_FEATURES` |  |  |
| `AUTH_TRUST_HOST` |  | `true` |
| `CALENDAR_TOKEN_KEY` | Yes |  |
| `AUTH_OIDC_ID` |  |  |
| `AUTH_OIDC_SECRET` | Yes |  |
| `AUTH_OIDC_ISSUER` |  |  |
| `AUTH_MICROSOFT_ORG_CALENDAR` |  |  |
| `ENTRA_ALLOWED_TENANTS` |  |  |
| `CODEFOX_AUTH_ISSUER` |  |  |
| `MEMBERSHIP_ADMIN_URL` |  |  |
| `ARCTIC_ADMISSION` |  |  |
| `ARCTIC_SIGN_IN_MANAGED_BY` |  |  |
| `SUITE_SIGNOUT_COOKIE` |  |  |
| `AUTH_LEGACY_PROVIDERS` |  |  |
| `AUTH_SSO_LABEL` |  |  |
| `SUPPORT_EMAIL` |  |  |
| `EXPLICIT_ORG_DOMAINS` |  |  |
| `CRM_WEBHOOK_URL` |  |  |
| `CRM_WEBHOOK_SECRET` | Yes |  |
| `CRM_WEBHOOK_FOLLOW_VISIBILITY` |  |  |
| `LIBRARY_ORIGIN` |  |  |
| `LIBRARY_ARCTIC_SECRET` | Yes |  |
| `RAISE_EXTERNAL` |  |  |
| `LINEAR_API_KEY` | Yes |  |
| `LINEAR_TEAM_KEY` | Yes |  |
| `GITHUB_TOKEN` | Yes |  |
| `GITHUB_REPOS` |  |  |
| `BRAND_NAME` |  |  |
| `BRAND_DESCRIPTOR` |  |  |
| `BOT_NAME` |  |  |
| `BOT_ACCOUNT_NAME` |  |  |
| `BRAND_HANDLE` |  |  |
| `BRAND_BYLINE` |  |  |
| `BRAND_MARK_URL` |  |  |
| `BRAND_LOCKUP_LIGHT_URL` |  |  |
| `BRAND_LOCKUP_DARK_URL` |  |  |
| `ARCTIC_DEPLOYMENT` |  |  |
| `ARCTIC_PASSWORD_SIGNIN` | Yes |  |
| `CODEFOX_AUTH_ORIGIN` |  |  |
| `CODEFOX_AUTH_FEED_SECRET` | Yes |  |
| `ACCESS_ENFORCEMENT` |  |  |
| `RESEND_API_KEY` | Yes |  |
| `RESEND_FROM_EMAIL` |  |  |
| `BACKUP_PASSPHRASE_FILE` |  |  |
| `BACKUP_RCLONE_REMOTE` | Yes |  |
| `BACKUP_ALERT_CMD` |  |  |
| `BACKUP_HEARTBEAT_CMD` |  |  |
| `MONITOR_ALERT_CMD` |  |  |
| `MONITOR_HEARTBEAT_CMD` |  |  |
| `EXPECTED_BOT_INSTANCES` |  |  |
| `MONITOR_FLEET_URL` |  |  |
| `ARCTIC_ACME_CA` |  |  |
| `ARCTIC_BASIC_AUTH_GATE` |  |  |
| `ARCTIC_UPDATE_CHECK` |  |  |
| `ARCTIC_GRAVATAR` |  |  |
| `TRANSCRIBE_LLM_URL` |  |  |
| `TRANSCRIBE_LLM_MODEL` |  |  |
| `TRANSCRIBE_LLM_TIMEOUT_MS` |  |  |
| `BOT_SERVICE_URLS` |  |  |
| `BOT_APP_URL` |  |  |
| `BOT_GOOGLE_PASSWORD` | Yes |  |
| `BOT_ZOOM_EMAIL` |  |  |
| `BOT_ZOOM_PASSWORD` | Yes |  |
| `BOT_BRAND_IMAGE` |  |  |
| `BOT_BRAND_TILE_DIR` |  |  |
| `STT_THREADS` |  |  |
| `STT_PARALLEL` |  |  |
