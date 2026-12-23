---
title: Culpeo settings
type: reference
generated: tools/foxden/manifests/communications.yaml
order: 10
---

# Culpeo settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Culpeo's `.env` file on your server: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks | What it is for | Where to get it |
| --- | --- | --- | --- | --- |
| `ORG_NAME` |  | Organisation name (shown in the app and to visitors in the chat) | Your company's name, shown on the sign-in page, as the chat widget's default title and in emails, and used by AI replies to introduce themselves; while Admin is connected, Admin's company name is shown instead everywhere except AI replies. | The company's name. With Admin in the install it is worked out from the Owner's email domain (from the apps' own domain when that address is a personal one), and renamed later on Admin's Company page.. Blank: With Admin: the company's domain until it is renamed in Admin. Alone: refused. |
| `UPDATER_REGISTRY_USERNAME` |  | Registry username, only for private images (blank = public) | The username for pulling the product's images from a private registry; blank pulls public images without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in, which is all public images need. |
| `UPDATER_REGISTRY_TOKEN` | Yes | Registry pull token, only for private images (blank = public) | The token for pulling the product's images from a private registry, with UPDATER_REGISTRY_USERNAME; blank pulls without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in. |
| `SLACK_BOT_TOKEN` | Yes | Slack bot token (blank = connect in Culpeo later) | A Slack bot token the worker imports once at startup into the Slack connection, set together with SLACK_SIGNING_SECRET or not at all; usually left unset and Slack is connected on the Channels page, and a later change made there is not undone by a restart. | [api.slack.com](https://api.slack.com/apps). Blank: Connect Slack later in Culpeo, on its Channels page. |
| `SLACK_SIGNING_SECRET` | Yes | Slack signing secret (required with a bot token) | The signing secret of your Slack app, the other half of SLACK_BOT_TOKEN, without which nothing can come back from Slack; imported once at startup, like the token. | [api.slack.com](https://api.slack.com/apps). Blank: Needed only with a bot token. |
| `SLACK_APP_TOKEN` | Yes | Slack app-level token (Socket Mode only; blank unless Slack can't reach this box) | A Slack app-level token, needed only for Socket Mode on a server Slack cannot reach; it is stored with the other Slack credentials at startup, and Socket Mode is still chosen on the Channels page. | [api.slack.com](https://api.slack.com/apps). Blank: Not needed when Slack can reach the server. |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `APP_SECRET` | Yes | The root secret every encryption and signing key in the product is derived from; at least 32 characters, and back it up with the database. |
| `POSTGRES_PASSWORD` | Yes | The password of the database owner in the product's own Postgres container, used by migrations and backups; hex only, since it is placed in a connection URL. |
| `COMMUNICATIONS_DB_APP_PASSWORD` | Yes | The password of `communications_app`, the database login the app and the worker run as (it owns nothing); the `migrate` service creates the login with it, and Compose will not start without it. |
| `UPDATER_SECRET` | Yes | The secret that signs requests to the box updater, which installs updates and restarts the product; `foxden init` generates it. |
| `COMMUNICATIONS_SETUP_TOKEN` | Yes | A setup code that opens the first-account page, as `/setup?token=<code>`, on an install running without Admin; unset in production, nobody can create the first account that way, and once a manager exists it opens nothing (`foxden init` generates it). |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `BASE_URL` |  | The public address of this Culpeo, such as `https://support.example.com`; links in emails and sign-in redirects are built from it, a staff request from any other origin is refused, and its host is the default Turnstile hostname. |
| `SEED_OWNER_EMAIL` |  | The email address that becomes the first manager of Culpeo when it first signs in with Codefox while nobody can manage it, as long as STAFF_MANAGED_BY is `culpeo`; once a manager exists it is an ordinary address (`foxden init` seeds the installer's email). |

## Optional

The app works without these. A new install starts each one as it is in the example file, which the **Default** column gives: a value, or the default the app uses while the setting is blank. The installer sets some of them for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `TAG` |  | The image tag every service of this product runs, a commit SHA or `latest`; `foxden update` moves it and `foxden config set TAG` pins it. | `latest` |
| `COMPOSE_FILE` |  | The Compose files this install runs, separated by `:`, written by `foxden init` so the scripts and a plain `docker compose` run the same stack. | `docker-compose.deploy.yml` |
| `BOX_POSTGRES` |  | The box's one Postgres server the product's database lives on (foxden-postgres); blank means the product's own db service. | Unset |
| `UPDATER_MIN_FREE_GB` |  | The free disk space, in GB, the updater requires before it applies an update. | `4` |
| `UPDATER_SNAPSHOT_KEEP` |  | How many database snapshots, taken before each update, the updater keeps. | `2` |
| `UPDATER_AUTO_UPDATE` |  | Set to `1` to have the updater install each new release on its own (it checks hourly), or `0` to leave updates to you; `foxden init` writes `1` on a new install. | `0` |
| `UPDATER_CHECK` |  | Whether the updater asks the image registry for a newer build when Settings, Updates is opened: `1` asks, `0` never asks unprompted and keeps automatic updates off, so the registry is reached only when someone runs `foxden update`. | `1` |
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
| `WORKER_IN_APP` |  | Whether the AI assistance, Slack and email sweeps run inside the app container (`1`, the default) or in the separate worker service (`0`). | `1` |
| `CODEFOX_AUTH_ORIGIN` |  | The address of your Foxden Admin, which this product reads its access feed and workspace profile from; filled from CODEFOX_APEX when unset. | Unset |
| `CODEFOX_AUTH_FEED_SECRET` | Yes | The shared secret for reading Admin's access feed and workspace profile; the same value as the matching FEED_SECRET_* key in Admin, at least 32 characters. | Unset |
| `CODEFOX_AUTH_ISSUER` |  | The address of your Foxden Admin as the sign-in issuer, which draws the Sign in with Codefox button; unset, staff sign in with their Culpeo password only, which also keeps working while it is set. | Unset |
| `ACCESS_ENFORCEMENT` |  | What the product does with Admin's access feed: `off` ignores it, `shadow` only logs who would be turned away, and `enforce` turns them away. | `shadow` |
| `STAFF_MANAGED_BY` |  | Who sets staff roles: `culpeo` keeps them in Settings, Staff, and `admin` takes each person's role from Admin at sign-in (and every five minutes with the access feed paired) and adds people only through Admin; `admin` needs CODEFOX_AUTH_ISSUER. | `culpeo` |
| `COMMUNICATIONS_CONNECTORS` |  | The connectors people who manage Culpeo may set up here, comma separated from `slack` and `whatsapp`, or `none` for no connectors; unknown names are ignored, and each connector still needs its own credentials in Settings. | `slack` |
| `COMMUNICATIONS_KNOWLEDGE_LANGUAGE` |  | The language your knowledge sources are written in, as a language tag such as `en`, `es` or `pt-BR`; a visitor question in another language is translated into it before the knowledge is searched, and the reply still answers in the visitor's language. | `en` |
| `CODEFOX_SUITE` |  | The products installed on this server, comma separated, as `foxden init` writes it; the app switcher and the links between products read it. | Unset |
| `RECALL_ORIGIN` |  | The address of Arctic, the meetings app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `FENNEC_ORIGIN` |  | The address of Fennec, the CRM, for the app switcher, links to it and the visitor lookup that CULPEO_FENNEC_SECRET turns on; filled from CODEFOX_APEX when unset. | Unset |
| `CORSAC_ORIGIN` |  | The address of Corsac, the signatures app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `PAMPAS_ORIGIN` |  | The address of Pampas, the forms app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `CAPE_ORIGIN` |  | The address of Cape, the calls app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `LIBRARY_ORIGIN` |  | The address of Vulpes, the documents and files app, for the app switcher, links to it and keeping files there with LIBRARY_FILES_SECRET; filled from CODEFOX_APEX when unset. | Unset |
| `GROWTH_ORIGIN` |  | The address of Swift, the marketing app (campaigns, sign-up forms and their audience), for the app switcher; CODEFOX_APEX never fills it. | Unset |
| `SECHURA_ORIGIN` |  | The work management app address for the app switcher. Leave blank to hide its tile. | Unset |
| `LIBRARY_FILES_SECRET` | Yes | The secret that lets this product keep its files in Vulpes, the same value as Vulpes' FILES_SECRET_ key for it; unset, files stay on this server unless the suite links the two. | Unset |
| `CULPEO_FENNEC_SECRET` | Yes | The shared secret that links Culpeo and Fennec, so Culpeo can look up a visitor and add them as a lead; the same value on both, off while unset. | Unset |
| `CULPEO_SECHURA_SECRET` | Yes | The shared secret that links Culpeo and Sechura, so a conversation can become work on a board and Culpeo hears when it is finished; the same value on both, off while unset. | Unset |
| `GROWTH_CULPEO_SECRET` | Yes | The shared secret that links Swift's outreach and Culpeo, so a sequence's WhatsApp templates go from Culpeo's number; the same value on both, off while unset. | Unset |
| `COMMUNICATIONS_RESEND_API_KEY` | Yes | A Resend API key for reply emails; with COMMUNICATIONS_EMAIL_FROM set too, a visitor who leaves an address is emailed when a reply goes unseen for a minute, and the chat offers email updates only while both are set. | Unset |
| `COMMUNICATIONS_EMAIL_FROM` |  | The sender of reply emails, a bare address such as `support@example.com` (shown with the chat's title as its name) or `Name <address>`, on a domain verified in Resend; reply emails are off unless COMMUNICATIONS_RESEND_API_KEY is set too. | Unset |
| `COMMUNICATIONS_INBOUND_EMAIL_DOMAIN` |  | The domain that receives your customers' email, such as `in.example.com`, with its MX records pointing at Mailgun; each channel then has the address `<its address>@<this domain>`. Off unless COMMUNICATIONS_MAILGUN_SIGNING_KEY is set too. | Unset |
| `COMMUNICATIONS_MAILGUN_SIGNING_KEY` | Yes | Mailgun's HTTP webhook signing key, which proves that a received email came from Mailgun; the other half of COMMUNICATIONS_INBOUND_EMAIL_DOMAIN. | Unset |
| `BACKUP_RCLONE_REMOTE` | Yes | The rclone remote, as `name:path`, that each nightly backup is copied to off the server; unset, backups stay on the server only. | Unset |
| `BACKUP_PASSPHRASE_FILE` |  | The file holding the passphrase nightly backups are encrypted with; without one, the backup refuses to run. | `/etc/foxden/communications-backup.pass` when that file exists |
| `COMMUNICATIONS_AI_EFFORT` |  | The thinking depth sent with AI visitor replies through Admin's gateway: `low`, `medium` or `high`; unset sends none and the model decides, which is slower. | Unset |
| `COMMUNICATIONS_AI_EVALUATION_WINDOW_DAYS` |  | How many days old, at most, a passing live evaluation of the AI may be for auto mode to stay on, from 1 to 365. | `30` |
| `COMMUNICATIONS_AI_OPERATOR_REQUESTS_PER_MINUTE` |  | How many new AI assistance requests one staff member may make per minute, from 1 to 600. | `5` |
| `COMMUNICATIONS_EMBED_ORIGINS_MAX` |  | How many website origins one inbox may list for its chat widget, from 1 to 100. | `20` |
| `COMMUNICATIONS_VISITOR_SESSIONS_PER_5_MINUTES` |  | How many new visitor sessions the whole server accepts per five minutes, across the hosted chat and every widget, from 1 to 100000. | `100` |
| `COMMUNICATIONS_EMBED_POLICY_TTL_SECONDS` |  | How many seconds the app caches an inbox's list of widget origins for the frame-ancestors header, from 0 to 3600; saving the inbox's settings clears it. | `60` |
| `COMMUNICATIONS_TURNSTILE_SITE_KEY` | Yes | The site key of a Cloudflare Turnstile widget for this server's hostname; with COMMUNICATIONS_TURNSTILE_SECRET_KEY it puts a Turnstile check on the visitor intro form, and a new visitor session is refused when the check fails or Cloudflare cannot be reached. | Unset |
| `COMMUNICATIONS_TURNSTILE_SECRET_KEY` | Yes | The secret key of the same Cloudflare Turnstile widget, the other half of COMMUNICATIONS_TURNSTILE_SITE_KEY; the check is off unless both are set. | Unset |
| `COMMUNICATIONS_TURNSTILE_HOSTNAMES` |  | The hostnames a Turnstile token may come from, comma separated. | the host of BASE_URL |
