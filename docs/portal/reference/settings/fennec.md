---
title: Fennec settings
type: reference
generated: tools/foxden/manifests/fennec.yaml
order: 10
---

# Fennec settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Fennec's `.env` file on your server: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks | What it is for | Where to get it |
| --- | --- | --- | --- | --- |
| `GOOGLE_CLIENT_ID` |  | Google OAuth client id (Google sign-in and the Workspace integration) | The client ID of your own Google OAuth app, for signing in with Google and, in a product that connects Google accounts, for that connection; set it with GOOGLE_CLIENT_SECRET. | [console.cloud.google.com](https://console.cloud.google.com/apis/credentials). Blank: Google sign-in and the Google features are off; add the client later on Admin's Connections page. |
| `GOOGLE_CLIENT_SECRET` | Yes | Google OAuth client secret | The client secret of your own Google OAuth app, the other half of GOOGLE_CLIENT_ID. | [console.cloud.google.com](https://console.cloud.google.com/apis/credentials). Blank: Off, with the client ID. |
| `ENTRA_CLIENT_ID` |  | Microsoft Entra app (client) id | The application (client) ID of your own Microsoft Entra app registration, for signing in with Microsoft; set it with ENTRA_CLIENT_SECRET. | [entra.microsoft.com](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade). Blank: Microsoft sign-in is off; add the app later on Admin's Connections page. |
| `ENTRA_CLIENT_SECRET` | Yes | Microsoft Entra client secret | The client secret of your own Microsoft Entra app registration, the other half of ENTRA_CLIENT_ID. | [entra.microsoft.com](https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade). Blank: Off, with the client ID. |
| `ENTRA_ALLOWED_TENANTS` |  | Microsoft Entra directory (tenant) id | Microsoft Entra tenant IDs, comma or space separated, whose members may sign in without a matching email domain or an invitation. | The Microsoft 365 directory (tenant) ID, a GUID on the Entra app's Overview.. Blank: Off, with the client ID. |
| `SEED_ORG_NAME` |  | Organisation name (shown in the app and on outbound email) | The organisation's name on a fresh install, read once by the first start; rename it later in Settings. | The company's name. With Admin in the install it is worked out from the Owner's email domain (from the apps' own domain when that address is a personal one), and renamed later on Admin's Company page.. Blank: With Admin: the company's domain until it is renamed in Admin. Alone: refused. |
| `UPDATER_REGISTRY_USERNAME` |  | Registry username, only for private images (blank = public) | The username for pulling the product's images from a private registry; blank pulls public images without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in, which is all public images need. |
| `UPDATER_REGISTRY_TOKEN` | Yes | Registry pull token, only for private images (blank = public) | The token for pulling the product's images from a private registry, with UPDATER_REGISTRY_USERNAME; blank pulls without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in. |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | Yes | The password of the database owner in the product's own Postgres container, used by migrations and backups; hex only, since it is placed in a connection URL. |
| `FENNEC_DB_APP_PASSWORD` | Yes | The password of `fennec_app`, the database login the app and worker use (they never see the owner's); random and URL safe, such as from `openssl rand -hex 32`, and `foxden init` generates it. |
| `APP_SECRET` | Yes | The root secret every encryption and signing key in the product is derived from; at least 32 characters, and back it up with the database. |
| `ACQUISITION_WORKER_SECRET` | Yes | Retired: Fennec no longer takes what the acquisition worker container sends, so leave this blank and that container off. |
| `UPDATER_SECRET` | Yes | The secret that signs requests to the box updater, which installs updates and restarts the product; `foxden init` generates it. |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `APP_ORIGIN` |  | The public address of this Fennec, such as `https://crm.example.com`; links in mail, the sign-in redirect addresses for Google, Microsoft and Admin, are built from it. |
| `DATABASE_URL` | Yes | The Postgres connection URL the app and worker use; the production compose file builds it from FENNEC_DB_APP_PASSWORD, so set it yourself only when running Fennec outside that file. |
| `SEED_OWNER_EMAIL` |  | The email address that becomes the first person who manages Fennec when they first sign in on a fresh install; ignored once the install is set up. |
| `ALLOWED_EMAIL_DOMAINS` |  | Email domains, comma separated, whose verified Google or Microsoft accounts may sign in and join; unset, nobody joins by domain alone. |

## Optional

The app works without these. A new install starts each one as it is in the example file, which the **Default** column gives: a value, or the default the app uses while the setting is blank. The installer sets some of them for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `TAG` |  | The image tag every service of this product runs, a commit SHA or `latest`; `foxden update` moves it and `foxden config set TAG` pins it. | `latest` |
| `UPDATER_MIN_FREE_GB` |  | The free disk space, in GB, the updater requires before it applies an update. | `4` |
| `UPDATER_SNAPSHOT_KEEP` |  | How many database snapshots, taken before each update, the updater keeps. | `2` |
| `UPDATER_AUTO_UPDATE` |  | Set to `1` to have the updater install each new release on its own (it checks hourly), or `0` to leave updates to you; `foxden init` writes `1` on a new install. | `0` |
| `UPDATER_CHECK` |  | Set to `0` to stop the updater asking the image registry for a newer build when Settings, Updates is opened (automatic updates then stay off too); the registry is reached only when someone runs `foxden update`. | `1` |
| `COMPOSE_FILE` |  | The Compose files this install runs, separated by `:`, written by `foxden init` so the scripts and a plain `docker compose` run the same stack. | `docker-compose.deploy.yml` |
| `BOX_POSTGRES` |  | The box's one Postgres server the product's database lives on (foxden-postgres); blank means the product's own db service. | Unset |
| `CODEFOX_APEX` |  | The domain the suite is served under, such as `example.com`; each product address not named in its own key is derived from it (`admin.`, `sign.`, `calls.`, `forms.` and so on), and unset, only addresses named one by one are linked. | Unset |
| `PEOPLE_MANAGED_BY` |  | Who manages this product's people and roles: `admin` hands it to Foxden Admin, and the product's own name keeps its own People page in charge. | the product's own name |
| `CAPE_DIAL` |  | `true` makes Cape this server's dialler, so every call button hands the number to Cape and Cape's calls move leads; `false` logs Cape's calls beside other providers' and leaves the call buttons as they are. Needs CAPE_FENNEC_SECRET and CAPE_ORIGIN. | `false` |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `GOOGLE_PROVIDER` |  | The Google Workspace integration (Gmail, Calendar, people photos): `google` uses the real APIs with GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, `mock` writes sample data and is for development, and `off` hides it. | `google` when the client pair is set, else `off` (`mock` in development) |
| `COMPOSE_PROFILES` |  | The optional Compose services to run, comma separated: `renderer` for quote PDFs, `worker` for the job worker in a container of its own (with WORKER_IN_APP=0). Updates are the box updater's and need no profile. | Unset |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. The **Default** column gives what a new install starts with: a value, or the default the app uses while the setting is blank.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `WORKER_IN_APP` |  | Whether the background jobs (email sync, reminders, nightly reports) run inside the app container (`1`, the default) or in the separate worker service (`0`, with `worker` in COMPOSE_PROFILES). | `1` |
| `MICROSOFT_PROVIDER` |  | The Microsoft 365 integration (Outlook mail and calendar, connected by each person): `microsoft` uses Graph through the Entra registration, `mock` serves sample data for development, and `off` keeps Microsoft for sign-in alone. | `microsoft` when ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET are set, else `off` (`mock` in development) |
| `MICROSOFT_APPLICATION_MAIL` |  | `true` lets the nightly engagement rollup read the Outlook mailboxes in ENGAGEMENT_MAILBOXES through an application permission, with nobody connecting; it needs MICROSOFT_PROVIDER at `microsoft`, a single Entra tenant and a grant from the Microsoft tenant's administrator. | `false` |
| `CODEFOX_SUITE` |  | The products installed on this server, comma separated, as `foxden init` writes it; the app switcher and the links between products read it. | Unset |
| `PAMPAS_ORIGIN` |  | The address of Pampas, the forms app, for the app switcher and the partner portal's Upload a lead form; filled from CODEFOX_APEX as `forms.` on the apex when unset. | Unset |
| `RESEND_API_KEY` | Yes | The Resend API key used to send email when EMAIL_BACKEND is `resend`. | Unset |
| `RESEND_WEBHOOK_SECRET` | Yes | The signing secret of the Resend delivery webhook, so the product can record deliveries and bounces; unset, those events are not received. | Unset |
| `EMAIL_FROM` |  | The sender, such as `Acme <hello@example.com>`, for a brand that has no sender address of its own; the domain must be verified in Resend, and `foxden email set` writes it with the key. Unset, those brands send as `no-reply@` the host of APP_ORIGIN (Resend's test sender in development). | Unset |
| `SMTP_URL` | Yes | Your own mail server, as `smtp://user:password@host:587` (STARTTLS when offered) or `smtps://user:password@host:465`, used to send mail while RESEND_API_KEY is unset; with neither, Fennec sends no mail. | Unset |
| `VAPID_PUBLIC_KEY` | Yes | The public half of the VAPID key pair for browser push notifications (generate both with `npx web-push generate-vapid-keys`); push is off unless both halves are set. | Unset |
| `VAPID_PRIVATE_KEY` | Yes | The private half of the VAPID key pair, set with VAPID_PUBLIC_KEY to turn on browser push notifications. | Unset |
| `VAPID_SUBJECT` |  | The contact push services use about this server, a `mailto:` address or an `https:` URL; set it when APP_ORIGIN is plain `http:`, which push services refuse. | APP_ORIGIN |
| `WEBSITE_WEBHOOK_SECRET` | Yes | The HMAC secret (16 or more characters) that signs leads posted to `/api/webhooks/website` by your website's contact form and by Pampas for the partner portal's Upload a lead; unset, that endpoint is off. | Unset |
| `SEED_OWNER_NAME` |  | The display name of that first person for the seed scripts (`npm run db:seed`); a real sign-in takes the name from the provider. | Unset |
| `ARCTIC_WEBHOOK_SECRET` | Yes | The shared secret (16 or more characters) that signs the finished-meeting notices Arctic posts to `/api/webhooks/arctic`, the same value on both; unset, that endpoint answers 503. | Unset |
| `ARCTIC_CALENDARS` |  | Who reads people's calendars for Fennec's timelines: `off`, Fennec itself; `on`, Arctic, for each person whose calendar Arctic follows, and a calendar connected only in Fennec is copied to Arctic once, with a notice to its person; `compare`, Fennec, with a count in the worker's log of how far the two agree. | `off` |
| `RECALL_WEBHOOK_SECRET` | Yes | An older name for ARCTIC_WEBHOOK_SECRET, still accepted beside it for installs set up before the rename; a new install leaves it unset. | Unset |
| `CLOUDTALK_WEBHOOK_TOKEN` | Yes | The static token (16 or more characters) CloudTalk sends in the `X-CloudTalk-Token` header when its automations post calls to Fennec; unset, the CloudTalk call webhook answers 503. | Unset |
| `CLOUDTALK_WEBHOOK_TOKEN_PREVIOUS` | Yes | The CloudTalk token being retired, accepted beside CLOUDTALK_WEBHOOK_TOKEN during a rotation and never on its own; clear it once a call has arrived with the new token. | Unset |
| `CLOUDTALK_API_KEY_ID` | Yes | The ID of a CloudTalk REST API key, set with CLOUDTALK_API_SECRET so call buttons place calls through CloudTalk and transcripts behind sign-in can be fetched. | Unset |
| `CLOUDTALK_API_SECRET` | Yes | The secret of the CloudTalk REST API key named by CLOUDTALK_API_KEY_ID. | Unset |
| `CALL_SIGNAL_EXTRACTION` |  | `true` reads each connected, transcribed call for signals (sentiment, next step, objection, timeline, budget) that feed deal predictions, one AI call per call; it needs AI through Foxden Admin. | `false` |
| `CALL_TRANSCRIPTION` |  | `true` transcribes call recordings through Foxden Admin's AI gateway instead of fetching the call provider's transcript; unset or `false` sends no audio anywhere, and without Admin calls are not transcribed. | `false` |
| `GOOGLE_SA_KEY_BASE64` | Yes | A Google service-account JSON key, base64 encoded, with domain-wide delegation, for the nightly team engagement rollup over the mailboxes in ENGAGEMENT_MAILBOXES (else every active user's). | Unset |
| `ENGAGEMENT_MAILBOXES` |  | The mailbox addresses, comma separated, the nightly engagement rollup reads; unset, the Google rollup reads every active user's, and MICROSOFT_APPLICATION_MAIL requires it. | Unset |
| `GOOGLE_SIGNIN_ONLY` |  | `true` uses Google for sign-in alone, so no Gmail, Calendar or directory access is asked for or read; `false` lets each Google sign-in also connect that person's mail and calendar. | `false` |
| `PHONE_REGION` |  | The country a phone number written without `+` is read as, which decides each contact's stored number and how calls are matched to them: a code such as `US` (with Canada), `GB`, `ZA` or `AE`, or `NONE` to not guess; changing it does not rewrite numbers already stored. | the region picked on screen, else `NONE` |
| `BUSINESS_TIMEZONE` |  | The IANA time zone the business day runs on, such as `Europe/London`: it decides task due dates, SLA deadlines, when nightly jobs run, where months start in reports, and the zone dates are shown in; set here, it cannot be changed on screen. | the zone picked on screen, else `UTC` |
| `BUSINESS_WEEK` |  | The days the business works, as weekday numbers (0 is Sunday) or names, such as `1,2,3,4,5` or `sun-thu`; other days are closed like holidays, and set here it cannot be changed on screen. | the week picked on screen, else Monday to Friday |
| `BUSINESS_HOURS` |  | The working hours, as `HH:MM-HH:MM` on a 24-hour clock in the business time zone: they set when missed-call and paper tasks fall due, the first-response SLA, and when some pop-ups may go out; set here, they cannot be changed on screen. | the hours picked on screen, else `09:00-18:00` |
| `BUSINESS_HOLIDAYS` |  | Public holidays, as comma or space separated `YYYY-MM-DD` dates in the business time zone, closed like a day off the week; dates do not repeat, so list each year's. | the dates picked on screen, else none |
| `DISABLED_MODULES` |  | Optional parts of Fennec a new install starts with switched off (afterwards they are switched in Fennec's Settings, Workspace), comma or space separated, from `partners`, `catalogue` and `documents`; a module switched off leaves the menu, its pages and MCP tools, its background work stops, and an unknown name stops startup. | Unset |
| `BACKUP_PASSPHRASE_FILE` |  | The file holding the passphrase nightly backups are encrypted with; without one, the backup refuses to run. | `/etc/foxden/fennec-backup.pass` when that file exists |
| `BACKUP_RCLONE_REMOTE` | Yes | The rclone remote, as `name:path`, that each nightly backup is copied to off the server; unset, backups stay on the server only. | Unset |
| `BACKUP_KEEP_DAYS` |  | How many days of backups to keep, on the server and on the remote. | `14` |
| `BACKUP_ALERT_CMD` |  | A shell command the nightly backup runs when it fails, such as a request to a monitoring service; the failure message is in BACKUP_ALERT_MSG. | Unset |
| `BACKUP_HEARTBEAT_CMD` |  | A shell command the nightly backup runs when it succeeds, such as a heartbeat ping to a monitoring service. | Unset |
| `LUSHA_API_KEY` | Yes | A Lusha API key; set, lead and contact pages offer Enrich with Lusha, which fills missing details from Lusha and spends Lusha credits on each click. | Unset |
| `SLACK_BOT_TOKEN` | Yes | The bot token of a Slack app in the channel your outbound agents post in, set with OUTBOUND_SLACK_CHANNEL; with both, the agents' posts are readable over MCP and lead pages offer Feedback to the agent. | Unset |
| `OUTBOUND_SLACK_CHANNEL` |  | The ID (`C...`) of the Slack channel the outbound agents post in, read and written with SLACK_BOT_TOKEN. | Unset |
| `SLACK_API_ORIGIN` |  | Where Fennec reaches Slack's Web API; change it only to go through a proxy. | `https://slack.com` |
| `CODEFOX_AUTH_FEED_SECRET` | Yes | The shared secret for reading Admin's access feed and workspace profile; the same value as the matching FEED_SECRET_* key in Admin, at least 32 characters. | Unset |
| `CODEFOX_AUTH_ORIGIN` |  | The address of your Foxden Admin, which this product reads its access feed and workspace profile from; filled from CODEFOX_APEX when unset. | Unset |
| `ACCESS_ENFORCEMENT` |  | What the product does with Admin's access feed: `off` ignores it, `shadow` only logs who would be turned away, and `enforce` turns them away. | `shadow` |
| `CODEFOX_AUTH_ISSUER` |  | The address of your Foxden Admin as the sign-in provider; set, people sign in through Admin and Fennec's own Google and Microsoft buttons go away, while the password form and the Google client's mail and calendar access stay. | Unset |
| `CORSAC_WEBHOOK_SECRET` | Yes | The secret Fennec and Corsac share, the same value as Corsac's CODEFOX_EVENT_SECRET (32 or more characters, which Corsac requires): it checks completed-document events from Corsac and signs Fennec's file fetches back; unset, that exchange is off. | Unset |
| `CORSAC_ACTIVITY_WEBHOOK_SECRET` | Yes | The `whsec_` signing secret Corsac shows once when its public webhook for `recipient.viewed` and `recipient.signed` points at `/api/webhooks/corsac/activity`, so Fennec records when a signer opens and signs a document; `foxden link set` writes it, and the endpoint answers 503 while unset. | Unset |
| `CORSAC_API_KEY` | Yes | A Corsac API key with the `full` scope, best a service account's, that Fennec uses to prepare NDA and SOW drafts from Corsac templates when a deal reaches a stage; `foxden link set` writes it, and the feature is off while it or CORSAC_ORIGIN is unset. | Unset |
| `CORSAC_ORIGIN` |  | Corsac's address, the only host Fennec fetches signed files from and prepares drafts on; filled from CODEFOX_APEX as `sign.` on the apex when unset. | Unset |
| `CAPE_FENNEC_SECRET` | Yes | The shared secret that links Cape and Fennec so calls reach the relationship timeline; the same value on both, and the link is off while unset. | Unset |
| `CAPE_ORIGIN` |  | Cape's address, the only host Fennec fetches call recordings from and hands numbers to; filled from CODEFOX_APEX as `calls.` on the apex when unset. | Unset |
| `LIBRARY_FENNEC_SECRET` | Yes | The shared secret that links Vulpes and Fennec for client spaces and deal rooms; the same value on both, and the link is off while unset. | Unset |
| `LIBRARY_ORIGIN` |  | Vulpes' address, for client spaces, document moves and file storage; never filled from CODEFOX_APEX, so name it whenever LIBRARY_FENNEC_SECRET or LIBRARY_FILES_SECRET is set. | Unset |
| `GROWTH_ORIGIN` |  | The address of Swift, the marketing app (campaigns, sign-up forms and their audience), for the app switcher; CODEFOX_APEX never fills it. | Unset |
| `SECHURA_ORIGIN` |  | The work management app address for the app switcher. Leave blank to hide its tile. | Unset |
| `CULPEO_FENNEC_SECRET` | Yes | The shared secret that links Culpeo and Fennec, so Culpeo can look up a visitor and add them as a lead; the same value on both, off while unset. | Unset |
| `GROWTH_FENNEC_SECRET` | Yes | The shared secret that links Swift and Fennec, so Swift can mail Fennec's contacts and an unsubscribe in either stops both; the same value on both, off while unset. | Unset |
| `SECHURA_FENNEC_SECRET` | Yes | The shared secret that links Sechura and Fennec, so a client account in Sechura can be linked to a company here and the company's page shows the work in hand; the same value on both, off while unset. | Unset |
| `LIBRARY_FILES_SECRET` | Yes | The secret that lets this product keep its files in Vulpes, the same value as Vulpes' FILES_SECRET_ key for it; unset, files stay on this server unless the suite links the two. | Unset |
| `FENNEC_RENDERER_URL` |  | The address of the PDF renderer container, `http://renderer:3482` once `renderer` is in COMPOSE_PROFILES; set, quotes get a Download PDF button, and Print works either way. | Unset |
| `ADMIN_ORIGIN` |  | The address of your Foxden Admin that this product reports its MCP tool calls to, for Admin's audit log; unset, nothing is reported. | Unset |
| `FENNEC_ORIGIN` |  | Fennec's own public address in the suite, for the app switcher and the link card shown when a page is shared; name it only where the suite is not on one apex. | `crm.` on CODEFOX_APEX |
| `RECALL_ORIGIN` |  | The address of Arctic, the meetings app, for the app switcher and links to meetings; name it only where the suite is not on one apex. | `meet.` on CODEFOX_APEX |
| `COMMUNICATIONS_ORIGIN` |  | The address of Culpeo, the support and knowledge app, for the app switcher and links to it; name it only where it is not under the suite's apex at the usual host. | `agent.` on CODEFOX_APEX |
| `BUSINESS_WEEK_START` |  | The first day of the business week, as a weekday number (0 is Sunday) or a name such as `sun`; it sets where weeks begin in reports, period menus and calendars, and set here it cannot be changed on screen. | the day picked on screen, else Monday |
