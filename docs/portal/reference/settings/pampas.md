---
title: Pampas settings
type: reference
generated: tools/foxden/manifests/pampas.yaml
order: 10
---

# Pampas settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Pampas's `.env` file on your server, 51 in all: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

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
| `APP_SECRET` | Yes |
| `POSTGRES_PASSWORD` | Yes |
| `PAMPAS_DB_APP_PASSWORD` | Yes |
| `UPDATER_SECRET` | Yes |
| `PAMPAS_SETUP_TOKEN` | Yes |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret |
| --- | --- |
| `DATABASE_URL` | Yes |
| `BASE_URL` |  |
| `ALLOWED_EMAIL_DOMAINS` |  |
| `SEED_OWNER_EMAIL` |  |

## Optional

The app works without these. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one, unless the installer sets it for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `TAG` |  |  |
| `COMPOSE_FILE` |  |  |
| `UPDATER_MIN_FREE_GB` |  |  |
| `UPDATER_SNAPSHOT_KEEP` |  |  |
| `UPDATER_AUTO_UPDATE` |  |  |
| `UPDATER_CHECK` |  |  |
| `CODEFOX_APEX` |  |  |
| `ACCESS_ENFORCEMENT` |  |  |
| `PEOPLE_MANAGED_BY` |  |  |
| `CAPTCHA_PROVIDER` |  | The captcha provider forms use: turnstile (Cloudflare) or hcaptcha. Set with its site key and secret, all three together. |
| `CAPTCHA_SITE_KEY` | Yes | The captcha provider's site key, sent to every respondent's browser. |
| `CAPTCHA_SECRET` | Yes | The captcha provider's secret key, which Pampas checks each answer with. |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret |
| --- | --- |
| `COMPOSE_PROFILES` |  |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one.

| Setting | Secret | Starts as |
| --- | --- | --- |
| `PAMPAS_PUBLIC_FORMS` |  |  |
| `CODEFOX_AUTH_ISSUER` |  |  |
| `CODEFOX_AUTH_FEED_SECRET` | Yes |  |
| `CODEFOX_AUTH_ORIGIN` |  |  |
| `CODEFOX_SUITE` |  |  |
| `RECALL_ORIGIN` |  |  |
| `FENNEC_ORIGIN` |  |  |
| `CORSAC_ORIGIN` |  |  |
| `COMMUNICATIONS_ORIGIN` |  |  |
| `CAPE_ORIGIN` |  |  |
| `LIBRARY_ORIGIN` |  |  |
| `LIBRARY_FILES_SECRET` | Yes |  |
| `SUITE_EVENTS_PRIVATE_TARGETS` |  |  |
| `FENNEC_WEBSITE_SECRET` | Yes |  |
| `EMAIL_BACKEND` |  | `none` |
| `RESEND_API_KEY` | Yes |  |
| `EMAIL_FROM` |  |  |
| `SMTP_URL` | Yes |  |
| `GOOGLE_CLIENT_ID` |  |  |
| `GOOGLE_CLIENT_SECRET` | Yes |  |
| `ENTRA_CLIENT_ID` |  |  |
| `ENTRA_CLIENT_SECRET` | Yes |  |
| `ENTRA_ALLOWED_TENANTS` |  |  |
| `BACKUP_PASSPHRASE_FILE` |  |  |
| `BACKUP_RCLONE_REMOTE` | Yes |  |
| `RESPONDENT_SESSION_TTL_MS` |  |  |
