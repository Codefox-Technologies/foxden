---
title: Foxden Admin settings
type: reference
generated: tools/foxden/manifests/management.yaml
order: 10
---

# Foxden Admin settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Foxden Admin's `.env` file on your server, 71 in all: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | Yes | Anthropic API key for the LLM gateway (blank = gateway off) |
| `ORG_NAME` |  | Organisation name (shown in the app and on outbound email) |
| `RESEND_FROM_EMAIL` |  | Sender on a domain verified in Resend |
| `RESEND_API_KEY` | Yes | Resend API key with sending access |
| `GOOGLE_CLIENT_ID` |  | Google OAuth client id |
| `GOOGLE_CLIENT_SECRET` | Yes | Google OAuth client secret |
| `ENTRA_CLIENT_ID` |  | Microsoft Entra app (client) id |
| `ENTRA_CLIENT_SECRET` | Yes | Microsoft Entra client secret |
| `ENTRA_ALLOWED_TENANTS` |  | Microsoft Entra directory (tenant) id |
| `UPDATER_REGISTRY_USERNAME` |  | Registry username (from Codefox) |
| `UPDATER_REGISTRY_TOKEN` | Yes | Registry pull token |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret |
| --- | --- |
| `APP_SECRET` | Yes |
| `POSTGRES_PASSWORD` | Yes |
| `ADMIN_DB_APP_PASSWORD` | Yes |
| `FEED_SECRET_RECALL` | Yes |
| `FEED_SECRET_FENNEC` | Yes |
| `FEED_SECRET_CORSAC` | Yes |
| `FEED_SECRET_PAMPAS` | Yes |
| `FEED_SECRET_COMMUNICATIONS` | Yes |
| `FEED_SECRET_CAPE` | Yes |
| `FEED_SECRET_LIBRARY` | Yes |
| `ADMIN_SETUP_TOKEN` | Yes |
| `UPDATER_SECRET` | Yes |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret |
| --- | --- |
| `DATABASE_URL` | Yes |
| `APP_ORIGIN` |  |
| `BOOTSTRAP_ADMIN_EMAIL` |  |
| `HOME_ORG_ID` |  |
| `SIGNIN_ALLOWED_DOMAINS` |  |

## Optional

The app works without these. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one, unless the installer sets it for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `LLM_GATEWAY_DISABLED` |  | Kill switch for the LLM gateway: while it is set, every product's AI refuses, whatever keys are pasted. |
| `MCP_DISABLED` |  | Kill switch for Admin's own MCP endpoints: while it is set, the connections, tokens and tools answer nothing. |
| `SUITE_MCP_SCHEDULER_DISABLED` |  | Kill switch for the suite gateway's scheduled work: while it is set, the scheduler idles (MCP_DISABLED, above, stops the whole endpoint). |
| `TAG` |  |  |
| `UPDATER_MIN_FREE_GB` |  |  |
| `UPDATER_SNAPSHOT_KEEP` |  |  |
| `UPDATER_AUTO_UPDATE` |  |  |
| `UPDATER_CHECK` |  |  |
| `COMPOSE_FILE` |  |  |
| `CODEFOX_APEX` |  |  |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret |
| --- | --- |
| `COMPOSE_PROFILES` |  |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. A new install starts each one blank, which means the app's own default, or at the value under **Starts as** where there is one.

| Setting | Secret |
| --- | --- |
| `COMMUNICATIONS_ORIGIN` |  |
| `CAPE_ORIGIN` |  |
| `LIBRARY_ORIGIN` |  |
| `LIBRARY_FILES_SECRET` | Yes |
| `PALETTE_ASK_URL` |  |
| `RECALL_ORIGIN` |  |
| `FENNEC_ORIGIN` |  |
| `CORSAC_ORIGIN` |  |
| `PAMPAS_ORIGIN` |  |
| `GROQ_API_KEY` | Yes |
| `XAI_API_KEY` | Yes |
| `GEMINI_API_KEY` | Yes |
| `DEEPSEEK_API_KEY` | Yes |
| `OPENROUTER_API_KEY` | Yes |
| `MOONSHOT_API_KEY` | Yes |
| `OPENAI_API_KEY` | Yes |
| `VOYAGE_API_KEY` | Yes |
| `AGENT_KEY_TTL_DAYS` | Yes |
| `AGENT_TOKEN_TTL_SECONDS` | Yes |
| `MCP_TRUSTED_REDIRECT_ORIGINS` |  |
| `SUITE_EVENTS_PRIVATE_TARGETS` |  |
| `BACKUP_PASSPHRASE_FILE` |  |
| `BACKUP_RCLONE_REMOTE` | Yes |
| `BACKUP_ALERT_CMD` |  |
| `BACKUP_HEARTBEAT_CMD` |  |
| `FOXDEN_CONTROL_SOCKET` |  |
| `FOXDEN_CONTROL_KEY` | Yes |
| `MONITOR_ALERT_CMD` |  |
| `MONITOR_HEARTBEAT_CMD` |  |
| `CODEFOX_SUITE` |  |
| `ANTHROPIC_BASE_URL` |  |
| `FOXDEN_CONTROL` |  |
