---
title: Foxden Admin settings
type: reference
generated: tools/foxden/manifests/management.yaml
order: 10
---

# Foxden Admin settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Foxden Admin's `.env` file on your server: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks | What it is for | Where to get it |
| --- | --- | --- | --- | --- |
| `ANTHROPIC_API_KEY` | Yes | Anthropic API key for the LLM gateway (blank = gateway off) | An Anthropic API key for the AI gateway, for the models routed to Anthropic; a key pasted on the AI gateway page's Keys is used before it, and with no key for a routed vendor the call is refused. | [console.anthropic.com](https://console.anthropic.com/settings/keys). Blank: AI is off until a key is pasted on Admin's AI page. |
| `ORG_NAME` |  | Organisation name (shown in the app and on outbound email) | Your company's name as given at install, used once to name the home organization on the first sign-in, so the products show it instead of the email domain; changing it later renames nothing (rename on Home or Company), and unset, the organization is named after its domain. | The company's name. With Admin in the install it is worked out from the Owner's email domain (from the apps' own domain when that address is a personal one), and renamed later on Admin's Company page.. Blank: With Admin: the company's domain until it is renamed in Admin. Alone: refused. |
| `RESEND_FROM_EMAIL` |  | Sender on a domain verified in Resend | The sender of sign-in emails, on a domain verified in Resend. | [resend.com](https://resend.com/domains). Blank: No mail. The setup link still signs the Owner in; `foxden settings email` adds mail later. |
| `RESEND_API_KEY` | Yes | Resend API key with sending access | A Resend API key for sign-in by emailed link, the way in that still works when a Google or Microsoft app is misconfigured; email sign-in is offered only while a sender is known too. | [resend.com](https://resend.com/api-keys). Blank: No mail. `foxden settings email` adds it later. |
| `GOOGLE_CLIENT_ID` |  | Google OAuth client id | The client ID of your own Google OAuth app, for signing in with Google and, in a product that connects Google accounts, for that connection; set it with GOOGLE_CLIENT_SECRET. | [console.cloud.google.com](https://console.cloud.google.com/apis/credentials). Blank: Google sign-in and the Google features are off; add the client later on Admin's Connections page. |
| `GOOGLE_CLIENT_SECRET` | Yes | Google OAuth client secret | The client secret of your own Google OAuth app, the other half of GOOGLE_CLIENT_ID. | [console.cloud.google.com](https://console.cloud.google.com/apis/credentials). Blank: Off, with the client ID. |
| `ENTRA_CLIENT_ID` |  | Microsoft Entra app (client) id | The application (client) ID of your own Microsoft Entra app registration, for signing in with Microsoft; set it with ENTRA_CLIENT_SECRET. | [entra.microsoft.com](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade). Blank: Microsoft sign-in is off; add the app later on Admin's Connections page. |
| `ENTRA_CLIENT_SECRET` | Yes | Microsoft Entra client secret | The client secret of your own Microsoft Entra app registration, the other half of ENTRA_CLIENT_ID. | [entra.microsoft.com](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade). Blank: Off, with the client ID. |
| `ENTRA_ALLOWED_TENANTS` |  | Microsoft Entra directory (tenant) id | Microsoft Entra tenant IDs, comma or space separated, whose members may sign in without a matching email domain or an invitation. | The Microsoft 365 directory (tenant) ID, a GUID on the Entra app's Overview.. Blank: Off, with the client ID. |
| `UPDATER_REGISTRY_USERNAME` |  | Registry username, only for private images (blank = public) | The username for pulling the product's images from a private registry; blank pulls public images without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in, which is all public images need. |
| `UPDATER_REGISTRY_TOKEN` | Yes | Registry pull token, only for private images (blank = public) | The token for pulling the product's images from a private registry, with UPDATER_REGISTRY_USERNAME; blank pulls without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in. |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `APP_SECRET` | Yes | The root secret every encryption and signing key in the product is derived from; at least 32 characters, and back it up with the database. |
| `POSTGRES_PASSWORD` | Yes | The password of the database owner in the product's own Postgres container, used by migrations and backups; hex only, since it is placed in a connection URL. |
| `ADMIN_DB_APP_PASSWORD` | Yes | The password of `admin_app`, the database login the console runs as (it owns nothing); the `migrate` service sets it on every run, so a new value takes effect at the next start, and Compose will not start without it. |
| `FEED_SECRET_RECALL` | Yes | The secret shared with Arctic, the same value as CODEFOX_AUTH_FEED_SECRET on Arctic, at least 32 characters; it signs Arctic's access feed, workspace profile, AI gateway calls and sign-in link reports, and unset it is derived from the server's box key when CODEFOX_SUITE lists both. |
| `FEED_SECRET_FENNEC` | Yes | The secret shared with Fennec, the same value as CODEFOX_AUTH_FEED_SECRET on Fennec, at least 32 characters; it signs Fennec's access feed, workspace profile, AI gateway calls and sign-in link reports, and unset it is derived from the server's box key when CODEFOX_SUITE lists both. |
| `FEED_SECRET_CORSAC` | Yes | The secret shared with Corsac, the same value as CODEFOX_AUTH_FEED_SECRET on Corsac, at least 32 characters; it signs Corsac's access feed, workspace profile, AI gateway calls and sign-in link reports, and unset it is derived from the server's box key when CODEFOX_SUITE lists both. |
| `FEED_SECRET_PAMPAS` | Yes | The secret shared with Pampas, the same value as CODEFOX_AUTH_FEED_SECRET on Pampas, at least 32 characters; it signs Pampas' access feed, workspace profile, AI gateway calls and sign-in link reports, and unset it is derived from the server's box key when CODEFOX_SUITE lists both. |
| `FEED_SECRET_COMMUNICATIONS` | Yes | The secret shared with Culpeo, the same value as CODEFOX_AUTH_FEED_SECRET on Culpeo, at least 32 characters; it signs Culpeo's access feed, workspace profile, AI gateway calls and sign-in link reports, and unset it is derived from the server's box key when CODEFOX_SUITE lists both. |
| `FEED_SECRET_CAPE` | Yes | The secret shared with Cape, the same value as CODEFOX_AUTH_FEED_SECRET on Cape, at least 32 characters; it signs Cape's access feed, workspace profile, AI gateway calls and sign-in link reports, and unset it is derived from the server's box key when CODEFOX_SUITE lists both. |
| `FEED_SECRET_LIBRARY` | Yes | The secret shared with Vulpes, the same value as CODEFOX_AUTH_FEED_SECRET on Vulpes, at least 32 characters; it signs Vulpes' access feed, workspace profile, member invitations, AI gateway calls and sign-in link reports, and unset it is derived from the server's box key when CODEFOX_SUITE lists both. |
| `FEED_SECRET_GROWTH` | Yes | The secret shared with Swift, the same value as CODEFOX_AUTH_FEED_SECRET on Swift, at least 32 characters; it signs Swift's access feed and sign-in link reports, and unset it is derived from the server's box key when CODEFOX_SUITE lists both. |
| `ADMIN_SETUP_TOKEN` | Yes | The token in the setup link (`/welcome?token=`) that signs BOOTSTRAP_ADMIN_EMAIL in as the first Owner without email or a Google or Microsoft app, at least 32 characters; it works only while there is no Owner or no other way to sign in, `foxden init` generates it, and unset there is no setup link. |
| `UPDATER_SECRET` | Yes | The secret that signs requests to the box updater, which installs updates and restarts the product; `foxden init` generates it. |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `DATABASE_URL` | Yes | The Postgres connection URL, starting `postgres://`; the bundled Compose builds the app's own (as the `admin_app` login), so the value in `.env` is read only when you run Admin outside Docker. |
| `APP_ORIGIN` |  | The public address of this Admin, such as `https://admin.example.com`; it is the issuer every product's sign-in checks, and links in sign-in emails are built from it. `foxden init` writes it. |
| `BOOTSTRAP_ADMIN_EMAIL` |  | The email address that becomes the first Owner on an empty database; it does nothing once an Owner exists, and the setup link signs in this address only. |
| `HOME_ORG_ID` |  | The id of your company's own organization, `org_` then lowercase letters, digits or underscores, such as `org_example_com`; only this organization may hold Fennec and Admin access, and `foxden init` derives it from the first Owner's email domain (from the server's own domain when that address is a personal one). |
| `SIGNIN_ALLOWED_DOMAINS` |  | Email domains whose people may sign in without an invitation, comma separated, never a free-mail domain; unset, it is your organization's own domain, and with no domain known sign-in is by invitation only. `foxden init` writes the first Owner's domain, or the server's own when that address is a personal one. |

## Optional

The app works without these. A new install starts each one as it is in the example file, which the **Default** column gives: a value, or the default the app uses while the setting is blank. The installer sets some of them for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `LLM_GATEWAY_DISABLED` |  | Any value turns the AI gateway off for every product after a restart, whatever keys are set (even `false` counts); unset, it is on. | Unset |
| `MCP_DISABLED` |  | Any value closes the `foxden` MCP gateway, and stops scheduled calls, after a restart (even `false` counts); unset, it is open. | Unset |
| `SUITE_MCP_SCHEDULER_DISABLED` |  | Any value stops every scheduled MCP gateway call and refuses new ones after a restart; the jobs are kept, and each runs once when it is unset again. | Unset |
| `TAG` |  | The image tag every service of this product runs, a commit SHA or `latest`; `foxden update` moves it and `foxden config set TAG` pins it. | `latest` |
| `UPDATER_MIN_FREE_GB` |  | The free disk space, in GB, the updater requires before it applies an update. | `4` |
| `UPDATER_SNAPSHOT_KEEP` |  | How many database snapshots, taken before each update, the updater keeps. | `2` |
| `UPDATER_AUTO_UPDATE` |  | Set to `1` to have the updater install each new release on its own (it checks hourly), or `0` to leave updates to you; `foxden init` writes `1` on a new install. | `0` |
| `UPDATER_CHECK` |  | Whether the updater asks the image registry for a newer build when Settings, Updates is opened: `1` asks, `0` never asks unprompted and keeps automatic updates off, so the registry is reached only when someone runs `foxden update`. | `1` |
| `COMPOSE_FILE` |  | The Compose files this install runs, separated by `:`, written by `foxden init` so the scripts and a plain `docker compose` run the same stack. | `docker-compose.deploy.yml` |
| `BOX_POSTGRES` |  | The box's one Postgres server the product's database lives on (foxden-postgres); blank means the product's own db service. | Unset |
| `CODEFOX_APEX` |  | The domain every suite product's address is built from, such as `example.com` for `crm.example.com`; a bare domain with no scheme, and it never turns a feature on by itself. | Unset |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `COMPOSE_PROFILES` |  | The optional Compose services this install starts, comma separated (Compose's own variable); none are needed for updates, which the box updater does. | Unset |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. The **Default** column gives what a new install starts with: a value, or the default the app uses while the setting is blank.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `COMMUNICATIONS_ORIGIN` |  | The address of Culpeo, the support agent, which Admin pairs with, reads status from and links to; filled from CODEFOX_APEX when unset. | Unset |
| `CAPE_ORIGIN` |  | The address of Cape, the calls app, which Admin pairs with, reads status from and links to, and where Cape's sign-in callback is registered; filled from CODEFOX_APEX when unset. | Unset |
| `LIBRARY_ORIGIN` |  | The address of Vulpes, the documents and files app, which Admin pairs with, links to and keeps its files in (with LIBRARY_FILES_SECRET); filled from CODEFOX_APEX when unset. | Unset |
| `GROWTH_ORIGIN` |  | The address of Swift, the email campaigns app, which Admin pairs with and links to, and where Swift's sign-in callback is registered; CODEFOX_APEX never fills it. | Unset |
| `SECHURA_ORIGIN` |  | Set the address of an installed Sechura instance to enable sign-in and the gateway. Leave blank when it is absent. | Unset |
| `FEED_SECRET_SECHURA` | Yes | Sechura uses this shared secret for its access feed and sign-in link reports. Set the same value as CODEFOX_AUTH_FEED_SECRET in Sechura. | Unset |
| `LIBRARY_FILES_SECRET` | Yes | The secret that lets this product keep its files in Vulpes, the same value as Vulpes' FILES_SECRET_ key for it; unset, files stay on this server unless the suite links the two. | Unset |
| `RECALL_ORIGIN` |  | The address of Arctic, the meetings app, which Admin pairs with, reads status from and links to; filled from CODEFOX_APEX when unset. | Unset |
| `FENNEC_ORIGIN` |  | The address of Fennec, the CRM, which Admin pairs with, reads status from and links to; filled from CODEFOX_APEX when unset. | Unset |
| `CORSAC_ORIGIN` |  | The address of Corsac, the signatures app, which Admin pairs with, reads status from and links to; filled from CODEFOX_APEX when unset. | Unset |
| `PAMPAS_ORIGIN` |  | The address of Pampas, the forms app, which Admin pairs with, reads status from and links to; filled from CODEFOX_APEX when unset. | Unset |
| `GROQ_API_KEY` | Yes | A Groq API key for the AI gateway: Groq's chat models when routed there, speech to text for call transcripts, and text to speech for Cape's caller prompts; unset, transcription and speech answer 503. | Unset |
| `XAI_API_KEY` | Yes | An xAI API key for the AI gateway, for Grok models routed there; a key pasted on the AI gateway page's Keys is used before it. | Unset |
| `GEMINI_API_KEY` | Yes | A Google Gemini API key for the AI gateway, for Gemini models routed there; a key pasted on the AI gateway page's Keys is used before it. | Unset |
| `DEEPSEEK_API_KEY` | Yes | A DeepSeek API key for the AI gateway, for DeepSeek models routed there; a key pasted on the AI gateway page's Keys is used before it. | Unset |
| `OPENROUTER_API_KEY` | Yes | An OpenRouter API key for the AI gateway, for OpenRouter models routed there; a key pasted on the AI gateway page's Keys is used before it. | Unset |
| `MOONSHOT_API_KEY` | Yes | A Moonshot API key for the AI gateway, for Kimi models routed there; a key pasted on the AI gateway page's Keys is used before it. | Unset |
| `OPENAI_API_KEY` | Yes | An OpenAI API key for the gateway's embeddings, which the products' search uses (the embed tier's default model is OpenAI's); chat is never routed to it, and without it an OpenAI embedding model answers 503. | Unset |
| `VOYAGE_API_KEY` | Yes | A Voyage AI API key for the gateway's embeddings, when the embed tier is routed to a Voyage model; chat is never routed to it. | Unset |
| `AGENT_KEY_TTL_DAYS` | Yes | How many days a key minted for an agent lives unless the person minting it picks otherwise, from 0 to 3650, where `0` means no expiry; existing keys are unchanged. | Unset |
| `AGENT_TOKEN_TTL_SECONDS` | Yes | How many seconds an agent's access token from the `client_credentials` grant lives, from 60 to 86400. | Unset |
| `MCP_TRUSTED_REDIRECT_ORIGINS` |  | Https origins, comma separated, that a hand-made confidential OAuth client may use as its exact redirect address, such as `https://tools.example.com`; unset, only Claude's addresses and loopback are accepted. | Unset |
| `SUITE_EVENTS_PRIVATE_TARGETS` |  | Private hosts, IP addresses or CIDR ranges, comma or space separated, that suite event deliveries may reach, such as an agent on the same server; link-local and cloud metadata addresses are always refused, and a malformed list stops Admin from starting. | Unset |
| `BACKUP_PASSPHRASE_FILE` |  | The file holding the passphrase nightly backups are encrypted with; without one, the backup refuses to run. | `/etc/foxden/management-backup.pass` when that file exists |
| `BACKUP_RCLONE_REMOTE` | Yes | The rclone remote, as `name:path`, that each nightly backup is copied to off the server; unset, backups stay on the server only. | Unset |
| `BACKUP_ALERT_CMD` |  | A shell command the nightly backup runs when it fails, such as a request to a monitoring service; the failure message is in BACKUP_ALERT_MSG. | Unset |
| `BACKUP_HEARTBEAT_CMD` |  | A shell command the nightly backup runs when it succeeds, such as a heartbeat ping to a monitoring service. | Unset |
| `FOXDEN_CONTROL_SOCKET` |  | The unix socket of a control service you run yourself, set with FOXDEN_CONTROL_KEY by `foxden console on`; unset, Admin uses the control service in its own stack, which lets the console change server settings and run server actions. | Unset |
| `FOXDEN_CONTROL_KEY` | Yes | The key, 64 hex characters, that signs Admin's requests to the control service at FOXDEN_CONTROL_SOCKET; unset, the key is derived from APP_SECRET for the control service in Admin's own stack. | Unset |
| `MONITOR_ALERT_CMD` |  | A shell command the five-minute health check runs when something is wrong (the app or database down, a container unhealthy, no backup in 26 hours), such as a request to a monitoring service; the reason is in MONITOR_ALERT_MSG, and unset the failure is only logged. | Unset |
| `MONITOR_HEARTBEAT_CMD` |  | A shell command the five-minute health check runs when all is well, such as a heartbeat ping to a monitoring service, so a server that stops checking in raises the alarm itself. | Unset |
| `CODEFOX_SUITE` |  | The products installed on this server, comma separated, as `foxden init` writes it; the app switcher, the links between products and the secrets derived from the server's box key read it. | Unset |
| `ANTHROPIC_BASE_URL` |  | Another address for the Anthropic API, such as a proxy in front of it. | Anthropic's public API |
| `FOXDEN_CONTROL` |  | Set to `off` to switch off the control service that runs in Admin's own stack, so the console shows server settings and changes none; unset, it runs. | Unset |
