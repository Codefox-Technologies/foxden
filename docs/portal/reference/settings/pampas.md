---
title: Pampas settings
type: reference
generated: tools/foxden/manifests/pampas.yaml
order: 10
---

# Pampas settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Pampas's `.env` file on your server: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks | What it is for | Where to get it |
| --- | --- | --- | --- | --- |
| `ORG_NAME` |  | Organisation name (shown in the app and on outbound email) | Your organisation's name, shown in the product and as the sender name on email; while Admin is connected, the product shows the workspace name from Admin instead. | The company's name. With Admin in the install it is worked out from the Owner's email domain (from the apps' own domain when that address is a personal one), and renamed later on Admin's Company page.. Blank: With Admin: the company's domain until it is renamed in Admin. Alone: refused. |
| `UPDATER_REGISTRY_USERNAME` |  | Registry username, only for private images (blank = public) | The username for pulling the product's images from a private registry; blank pulls public images without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in, which is all public images need. |
| `UPDATER_REGISTRY_TOKEN` | Yes | Registry pull token, only for private images (blank = public) | The token for pulling the product's images from a private registry, with UPDATER_REGISTRY_USERNAME; blank pulls without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in. |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `APP_SECRET` | Yes | The root secret every encryption and signing key in the product is derived from; at least 32 characters, and back it up with the database. |
| `POSTGRES_PASSWORD` | Yes | The password of the database owner in the product's own Postgres container, used by migrations and backups; hex only, since it is placed in a connection URL. |
| `PAMPAS_DB_APP_PASSWORD` | Yes | The password of `pampas_app`, the database login the app and worker connect as, which owns nothing and is made by the migration step; hex only, since it is placed in a connection URL. |
| `UPDATER_SECRET` | Yes | The secret that signs requests to the box updater, which installs updates and restarts the product; `foxden init` generates it. |
| `PAMPAS_SETUP_TOKEN` | Yes | A setup code of at least 16 characters that opens the first-account page, as `/setup?token=<code>`, on an install with no sign-in provider; unset in production, nobody can create the first account that way, and once an account exists it opens nothing (`foxden init` generates it). |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `DATABASE_URL` | Yes | The Postgres connection URL the app and worker use; the production Compose file builds it from PAMPAS_DB_APP_PASSWORD for its own database, so set it only when running Pampas outside that file. |
| `BASE_URL` |  | This server's public address, such as `https://forms.example.com`; every emailed link and the Google and Microsoft sign-in return addresses are built from it, so it must match what you registered with them. |
| `ALLOWED_EMAIL_DOMAINS` |  | Email domains, comma separated, whose verified Google or Microsoft accounts may sign in and join; free-mail domains such as gmail.com are refused, and the server will not start while it is blank. |
| `SEED_OWNER_EMAIL` |  | The email address that becomes the first Owner when it first signs in on a fresh install; ignored once the install is set up. |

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
| `UPDATER_CHECK` |  | Set to `0` to stop the updater asking the image registry for a newer build when Settings > Updates is opened; it then also keeps automatic updates off, and the registry is reached only when someone runs `foxden update`. | `1` |
| `CODEFOX_APEX` |  | The domain every suite product's address is built from, such as `example.com` for `crm.example.com`; a bare domain with no scheme, and it never turns a feature on by itself. | Unset |
| `ACCESS_ENFORCEMENT` |  | What the product does with Admin's access feed: `off` ignores it, `shadow` only logs who would be turned away, and `enforce` turns them away. | `shadow` |
| `PEOPLE_MANAGED_BY` |  | Who manages this product's people and roles: `admin` hands it to Foxden Admin, and the product's own name keeps its own People page in charge. | the product's own name |
| `CAPTCHA_PROVIDER` |  | The captcha service a form's spam protection can use, `turnstile` (Cloudflare Turnstile) or `hcaptcha`; set it with CAPTCHA_SITE_KEY and CAPTCHA_SECRET, all three or none, and unset, no form can ask for a captcha. | Unset |
| `CAPTCHA_SITE_KEY` | Yes | The public site key from your captcha provider, given to respondents' browsers to show the captcha; set it with CAPTCHA_PROVIDER and CAPTCHA_SECRET. | Unset |
| `CAPTCHA_SECRET` | Yes | The secret key from your captcha provider, which the server checks each submitted captcha answer with; set it with CAPTCHA_PROVIDER and CAPTCHA_SITE_KEY. | Unset |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `COMPOSE_PROFILES` |  | The Compose profiles this install runs, comma separated; none are needed for updates, which the box updater does. | Unset |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. The **Default** column gives what a new install starts with: a value, or the default the app uses while the setting is blank.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `WORKER_IN_APP` |  | Whether this product's background jobs (emails, exports, image processing, reminders) run inside the app container (`1`, the default) or in the separate worker service (`0`, with `worker` in COMPOSE_PROFILES). | `1` |
| `PAMPAS_PUBLIC_FORMS` |  | Set to `off` to stop anyone publishing or reopening a form, for a public demo that must not gain new anonymous pages; forms already published keep serving. Unset, publishing is allowed; only the public demo suite's own Compose sets it, and this directory's production Compose file does not pass it to the app. | Unset |
| `CODEFOX_AUTH_ISSUER` |  | The address of your Foxden Admin as the sign-in provider, such as `https://admin.example.com`; set, people sign in through Admin and must be given access to Pampas there first, and unset, Pampas's own Google, Microsoft or password sign-in is used. | Unset |
| `CODEFOX_AUTH_FEED_SECRET` | Yes | The shared secret for reading Admin's access feed and workspace profile; the same value as the matching FEED_SECRET_* key in Admin, at least 32 characters. | Unset |
| `CODEFOX_AUTH_ORIGIN` |  | The address of your Foxden Admin, which this product reads its access feed and workspace profile from; filled from CODEFOX_APEX when unset. | Unset |
| `CODEFOX_SUITE` |  | The products installed on this server, comma separated, as `foxden init` writes it; the app switcher and the links between products read it. | Unset |
| `RECALL_ORIGIN` |  | The address of Arctic, the meetings app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `FENNEC_ORIGIN` |  | The address of Fennec, the relationships app, for the app switcher and links to it and, with FENNEC_WEBSITE_SECRET, for sending form responses to Fennec as website leads; filled from CODEFOX_APEX when unset. | Unset |
| `CORSAC_ORIGIN` |  | The address of Corsac, the signatures app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `COMMUNICATIONS_ORIGIN` |  | The address of Culpeo, the support inbox, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `CAPE_ORIGIN` |  | The address of Cape, the calls app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `LIBRARY_ORIGIN` |  | The address of Vulpes, the documents and files app, for the app switcher and links to it and, with LIBRARY_FILES_SECRET, for keeping this product's files there; filled from CODEFOX_APEX when unset. | Unset |
| `GROWTH_ORIGIN` |  | The address of Swift, the marketing app (campaigns, sign-up forms and their audience), for the app switcher; CODEFOX_APEX never fills it. | Unset |
| `SECHURA_ORIGIN` |  | The work management app address for the app switcher and, with PAMPAS_SECHURA_SECRET, for a form's Sechura destination. Leave blank to hide its tile. | Unset |
| `LIBRARY_FILES_SECRET` | Yes | The secret that lets this product keep its files in Vulpes, the same value as Vulpes' FILES_SECRET_ key for it; unset, files stay on this server unless the suite links the two. | Unset |
| `SUITE_EVENTS_PRIVATE_TARGETS` |  | Private hosts and ranges (IPs, CIDRs and host names, comma or space separated) that a delivery may reach, for a destination on your own network; Fennec's host is always allowed. Unset, deliveries go only to public addresses, and link-local and cloud metadata addresses are refused whatever it says. | Unset |
| `FENNEC_WEBSITE_SECRET` | Yes | The secret Fennec's website webhook checks (Fennec's WEBSITE_WEBHOOK_SECRET), at least 16 characters; with FENNEC_ORIGIN it pairs Pampas with Fennec for website leads with no step in Settings and takes the place of a pairing made there (`foxden link set` writes both ends). | Unset |
| `GROWTH_PAMPAS_SECRET` | Yes | The secret Pampas signs each response it sends to Swift with, the same value as Swift's GROWTH_PAMPAS_SECRET, at least 32 characters; with GROWTH_ORIGIN, a form can send its responses to Swift as sign-ups. Unset, the Swift destination is not offered. | Unset |
| `PAMPAS_SECHURA_SECRET` | Yes | The secret Pampas and Sechura share, the same value on both, at least 32 characters; with SECHURA_ORIGIN, a form can make a record on a Sechura board from each response. Unset, the Sechura destination is not offered. | Unset |
| `EMAIL_BACKEND` |  | How the product sends email: `resend`, `smtp`, or `none` to send nothing. | `none` |
| `RESEND_API_KEY` | Yes | The Resend API key used to send email when EMAIL_BACKEND is `resend`. | Unset |
| `EMAIL_FROM` |  | The From address on email the product sends; unset, the product builds one from its own address. | Unset |
| `SMTP_URL` | Yes | The SMTP server to send email through when EMAIL_BACKEND is `smtp`, as smtp://user:password@host:port. | Unset |
| `GOOGLE_CLIENT_ID` |  | The client ID of your own Google OAuth app, for signing in with Google directly, the older way in (with CODEFOX_AUTH_ISSUER set, people sign in through Admin and need no Google client); set it with GOOGLE_CLIENT_SECRET. | Unset |
| `GOOGLE_CLIENT_SECRET` | Yes | The client secret of your own Google OAuth app, the other half of GOOGLE_CLIENT_ID. | Unset |
| `ENTRA_CLIENT_ID` |  | The application (client) ID of your own Microsoft Entra app registration, for signing in with Microsoft; set it with ENTRA_CLIENT_SECRET. | Unset |
| `ENTRA_CLIENT_SECRET` | Yes | The client secret of your own Microsoft Entra app registration, the other half of ENTRA_CLIENT_ID. | Unset |
| `ENTRA_ALLOWED_TENANTS` |  | Microsoft Entra tenant IDs, comma or space separated, whose members may sign in without a matching email domain or an invitation. | Unset |
| `BACKUP_PASSPHRASE_FILE` |  | The file holding the passphrase nightly backups are encrypted with; without one, the backup refuses to run. | `/etc/foxden/pampas-backup.pass` when that file exists |
| `BACKUP_RCLONE_REMOTE` | Yes | The rclone remote, as `name:path`, that each nightly backup is copied to off the server; unset, backups stay on the server only, and the health check reports that. | Unset |
| `RESPONDENT_SESSION_TTL_MS` |  | How long a respondent stays verified after confirming their email address with a one-time code, in milliseconds, extended while they keep using the form. | `86400000` (24 hours) |
