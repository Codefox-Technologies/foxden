---
title: Arctic settings
type: reference
generated: tools/foxden/manifests/recall.yaml
order: 10
---

# Arctic settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Arctic's `.env` file on your server: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks | What it is for | Where to get it |
| --- | --- | --- | --- | --- |
| `RECALL_REGISTRY_USERNAME` |  | Registry username, only for private images (blank = public) | The user name of the read-only registry credential this install pulls Arctic's images with, also used by the updater and the update check; blank reads the registry anonymously, which works only for public images. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in, which is all public images need. |
| `RECALL_REGISTRY_TOKEN` | Yes | Registry pull token, only for private images (blank = public) | The token of that registry credential, such as a GitHub token with only the `read:packages` scope; rotate it together with RECALL_REGISTRY_USERNAME. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in. |
| `ARCTIC_BASIC_AUTH_USER` |  | Basic-Auth username for the interim gate | The user name of the password gate the built-in Caddy edge puts in front of the whole site, with ARCTIC_BASIC_AUTH_HASH. | Any username for Arctic's interim sign-in gate.. Blank: `arctic`. |
| `AUTH_GOOGLE_ID` |  | Google OAuth client id | The OAuth client ID of a Google Cloud app, which with AUTH_GOOGLE_SECRET adds Google sign-in and the Google Calendar connection; unset, neither appears. | [console.cloud.google.com](https://console.cloud.google.com/apis/credentials). Blank: Google sign-in and the Google features are off; add the client later on Admin's Connections page. |
| `AUTH_GOOGLE_SECRET` | Yes | Google OAuth client secret | The client secret of that Google OAuth app. | [console.cloud.google.com](https://console.cloud.google.com/apis/credentials). Blank: Off, with the client ID. |
| `AUTH_MICROSOFT_ID` |  | Microsoft Entra app (client) id | The application (client) ID of a Microsoft Entra app, which with AUTH_MICROSOFT_SECRET adds Microsoft sign- in and the Outlook calendar connection; unset, no Microsoft option appears. | [entra.microsoft.com](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade). Blank: Microsoft sign-in is off; add the app later on Admin's Connections page. |
| `AUTH_MICROSOFT_SECRET` | Yes | Microsoft Entra client secret | The client secret value (not its ID) of that Microsoft Entra app. | [entra.microsoft.com](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade). Blank: Off, with the client ID. |
| `AUTH_MICROSOFT_TENANT` |  | Microsoft Entra directory (tenant) id | The Microsoft directory (tenant) ID that Microsoft sign-in and calendars are pinned to; it admits nobody by itself. | The Microsoft 365 directory (tenant) ID, a GUID on the Entra app's Overview.. Blank: Off, with the client ID. |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `BOT_SERVICE_SECRET` | Yes | The shared secret that signs the app's requests to the bot service and the bot's callbacks to the app; the same value in the app and every bot container, and without it bots refuse every request. |
| `AUTH_SECRET` | Yes | The secret that signs sign-in sessions and, while CALENDAR_TOKEN_KEY is unset, the key calendar tokens and transcripts are encrypted with; changing it signs everyone out and can make stored transcripts unreadable. |
| `ARCTIC_UPDATER_SECRET` | Yes | The secret the app and its box updater share to sign update and restart requests; unset, Settings, Updates cannot update or restart Arctic. |
| `ARCTIC_BASIC_AUTH_HASH` | Yes | The bcrypt hash of that gate's password, from `caddy hash-password`, with every `$` doubled to `$$` in this file. |
| `CRON_SECRET` | Yes | The secret a scheduled job sends in the `X-Cron-Secret` header to call Arctic's cron endpoints (calendar sync, the CRM backfill and the fleet check); unset, those endpoints answer 503. |
| `ARCTIC_SETUP_TOKEN` | Yes | The token in the one-time setup link (`/signin?setup=<token>`) that creates the first manager account; blank, nobody can create that account, and it is not needed once a manager exists. |
| `POSTGRES_PASSWORD` | Yes | The password of the database owner in the product's own Postgres container, used by migrations and backups; hex only, since it is placed in a connection URL. |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `APP_URL` |  | The public address of Arctic, such as `https://meet.example.com`, used for sign-in callbacks and every link it shows people or posts into a meeting chat; it must be the public domain, not an internal address. |
| `ARCTIC_DOMAIN` |  | The domain the built-in Caddy edge (the `tls` profile) serves Arctic on and gets a certificate for, such as `meet.example.com`. |
| `ADMIN_EMAILS` |  | Email addresses, comma separated, that are managers in Arctic (they connect the bot account and keep the install-wide settings) and may always sign in. |
| `ARCTIC_ACME_EMAIL` |  | The email address the built-in Caddy edge registers with Let's Encrypt for certificate notices. |
| `ALLOWED_EMAIL_DOMAINS` |  | Email domains, comma separated, whose accounts may sign in through Google, Microsoft or OIDC, the first being the home organization; unset, any domain may sign in. |

## Optional

The app works without these. A new install starts each one as it is in the example file, which the **Default** column gives: a value, or the default the app uses while the setting is blank. The installer sets some of them for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `FOXDEN_INGRESS` |  | `shared` when `foxden init` installed Arctic behind one proxy shared with other products, written by the installer; blank is a standalone install with its own edge. | Unset |
| `TAG` |  | The image tag every service of this product runs, a commit SHA or `latest`; `foxden update` moves it and `foxden config set TAG` pins it. | `latest` |
| `COMPOSE_FILE` |  | The Compose files this install runs, separated by `:`, written by `foxden init` so the scripts and a plain `docker compose` run the same stack. | Unset |
| `BOX_POSTGRES` |  | The box's one Postgres server the product's database lives on (foxden-postgres); blank means the product's own db service. | Unset |
| `UPDATER_MIN_FREE_GB` |  | The free disk space, in GB, the updater requires before it applies an update. | `4` |
| `ARCTIC_AUTO_UPDATE` |  | `1` turns automatic updates on for a fresh install; once a manager chooses in Settings, Updates, that choice wins over this line. | Unset |
| `CRM_WEBHOOK_SCOPED` |  | `1` also sends meetings not shared with the whole organization, each naming who may read it, for a receiver that enforces that list itself; Fennec refuses them. | Unset |
| `IMPORT_DIR` |  | The folder where an imported recording waits while it is converted and transcribed. | an `arctic-imports` folder in the system's temporary folder |
| `ARCTIC_IMPORTS` |  | `off` turns importing recordings off for everyone, for a server open to strangers; any other value, blank included, leaves imports on. | Unset |
| `CODEFOX_APEX` |  | The domain every suite product's address is built from, such as `example.com` for `crm.example.com`; a bare domain with no scheme, and it never turns a feature on by itself. | Unset |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `COMPOSE_PROFILES` |  | The optional Compose services to run, comma separated: `tls` adds the built-in Caddy edge on ports 80 and 443, and updates are the box updater's, which needs no profile; unset, no edge runs and a proxy on the host fronts the app. | Unset |

## Set once

Written at install and never changed afterwards.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `STACK_NAME` |  | The Compose project name, which prefixes every volume and names the backup target; changing it on a running server leaves the data in the old volumes and brings the stack up empty. |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. The **Default** column gives what a new install starts with: a value, or the default the app uses while the setting is blank.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `AUTH_TRUST_HOST` |  | Tells the sign-in library to trust the host a proxy forwards; Arctic already trusts it in its code, so this line changes nothing. | `true` |
| `CALENDAR_TOKEN_KEY` | Yes | The key that stored calendar connections and transcript text are encrypted with; unset, AUTH_SECRET is used, and changing whichever is in use without CALENDAR_TOKEN_KEY_PREVIOUS set to the old value makes them unreadable. | Unset |
| `AUTH_OIDC_ID` |  | The client ID registered with an OpenID Connect provider, which with AUTH_OIDC_SECRET and AUTH_OIDC_ISSUER adds sign-in through that provider. | Unset |
| `AUTH_OIDC_SECRET` | Yes | The client secret registered with that OpenID Connect provider. | Unset |
| `AUTH_OIDC_ISSUER` |  | The issuer address of that OpenID Connect provider, such as `https://id.example.com`, without a trailing slash. | Unset |
| `AUTH_MICROSOFT_ORG_CALENDAR` |  | `on` syncs every member's Microsoft calendar without each person connecting it; it needs the Entra app's Calendars.Read application permission with admin consent and a real tenant ID in AUTH_MICROSOFT_TENANT, and any other value is off. | Unset |
| `ENTRA_ALLOWED_TENANTS` |  | Microsoft directory (tenant) IDs, comma separated, whose members may sign in through Microsoft without matching ALLOWED_EMAIL_DOMAINS; unset, Microsoft sign-in follows the same rule as Google (an allowed domain, an invitation or an existing account). | Unset |
| `CODEFOX_AUTH_ISSUER` |  | The address of your Foxden Admin to sign in through; set, sign-in goes through Admin and the Google, Microsoft and OIDC sign-in buttons go away (their calendar connections stay), so APP_URL must be right first. | Unset |
| `MEMBERSHIP_ADMIN_URL` |  | The address of an outside directory's people screen, when that directory decides who may use Arctic; set, invitations and deactivation are refused here with a pointer to it, and sessions renew daily through the identity provider. | Unset |
| `ARCTIC_ADMISSION` |  | Who may get an account once a sign-in provider vouches for them: `open` admits anyone it vouches for (within ALLOWED_EMAIL_DOMAINS), `members` only existing accounts, invited people and ADMIN_EMAILS; any other value reads as `members`. | `open` |
| `ARCTIC_SIGN_IN_MANAGED_BY` |  | The name of the service that manages this server's sign-in, such as `Foxden Cloud`; set, the allowed domains, manager emails, sign-in issuer, OIDC client and membership address are read from this file only and cannot be changed in Arctic. | Unset |
| `SUITE_SIGNOUT_COOKIE` |  | The name of the cookie another suite broadcasts sign-outs on, when this Arctic sits in a suite outside Foxden; set, signing out also ends the OIDC provider's session, and a newer broadcast signs people out here. | Unset |
| `AUTH_LEGACY_PROVIDERS` |  | `keep` leaves Google, Microsoft and OIDC sign-in beside Admin sign-in while CODEFOX_AUTH_ISSUER is set, for a staged move; any other value hides them. | Unset |
| `AUTH_SSO_LABEL` |  | The name the sign-in screen gives the OpenID Connect provider, in place of the host in AUTH_OIDC_ISSUER; it can also be set in Arctic's settings. | Unset |
| `SUPPORT_EMAIL` |  | The public address the sign-in screen tells a refused person to write to; unset, it says to ask a manager, and it can also be set in Arctic's settings. | Unset |
| `EXPLICIT_ORG_DOMAINS` |  | Extra email domains that belong to an existing organization, as comma-separated `domain=org_id` pairs (such as `example.org=org_example_com`); unset, each domain is its own organization. | Unset |
| `CRM_WEBHOOK_URL` |  | The inbound webhook address of a CRM, such as Fennec, that each meeting's notes are sent to, signed with CRM_WEBHOOK_SECRET and retried until it answers; unset, nothing is sent. | Unset |
| `CRM_WEBHOOK_SECRET` | Yes | The secret that signs those CRM deliveries; the same value as the receiver's, such as Fennec's ARCTIC_WEBHOOK_SECRET. | Unset |
| `CRM_WEBHOOK_FOLLOW_VISIBILITY` |  | `1` also tells the CRM to drop a meeting (`meeting.deleted`) that is deleted or no longer shared with the whole organization; leave it unset for Fennec. | Unset |
| `LIBRARY_ORIGIN` |  | The address of Vulpes, such as `https://library.example.com`, for the app switcher and as where meetings are filed once LIBRARY_ARCTIC_SECRET is set; it is never worked out from CODEFOX_APEX, so set it to pair Arctic with Vulpes. | Unset |
| `LIBRARY_ARCTIC_SECRET` | Yes | The secret Arctic and Vulpes share (32 or more characters, the same value as Vulpes' LIBRARY_ARCTIC_SECRET), which with LIBRARY_ORIGIN turns on filing meetings shared with the whole organization as pages in Vulpes; unset, nothing goes to Vulpes. | Unset |
| `GROWTH_ORIGIN` |  | The address of Swift, the marketing app (campaigns, sign-up forms and their audience), for the app switcher; CODEFOX_APEX never fills it. | Unset |
| `GROWTH_ARCTIC_SECRET` | Yes | The secret Arctic and Swift share (the same value as Swift's GROWTH_ARCTIC_SECRET), which lets Swift ask for a member's booking link to put in an outreach email; unset, Swift's door is closed. | Unset |
| `SECHURA_ORIGIN` |  | The work management app address for the app switcher. Leave blank to hide its tile. | Unset |
| `ARCTIC_SECHURA_SECRET` | Yes | The secret Arctic and Sechura share (the same value as Sechura's ARCTIC_SECHURA_SECRET), which with SECHURA_ORIGIN lets a person put a meeting's action items on a board, and ticks one off when it is finished there; unset, nothing is offered. | Unset |
| `BRAND_NAME` |  | The product name Arctic shows in its pages, emails and notetaker, for a white-labelled install. | `Arctic` |
| `BRAND_DESCRIPTOR` |  | The word shown beside the name in the logo lockup; dropped when BRAND_NAME changes the name. | `Meet` |
| `BOT_NAME` |  | The name the notetaker types in when it joins Teams and Zoom calls (a signed-in Google Meet join shows the bot account's own name). | BRAND_NAME followed by `Notetaker` |
| `BOT_ACCOUNT_NAME` |  | The display name of the bot's Google account exactly as a Meet participant list shows it, which the notetaker uses to recognise itself; if it is wrong, the bot counts itself as a participant and never leaves on its own. | BOT_NAME |
| `BRAND_HANDLE` |  | The word that calls the notetaker in a meeting chat (`@<handle> help`); `@arctic` always works too. | BRAND_NAME in lower case without spaces |
| `BRAND_BYLINE` |  | The attribution under the logo and on the notetaker's camera tile; `none` hides it. | `by Codefox` |
| `BRAND_MARK_URL` |  | The square logo and favicon, as a path in the app (such as `/brand-custom/mark.svg`) or an https address; anything else falls back to Arctic's own mark. | Unset |
| `BRAND_LOCKUP_LIGHT_URL` |  | The full logo for light backgrounds, as an app path or an https address; with a new BRAND_NAME and no logo given, the mark and the name are shown as text. | Unset |
| `BRAND_LOCKUP_DARK_URL` |  | The full logo for dark backgrounds, as an app path or an https address; unset, the light one is used. | Unset |
| `ARCTIC_DEPLOYMENT` |  | `managed` when Arctic's own sign-in is the only gate (it then refuses every request until a sign-in method is set) or `selfhost` when a password gate at the edge fronts it. | `managed` while CODEFOX_AUTH_ORIGIN is set, else `selfhost` |
| `ARCTIC_PASSWORD_SIGNIN` | Yes | Built-in email and password sign-in: `on`, `off`, or blank for automatic (on while no Google, OIDC or Admin sign-in is set); it always needs DATABASE_URL and AUTH_SECRET. | automatic |
| `CODEFOX_AUTH_ORIGIN` |  | The address of your Foxden Admin, which Arctic reads its access feed from and sends every AI request through, with CODEFOX_AUTH_FEED_SECRET; unset, AI is off, and Arctic does not fill it from CODEFOX_APEX. | Unset |
| `CODEFOX_AUTH_FEED_SECRET` | Yes | The shared secret Arctic signs its requests to Admin with (access feed, AI and activity); the same value as Admin's FEED_SECRET_RECALL, at least 32 characters. | Unset |
| `ACCESS_ENFORCEMENT` |  | What Arctic does with Admin's access feed: `off` ignores it, `shadow` only logs who would be turned away, and `enforce` turns them away; any other value reads as `shadow`. | `shadow` |
| `RESEND_API_KEY` | Yes | The Resend API key Arctic sends its mail with (meeting write-ups, recaps and invitations); without it and RESEND_FROM_EMAIL, those emails are off. | Unset |
| `RESEND_FROM_EMAIL` |  | The sender of that mail, such as `Arctic <meet@example.com>`, on a domain verified in Resend. | Unset |
| `BACKUP_PASSPHRASE_FILE` |  | The file holding the passphrase nightly backups are encrypted with; without one, the backup refuses to run. | Unset |
| `BACKUP_RCLONE_REMOTE` | Yes | The rclone remote, as `name:path`, that each nightly backup is copied to off the server; unset, backups stay on the server only. | Unset |
| `BACKUP_ALERT_CMD` |  | A shell command the nightly backup runs when it fails, such as a request to a monitoring service; the failure message is in BACKUP_ALERT_MSG. | Unset |
| `BACKUP_HEARTBEAT_CMD` |  | A shell command the nightly backup runs when it succeeds and its copy reached BACKUP_RCLONE_REMOTE (a backup kept on the server only sends none), such as a heartbeat ping to a monitoring service. | Unset |
| `MONITOR_ALERT_CMD` |  | A shell command the five-minute health check (`deploy/monitor.sh`) runs when something is wrong, such as a request to a monitoring service; the problem is in MONITOR_ALERT_MSG. | Unset |
| `MONITOR_HEARTBEAT_CMD` |  | A shell command the five-minute health check runs when everything is healthy, such as a heartbeat ping, so a server that stops checking in raises the alarm itself. | Unset |
| `EXPECTED_BOT_INSTANCES` |  | How many bot instances this server runs (4 on the standard stack, 1 with the single-bot overlay), which the health check makes sure are all answering; unset, it does not count them. | Unset |
| `MONITOR_FLEET_URL` |  | The address of Arctic's fleet check (usually `http://127.0.0.1:3000/api/cron/fleet-check`), which the health check asks with CRON_SECRET about failing meetings; unset, that check is skipped. | Unset |
| `ARCTIC_ACME_CA` |  | The ACME directory the built-in Caddy edge gets certificates from; point it at Let's Encrypt's staging directory while testing an install, to stay clear of the production rate limit. | `https://acme-v02.api.letsencrypt.org/directory` |
| `ARCTIC_BASIC_AUTH_GATE` |  | `off` removes the built-in edge's password gate once Arctic's own sign-in protects the site; any other value, blank included, keeps it. | `on` |
| `ARCTIC_UPDATE_CHECK` |  | `off` stops Settings, Updates from asking the image registry whether a newer version exists; any other value, blank included, leaves the check on. | Unset |
| `ARCTIC_GRAVATAR` |  | `on` asks gravatar.com for a photo, by a hash of the email address, for people shown without one; any other value, blank included, sends nothing to Gravatar. | Unset |
| `TRANSCRIBE_LLM_URL` |  | The base address (without `/v1`) of an OpenAI-compatible model server on this same machine, such as Ollama, that fixes misheard names and terms in finished transcripts; the correction pass runs only when TRANSCRIBE_LLM_MODEL is set too. | Unset |
| `TRANSCRIBE_LLM_MODEL` |  | The model that server runs for transcript corrections, such as a small 7B to 8B instruct model; the correction pass runs only when TRANSCRIBE_LLM_URL is set too. | Unset |
| `TRANSCRIBE_LLM_TIMEOUT_MS` |  | How long one transcript correction request may take, in milliseconds (at least 1000). | `120000` |
| `BOT_SERVICE_URLS` |  | The bot service instances the app hands meetings to, as comma-separated URLs, each meeting going to a free one; set it only to change the instances the compose file runs. | `http://bot-service:8787,http://bot-service-2:8787,http://bot-service-3:8787,http://bot-service-4:8787` |
| `BOT_APP_URL` |  | The address the bot containers reach the app at, inside the Compose network; set it only if the app runs under another name. | `http://app:3000` |
| `BOT_GOOGLE_PASSWORD` | Yes | The password of the bot's Google account, used only when Google asks it to verify itself during a join; unset, such a join fails and asks for the account to be signed in again, and it can also be set in Arctic's settings. | Unset |
| `BOT_ZOOM_EMAIL` |  | The email of a Zoom account for the notetaker (email and password sign-in, not SSO, two-factor off), used only when a host admits signed-in Zoom users only; unset, the notetaker joins Zoom as a guest. | Unset |
| `BOT_ZOOM_PASSWORD` | Yes | The password of that Zoom account; it can also be set in Arctic's settings. | Unset |
| `BOT_BRAND_IMAGE` |  | The image the notetaker's camera tile falls back to when its rendered tile art cannot be read. | `/app/assets/fox.png` |
| `BOT_BRAND_TILE_DIR` |  | The folder of rendered art the notetaker's camera tile shows (made by `scripts/render-tile-cards.mjs`); point it at your own to white-label the tile. | `/app/assets/tile` |
| `STT_THREADS` |  | The processor threads the bundled speech-to-text service uses for each request; set it to `1` on a two-core server that runs one bot. | `2` |
| `STT_PARALLEL` |  | How many recordings the bundled speech-to-text service transcribes at once. | `2` |
| `STT_IDLE_UNLOAD_SEC` |  | Seconds with no transcription before the speech-to-text model leaves memory; the next request loads it again in a few seconds. `0` keeps it loaded. | `600` |
