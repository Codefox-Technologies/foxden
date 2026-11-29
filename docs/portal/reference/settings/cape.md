---
title: Cape settings
type: reference
generated: tools/foxden/manifests/cape.yaml
order: 10
---

# Cape settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Cape's `.env` file on your server, 63 in all: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks |
| --- | --- | --- |
| `ORG_NAME` |  | Organisation name (shown in the app) |
| `UPDATER_REGISTRY_USERNAME` |  | Registry username (from Codefox) |
| `UPDATER_REGISTRY_TOKEN` | Yes | Registry pull token |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret |
| --- | --- |
| `APP_SECRET` | Yes |
| `POSTGRES_PASSWORD` | Yes |
| `CAPE_DB_APP_PASSWORD` | Yes |
| `CAPE_ENGINE_SECRET` | Yes |
| `UPDATER_SECRET` | Yes |
| `CAPE_SETUP_TOKEN` | Yes |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret |
| --- | --- |
| `BASE_URL` |  |
| `SEED_OWNER_EMAIL` |  |
| `ALLOWED_EMAIL_DOMAINS` |  |

## Optional

The app works without these. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one, unless the installer sets it for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | Starts as | What it is for |
| --- | --- | --- | --- |
| `TAG` |  |  |  |
| `COMPOSE_FILE` |  | `docker-compose.deploy.yml` |  |
| `CAPE_REGISTRY` |  |  |  |
| `CAPE_PORT` |  |  |  |
| `UPDATER_MIN_FREE_GB` |  |  |  |
| `CODEFOX_APEX` |  |  |  |
| `CAPE_DATA_DIR` |  |  | Recordings folder: a disk of their own for call recordings and voicemails, so they can be copied off this server. Restart Cape after changing it. |
| `CAPE_RECORDINGS_REMOTE` |  |  | Off-server copy of recordings: the rclone crypt remote they are copied to every 15 minutes (for example cape-recordings:). It is set up on the server, with its keys kept safe. |
| `CAPE_VOICE_DRIVER` |  | `twilio` |  |
| `CAPE_WEBHOOK_POOL` |  |  |  |
| `CAPE_OUTBOUND` |  |  | Outbound calling for this server: on lets agents call out, and Settings › Calling then decides each call. Off refuses every dial. |
| `CAPE_OWN_B2B_SALES` |  |  |  |
| `CAPE_PROVIDER_RECORDING_DELETE` |  | `off` |  |
| `ACCESS_ENFORCEMENT` |  | `off` |  |
| `PEOPLE_MANAGED_BY` |  |  |  |
| `CAPE_TWILIO_REGION` |  |  | The Twilio region the account is homed in: us1 (the default), ie1 or au1. Its API key and auth token must be made in that region. |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret |
| --- | --- |
| `COMPOSE_PROFILES` |  |
| `EMAIL_BACKEND` |  |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one.

| Setting | Secret |
| --- | --- |
| `TELNYX_API_KEY` | Yes |
| `TELNYX_PUBLIC_KEY` | Yes |
| `TELNYX_TEXML_APP_ID` |  |
| `TELNYX_CONNECTION_ID` |  |
| `TELNYX_ACCOUNT_SID` |  |
| `CAPE_TELNYX_VOICE` |  |
| `TWILIO_ACCOUNT_SID` |  |
| `TWILIO_AUTH_TOKEN` | Yes |
| `TWILIO_API_KEY_SID` | Yes |
| `TWILIO_API_KEY_SECRET` | Yes |
| `TWILIO_TWIML_APP_SID` |  |
| `TWILIO_PREFLIGHT_APP_SID` |  |
| `CAPE_TWILIO_CONFERENCE_REGION` |  |
| `CAPE_TWILIO_SDK_EDGE` |  |
| `CAPE_TWILIO_VOICE` |  |
| `CODEFOX_AUTH_ORIGIN` |  |
| `CODEFOX_AUTH_FEED_SECRET` | Yes |
| `FENNEC_ORIGIN` |  |
| `CAPE_FENNEC_SECRET` | Yes |
| `LIBRARY_CAPE_SECRET` | Yes |
| `CODEFOX_SUITE` |  |
| `RECALL_ORIGIN` |  |
| `CORSAC_ORIGIN` |  |
| `PAMPAS_ORIGIN` |  |
| `COMMUNICATIONS_ORIGIN` |  |
| `LIBRARY_ORIGIN` |  |
| `CODEFOX_AUTH_ISSUER` |  |
| `BACKUP_PASSPHRASE_FILE` |  |
| `BACKUP_RCLONE_REMOTE` | Yes |
| `BACKUP_ALERT_CMD` |  |
| `BACKUP_HEARTBEAT_CMD` |  |
| `MONITOR_ALERT_CMD` |  |
| `MONITOR_HEARTBEAT_CMD` |  |
