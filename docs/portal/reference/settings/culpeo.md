---
title: Culpeo settings
type: reference
generated: tools/foxden/manifests/communications.yaml
order: 10
---

# Culpeo settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Culpeo's `.env` file on your server, 50 in all: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks |
| --- | --- | --- |
| `ORG_NAME` |  | Organisation name (shown in the app and to visitors in the chat) |
| `UPDATER_REGISTRY_USERNAME` |  | Registry username (from Codefox) |
| `UPDATER_REGISTRY_TOKEN` | Yes | Registry pull token |
| `SLACK_BOT_TOKEN` | Yes | Slack bot token (blank = connect in Settings later) |
| `SLACK_SIGNING_SECRET` | Yes | Slack signing secret (required with a bot token) |
| `SLACK_APP_TOKEN` | Yes | Slack app-level token (Socket Mode only; blank unless Slack can't reach this box) |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret |
| --- | --- |
| `APP_SECRET` | Yes |
| `POSTGRES_PASSWORD` | Yes |
| `COMMUNICATIONS_DB_APP_PASSWORD` | Yes |
| `UPDATER_SECRET` | Yes |
| `COMMUNICATIONS_SETUP_TOKEN` | Yes |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret |
| --- | --- |
| `BASE_URL` |  |
| `SEED_OWNER_EMAIL` |  |

## Optional

The app works without these. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one, unless the installer sets it for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret |
| --- | --- |
| `TAG` |  |
| `COMPOSE_FILE` |  |
| `UPDATER_MIN_FREE_GB` |  |
| `UPDATER_SNAPSHOT_KEEP` |  |
| `UPDATER_AUTO_UPDATE` |  |
| `UPDATER_CHECK` |  |
| `CODEFOX_APEX` |  |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret |
| --- | --- |
| `COMPOSE_PROFILES` |  |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one.

| Setting | Secret | Starts as |
| --- | --- | --- |
| `CODEFOX_AUTH_ORIGIN` |  |  |
| `CODEFOX_AUTH_FEED_SECRET` | Yes |  |
| `CODEFOX_AUTH_ISSUER` |  |  |
| `ACCESS_ENFORCEMENT` |  | `shadow` |
| `STAFF_MANAGED_BY` |  | `culpeo` |
| `COMMUNICATIONS_CONNECTORS` |  | `slack` |
| `COMMUNICATIONS_KNOWLEDGE_LANGUAGE` |  |  |
| `CODEFOX_SUITE` |  |  |
| `RECALL_ORIGIN` |  |  |
| `FENNEC_ORIGIN` |  |  |
| `CORSAC_ORIGIN` |  |  |
| `PAMPAS_ORIGIN` |  |  |
| `CAPE_ORIGIN` |  |  |
| `LIBRARY_ORIGIN` |  |  |
| `LIBRARY_FILES_SECRET` | Yes |  |
| `CULPEO_FENNEC_SECRET` | Yes |  |
| `COMMUNICATIONS_RESEND_API_KEY` | Yes |  |
| `COMMUNICATIONS_EMAIL_FROM` |  |  |
| `BACKUP_RCLONE_REMOTE` | Yes |  |
| `BACKUP_PASSPHRASE_FILE` |  |  |
| `COMMUNICATIONS_AI_EFFORT` |  |  |
| `COMMUNICATIONS_AI_EVALUATION_WINDOW_DAYS` |  |  |
| `COMMUNICATIONS_AI_OPERATOR_REQUESTS_PER_MINUTE` |  |  |
| `COMMUNICATIONS_EMBED_ORIGINS_MAX` |  |  |
| `COMMUNICATIONS_VISITOR_SESSIONS_PER_5_MINUTES` |  |  |
| `COMMUNICATIONS_EMBED_POLICY_TTL_SECONDS` |  |  |
| `COMMUNICATIONS_TURNSTILE_SITE_KEY` | Yes |  |
| `COMMUNICATIONS_TURNSTILE_SECRET_KEY` | Yes |  |
| `COMMUNICATIONS_TURNSTILE_HOSTNAMES` |  |  |
