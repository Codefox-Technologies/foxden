---
title: Corsac settings
type: reference
generated: tools/foxden/manifests/corsac.yaml
order: 10
---

# Corsac settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Corsac's `.env` file on your server: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks | What it is for | Where to get it |
| --- | --- | --- | --- | --- |
| `ORG_NAME` |  | Organisation name (shown in the app and on outbound email) | Your organisation's name, shown in the product, as the sender name on email and in the seal certificate; while Admin is connected, the product shows the workspace name from Admin instead. | The company's name. With Admin in the install it is worked out from the Owner's email domain (from the apps' own domain when that address is a personal one), and renamed later on Admin's Company page.. Blank: With Admin: the company's domain until it is renamed in Admin. Alone: refused. |
| `UPDATER_REGISTRY_USERNAME` |  | Registry username, only for private images (blank = public) | The username for pulling the product's images from a private registry; blank pulls public images without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in, which is all public images need. |
| `UPDATER_REGISTRY_TOKEN` | Yes | Registry pull token, only for private images (blank = public) | The token for pulling the product's images from a private registry, with UPDATER_REGISTRY_USERNAME; blank pulls without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in. |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | Yes | The password of the database owner in the product's own Postgres container, used by migrations and backups; hex only, since it is placed in a connection URL. |
| `APP_SECRET` | Yes | The root secret every encryption and signing key in the product is derived from; at least 32 characters, and back it up with the database. |
| `CORSAC_DB_APP_PASSWORD` | Yes | The password of `corsac_app`, the database login the app and worker connect as, which owns nothing and is made by the migration step; hex only, since it is placed in a connection URL. |
| `CORSAC_SETUP_TOKEN` | Yes | A setup code of at least 16 characters that opens the first-account page, as `/setup?token=<code>`, on an install with no sign-in provider; unset in production, nobody can create the first account that way, and once an account exists it opens nothing (`foxden init` generates it). |
| `UPDATER_SECRET` | Yes | The secret that signs requests to the box updater, which installs updates and restarts the product; `foxden init` generates it. |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `BASE_URL` |  | This server's public address, such as `https://sign.example.com`; every emailed link and the Google and Microsoft sign-in return addresses are built from it, so it must match what you registered with them. |
| `EMAIL_FROM` |  | The From address on email the product sends; unset, the product builds one from its own address. |
| `ALLOWED_EMAIL_DOMAINS` |  | Email domains, comma separated, whose verified Google or Microsoft accounts may sign in and join; free-mail domains such as gmail.com are refused. |
| `SEED_OWNER_EMAIL` |  | The email address that becomes the first Owner (the person who manages Corsac) when it first signs in on a fresh install; ignored once the install is set up. |

## Optional

The app works without these. A new install starts each one as it is in the example file, which the **Default** column gives: a value, or the default the app uses while the setting is blank. The installer sets some of them for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `EMAIL_BACKEND` |  | How the product sends email: `resend`, `smtp`, or `none` to send nothing. | `none` |
| `HOSTING_PROVIDER` |  | The company hosting this server, listed as a subprocessor on the public `/trust` page; unset, no hosting row is shown, which suits your own hardware. | Unset |
| `TAG` |  | The image tag every service of this product runs, a commit SHA or `latest`; `foxden update` moves it and `foxden config set TAG` pins it. | `latest` |
| `UPDATER_MIN_FREE_GB` |  | The free disk space, in GB, the updater requires before it applies an update. | `4` |
| `UPDATER_SNAPSHOT_KEEP` |  | How many database snapshots, taken before each update, the updater keeps. | `2` |
| `UPDATER_AUTO_UPDATE` |  | Set to `1` to have the updater install each new release on its own (it checks hourly), or `0` to leave updates to you; `foxden init` writes `1` on a new install. | `0` |
| `UPDATER_CHECK` |  | Whether the updater asks the image registry for a newer build when Settings, Updates is opened: `1` asks, `0` never asks unprompted and keeps automatic updates off, so the registry is reached only when someone runs `foxden update`. | `1` |
| `COMPOSE_FILE` |  | The Compose files this install runs, separated by `:`, written by `foxden init` so the scripts and a plain `docker compose` run the same stack. | `compose.prod.yaml` |
| `BOX_POSTGRES` |  | The box's one Postgres server the product's database lives on (foxden-postgres); blank means the product's own db service. | Unset |
| `CODEFOX_APEX` |  | The domain every suite product's address is built from, such as `example.com` for `crm.example.com`; a bare domain with no scheme, and it never turns a feature on by itself. | Unset |
| `ACCESS_ENFORCEMENT` |  | What the product does with Admin's access feed: `off` ignores it, `shadow` only logs who would be turned away, and `enforce` turns them away. | `shadow` |
| `PEOPLE_MANAGED_BY` |  | Who manages this product's people and roles: `admin` hands it to Foxden Admin, and the product's own name keeps its own People page in charge. | the product's own name |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `COMPOSE_PROFILES` |  | The Compose profiles this install runs, comma separated; none are needed for updates, which the box updater does. | Unset |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. The **Default** column gives what a new install starts with: a value, or the default the app uses while the setting is blank.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `WORKER_IN_APP` |  | Whether this product's background jobs (sealing, emails, reminders) run inside the app container (`1`, the default, one container less) or in a separate worker (`0`, which also needs `worker` added to COMPOSE_PROFILES). | `1` |
| `RESEND_API_KEY` | Yes | The Resend API key used to send email when EMAIL_BACKEND is `resend`. | Unset |
| `SMTP_URL` | Yes | The SMTP server to send email through when EMAIL_BACKEND is `smtp`, as smtp://user:password@host:port. | Unset |
| `RESEND_WEBHOOK_SECRET` | Yes | The signing secret of the Resend delivery webhook, so the product can record deliveries and bounces; unset, those events are not received. | Unset |
| `OPS_EMAIL` |  | An email address for server-wide alerts that belong to no document, such as a background job that failed with nobody told; unset, those alerts are only logged. | Unset |
| `BACKUP_PASSPHRASE_FILE` |  | The file holding the passphrase nightly backups are encrypted with; without one, the backup refuses to run. | `/opt/corsac/secrets/backup.pass` |
| `BACKUP_RCLONE_REMOTE` | Yes | The rclone remote, as `name:path`, that each nightly backup is copied to off the server; unset, backups stay on the server only. | Unset |
| `GOOGLE_CLIENT_ID` |  | The client ID of your own Google OAuth app, for signing in with Google and, in a product that connects Google accounts, for that connection; set it with GOOGLE_CLIENT_SECRET. | Unset |
| `GOOGLE_CLIENT_SECRET` | Yes | The client secret of your own Google OAuth app, the other half of GOOGLE_CLIENT_ID. | Unset |
| `ENTRA_CLIENT_ID` |  | The application (client) ID of your own Microsoft Entra app registration, for signing in with Microsoft; set it with ENTRA_CLIENT_SECRET. | Unset |
| `ENTRA_CLIENT_SECRET` | Yes | The client secret of your own Microsoft Entra app registration, the other half of ENTRA_CLIENT_ID. | Unset |
| `ENTRA_ALLOWED_TENANTS` |  | Microsoft Entra tenant IDs, comma or space separated, whose members may sign in without a matching email domain or an invitation. | Unset |
| `CODEFOX_AUTH_FEED_SECRET` | Yes | The shared secret for reading Admin's access feed and workspace profile; the same value as the matching FEED_SECRET_* key in Admin, at least 32 characters. | Unset |
| `CODEFOX_AUTH_ORIGIN` |  | The address of your Foxden Admin, which this product reads its access feed and workspace profile from; filled from CODEFOX_APEX when unset. | Unset |
| `CODEFOX_AUTH_ISSUER` |  | The address of your Foxden Admin as the sign-in provider, such as `https://admin.example.com`; set, people sign in through Admin and must be given access to Corsac there first, and unset, Corsac's own Google, Microsoft or password sign-in is used. | Unset |
| `CODEFOX_EVENT_URL` |  | The address Corsac posts suite events to, such as a completed document, normally Fennec's `/api/webhooks/corsac` (`https://crm.example.com/api/webhooks/corsac`); set it with CODEFOX_EVENT_SECRET, and unset, no events are sent. | Unset |
| `CODEFOX_EVENT_SECRET` | Yes | The secret, at least 32 characters, that signs the suite events posted to CODEFOX_EVENT_URL; the same value as Fennec's CORSAC_WEBHOOK_SECRET (`foxden link set` writes both). | Unset |
| `FENNEC_SERVICE_KEY` | Yes | The `csk_` API key Fennec holds as CORSAC_API_KEY; set, the worker keeps it live for a service agent so Fennec can read the templates shared with your organisation, and revokes it when the value changes or is removed. | Unset |
| `FENNEC_ACTIVITY_WEBHOOK_URL` |  | Fennec's document-activity address (`/api/webhooks/corsac/activity` on Fennec); with FENNEC_ACTIVITY_WEBHOOK_SECRET the worker keeps one webhook that sends document activity there, both or neither. | Unset |
| `FENNEC_ACTIVITY_WEBHOOK_SECRET` | Yes | The signing secret, at least 32 characters, of the webhook to FENNEC_ACTIVITY_WEBHOOK_URL; the same value as Fennec's CORSAC_ACTIVITY_WEBHOOK_SECRET. | Unset |
| `LIBRARY_SERVICE_KEY` | Yes | The `csk_` API key Vulpes holds as CORSAC_API_KEY; set, the worker keeps it live for a Vulpes agent so a room's document is filed in Vulpes, and unset, no such agent is made. | Unset |
| `LIBRARY_WEBHOOK_SECRET` | Yes | The signing secret, at least 32 characters, of the webhook the worker keeps to Vulpes' `/api/webhooks/corsac` (found by LIBRARY_ORIGIN); the same value as Vulpes' CORSAC_WEBHOOK_SECRET. | Unset |
| `GROWTH_SERVICE_KEY` | Yes | The `csk_` API key Swift holds as CORSAC_API_KEY; set, the worker keeps it live for a Swift Growth agent so Swift can send a customer a release to sign from a template shared with your organisation, and unset, no such agent is made. | Unset |
| `SECHURA_SERVICE_KEY` | Yes | The `csk_` API key Sechura holds as CORSAC_API_KEY; set, the worker keeps it live for a Sechura agent so a person can send a document for signature from a Sechura record, and unset, no such agent is made. | Unset |
| `SUITE_FILE_READERS` |  | The suite products allowed to fetch this server's document files, as comma-separated app ids such as `fennec`, each signing with its secret in SUITE_FILE_SECRETS; empty, the file endpoint serves no other product. | Unset |
| `SUITE_FILE_SECRETS` | Yes | The secret each product in SUITE_FILE_READERS signs its file requests with, as comma-separated `app=secret` pairs such as `fennec=<secret>`; the same secret that pair uses for suite events. | Unset |
| `LIBRARY_CORSAC_SECRET` | Yes | The shared secret that lets Vulpes show and file Corsac's signed documents; the same value on both, and the link is off while unset. | Unset |
| `LIBRARY_ORIGIN` |  | The address of Vulpes, such as `https://library.example.com`; with LIBRARY_CORSAC_SECRET it lets Corsac file signed documents there once that is turned on in Corsac's settings, and with LIBRARY_FILES_SECRET it keeps Corsac's files there; filled from CODEFOX_APEX when unset. | Unset |
| `LIBRARY_FILES_SECRET` | Yes | The secret that lets this product keep its files in Vulpes, the same value as Vulpes' FILES_SECRET_ key for it; unset, files stay on this server unless the suite links the two. | Unset |
| `CODEFOX_SUITE` |  | The products installed on this server, comma separated, as `foxden init` writes it; the app switcher and the links between products read it. | Unset |
| `RECALL_ORIGIN` |  | The address of Arctic, the meetings app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `FENNEC_ORIGIN` |  | The address of Fennec, the relationships app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `PAMPAS_ORIGIN` |  | The address of Pampas, the forms app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `COMMUNICATIONS_ORIGIN` |  | The address of Culpeo, the support inbox, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `CAPE_ORIGIN` |  | The address of Cape, the calls app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `GROWTH_ORIGIN` |  | The address of Swift, the marketing app (campaigns, sign-up forms and their audience), for the app switcher; CODEFOX_APEX never fills it. | Unset |
| `SECHURA_ORIGIN` |  | The work management app address for the app switcher. Leave blank to hide its tile. | Unset |
| `CODEFOX_OAUTH_RELAY` |  | Optional HTTPS origin of the Foxden portal that relays provider sign-in callbacks. | Unset |
| `EMBED_ALLOWED_ORIGINS` |  | Origins allowed to show the signing page inside a frame (embedded signing), comma or space separated, exact origins such as `https://app.example.com` and never a wildcard; set, it replaces the choice in Corsac's settings, and empty leaves it to that setting, which allows no one. | Unset |
| `SUITE_EVENTS_PRIVATE_TARGETS` |  | Private hosts a webhook may reach, such as Vulpes on your office network, as IPs, CIDRs or host names separated by commas or spaces; unset, webhooks go only to public addresses, and link-local and cloud metadata addresses are always refused. | Unset |
| `TSA_ENABLED` |  | Whether sealed documents get an RFC 3161 timestamp from the timestamp authorities in Corsac's settings, `true` or `false`; `false` turns timestamping off (for example while an authority is down) and documents are still sealed without one. | `true` |
| `TSA_SPKI_PINS` |  | Base64 SHA-256 public-key (SPKI) pins for the timestamp authorities, comma separated; an authority whose key matches no pin is skipped for the next one, and unset (the shipped state) nothing is pinned. | Unset |
