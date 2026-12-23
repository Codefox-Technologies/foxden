---
title: Cape settings
type: reference
generated: tools/foxden/manifests/cape.yaml
order: 10
---

# Cape settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Cape's `.env` file on your server: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks | What it is for | Where to get it |
| --- | --- | --- | --- | --- |
| `ORG_NAME` |  | Organisation name (shown in the app) | Your organisation's name, shown in the app and given to the first tenant and client on first boot; while connected to Admin, the company name set there is shown instead. | The company's name. With Admin in the install it is worked out from the Owner's email domain (from the apps' own domain when that address is a personal one), and renamed later on Admin's Company page.. Blank: With Admin: the company's domain until it is renamed in Admin. Alone: refused. |
| `UPDATER_REGISTRY_USERNAME` |  | Registry username, only for private images (blank = public) | The username for pulling the product's images from a private registry; blank pulls public images without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in, which is all public images need. |
| `UPDATER_REGISTRY_TOKEN` | Yes | Registry pull token, only for private images (blank = public) | The token for pulling the product's images from a private registry, with UPDATER_REGISTRY_USERNAME; blank pulls without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in. |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `APP_SECRET` | Yes | The root secret every encryption and signing key in the product is derived from; at least 32 characters, and back it up with the database. |
| `POSTGRES_PASSWORD` | Yes | The password of the database owner in the product's own Postgres container, used by migrations and backups; hex only, since it is placed in a connection URL. |
| `CAPE_DB_APP_PASSWORD` | Yes | The password of `cape_app`, the database login the app and engine run as, which owns nothing; the migrate step creates it with this password (`openssl rand -hex 32`). |
| `CAPE_ENGINE_SECRET` | Yes | The secret the app sends with every call to the engine, at least 32 characters (`openssl rand -hex 32`); without it the engine refuses to start and no call is handled. |
| `UPDATER_SECRET` | Yes | The secret that signs requests to the box updater, which installs updates and restarts the product; `foxden init` generates it. |
| `CAPE_SETUP_TOKEN` | Yes | A token of at least 16 characters (`openssl rand -hex 16`) that opens the password first boot at `/setup?token=<value>`; unset in production, nobody can create the first account by password, and with Codefox sign-in (CODEFOX_AUTH_ISSUER) it opens nothing. |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `BASE_URL` |  | Cape's public https address, such as `https://calls.example.com`: it serves the agent console and invite links, and your phone carrier signs its webhooks against this exact address. |
| `SEED_OWNER_EMAIL` |  | The email address that becomes the first Owner when it first signs in on a fresh install; ignored once the install is set up. |
| `ALLOWED_EMAIL_DOMAINS` |  | Your organisation's email domains, comma separated, which name this organisation to Fennec when the two are linked; Cape has no Google or Microsoft sign-in of its own, so it admits nobody by domain. |

## Optional

The app works without these. A new install starts each one as it is in the example file, which the **Default** column gives: a value, or the default the app uses while the setting is blank. The installer sets some of them for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `TAG` |  | The image tag every service of this product runs, a commit SHA or `latest`; `foxden update` moves it and `foxden config set TAG` pins it. | `latest` |
| `COMPOSE_FILE` |  | The Compose files this install runs, separated by `:`, written by `foxden init` so the scripts and a plain `docker compose` run the same stack. | `docker-compose.deploy.yml` |
| `BOX_POSTGRES` |  | The box's one Postgres server the product's database lives on (foxden-postgres); blank means the product's own db service. | Unset |
| `CAPE_REGISTRY` |  | The registry Cape's images are pulled from, as `<CAPE_REGISTRY>/codefox-cape:<TAG>`; set it to your own registry when you build the image yourself (scripts/build-image.sh). | `ghcr.io/codefox-technologies/foxden-suite` |
| `CAPE_PORT` |  | The port on 127.0.0.1 the app listens on for your reverse proxy. | `3430` |
| `UPDATER_MIN_FREE_GB` |  | The free disk space, in GB, the updater requires before it applies an update. | `4` |
| `CODEFOX_APEX` |  | The domain every suite product's address is built from, such as `example.com` for `crm.example.com`; a bare domain with no scheme, and it never turns a feature on by itself. | Unset |
| `CAPE_DATA_DIR` |  | Where recordings and uploaded call lists are kept: blank is the `cape-data` Docker volume, or a host path owned by uid 10420 holding a file named `.cape-volume` (without it the engine refuses to start); the recordings backup needs a host path here. | `cape-data` |
| `CAPE_RECORDINGS_REMOTE` |  | An rclone crypt remote that new recordings are copied to every 15 minutes and checked against nightly; blank, recordings are not copied off this server (a warning, nothing fails). | Unset |
| `CAPE_VOICE_DRIVER` |  | Leave blank to choose in Cape under Settings › Phone provider. Cape starts on Twilio until you choose. Set `twilio` or `telnyx` to lock the choice on the server. | Unset |
| `CAPE_WEBHOOK_POOL` |  | Which carrier webhooks this app process accepts: `instructions`, `callbacks` or `all`; the compose stack runs one app process, so leave it at `all`. | `all` |
| `CAPE_OUTBOUND` |  | Set to `on` (or `1`) to let agents place outbound calls, which Settings → Opening hours and Settings → Calling rules then allow or refuse call by call; unset, every dial is refused. | Unset |
| `CAPE_OWN_B2B_SALES` |  | Set to `allowed` only on an install that places its own organisation's business-to-business sales calls: Settings → Calling rules then offers a logged switch to call without consent on record (calling hours and do-not-call lists still apply); unset, a sales call always needs the callee's consent. | Unset |
| `CAPE_PROVIDER_RECORDING_DELETE` |  | What happens to the carrier's copy of each recording once Cape has imported its own: `off` keeps it at the carrier (needed before Settings → AI can be switched on), and `after-import` deletes it, leaving this server's copy the only one (unset behaves as `after-import`). | `off` |
| `ACCESS_ENFORCEMENT` |  | What the product does with Admin's access feed: `off` ignores it, `shadow` only logs who would be turned away, and `enforce` turns them away. | `off` |
| `PEOPLE_MANAGED_BY` |  | Who manages this product's people and roles: `admin` hands it to Foxden Admin, and the product's own name keeps its own People page in charge. | the product's own name |
| `CAPE_TWILIO_REGION` |  | The region your Twilio account is homed in: `us1`, `ie1` or `au1`; every REST call, recording download and softphone token goes to it, so make the API key and apps in that region. | `us1` (api.twilio.com) |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `COMPOSE_PROFILES` |  | Extra Compose services to run besides db, migrate, app and engine; none are needed for updates, which the box updater does. | Unset |
| `EMAIL_BACKEND` |  | How Cape sends email; Cape sends none (an invitation is a link a person who manages people shares), so keep it `none`. | `none` |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. The **Default** column gives what a new install starts with: a value, or the default the app uses while the setting is blank.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `TELNYX_API_KEY` | Yes | The Telnyx API key Cape sends its requests to Telnyx with; set all five Telnyx keys here or none, and with none the account saved in Settings → Phone provider is used. | Unset |
| `TELNYX_PUBLIC_KEY` | Yes | The Telnyx account's Ed25519 public key (32 bytes, base64) that verifies the signature on Telnyx's webhooks; set together with the other Telnyx keys. | Unset |
| `TELNYX_TEXML_APP_ID` |  | The id of this install's own Telnyx TeXML application: a Telnyx webhook is accepted only when it names this application; set together with the other Telnyx keys. | Unset |
| `TELNYX_CONNECTION_ID` |  | The id of the Telnyx credential connection agents' browser softphones register on; set together with the other Telnyx keys. | Unset |
| `TELNYX_ACCOUNT_SID` |  | The Telnyx account id (a lowercase UUID), needed with the other Telnyx keys when you set the account here. | Unset |
| `CAPE_TELNYX_VOICE` |  | The voice a Telnyx line reads its prompts in, a TeXML `<Say>` voice such as `Polly.Amy-Neural`; ignored on a Twilio line. | `Polly.Ayanda-Neural` |
| `TWILIO_ACCOUNT_SID` |  | The Twilio account (or subaccount) SID your numbers are on, starting `AC`; the account must be in the region CAPE_TWILIO_REGION names (US1 when unset), and the four Twilio credentials are set together or not at all. | Unset |
| `TWILIO_AUTH_TOKEN` | Yes | The Twilio account's auth token, used only to verify the signature on Twilio's webhooks; set together with the other three Twilio credentials. | Unset |
| `TWILIO_API_KEY_SID` | Yes | The SID of the Twilio Standard API key, starting `SK`, that Cape sends every request to Twilio with; set together with the other three Twilio credentials. | Unset |
| `TWILIO_API_KEY_SECRET` | Yes | The secret of the Twilio API key in TWILIO_API_KEY_SID; set together with the other three Twilio credentials. | Unset |
| `TWILIO_TWIML_APP_SID` |  | The SID (starting `AP`) of the TwiML App agents' browser softphones join calls through, with Voice URL `<BASE_URL>/api/voice/twilio/agent-join`; unset, no agent can answer or place a call. | Unset |
| `TWILIO_PREFLIGHT_APP_SID` |  | The SID (starting `AP`) of a second TwiML App, with Voice URL `<BASE_URL>/api/voice/twilio/preflight`, for the headset check every agent passes before going available; unset, no agent can go available. | Unset |
| `CAPE_TWILIO_CONFERENCE_REGION` |  | Where Twilio mixes each call's audio: `us1`, `ie1`, `de1`, `sg1`, `br1`, `au1` or `jp1`; unset, Twilio chooses; the account and its API calls follow CAPE_TWILIO_REGION either way. | Unset |
| `CAPE_TWILIO_SDK_EDGE` |  | Where agents' browser softphones join Twilio's network: `ashburn`, `dublin`, `frankfurt`, `singapore`, `sydney`, `tokyo`, `sao-paulo`, `umatilla` or `roaming`. | `roaming`, the nearest edge |
| `CAPE_TWILIO_VOICE` |  | The voice a Twilio line reads a prompt's words in when it has no AI voice or recording, a TwiML `<Say>` voice such as `Polly.Amy-Neural`, or `default` for the account's own default; ignored on a Telnyx line. | `Polly.Ayanda-Neural` in South African English |
| `CODEFOX_AUTH_ORIGIN` |  | The address of your Foxden Admin, which this product reads its access feed and workspace profile from; filled from CODEFOX_APEX when unset. | Unset |
| `CODEFOX_AUTH_FEED_SECRET` | Yes | The shared secret for reading Admin's access feed and workspace profile; the same value as the matching FEED_SECRET_* key in Admin, at least 32 characters. | Unset |
| `FENNEC_ORIGIN` |  | The address of Fennec, the CRM, that Cape sends calls to and looks numbers up in, with CAPE_FENNEC_SECRET; filled from CODEFOX_APEX when unset, and https in production. | Unset |
| `CAPE_FENNEC_SECRET` | Yes | The shared secret that links Cape and Fennec so calls reach the relationship timeline; the same value on both, and the link is off while unset. | Unset |
| `LIBRARY_CAPE_SECRET` | Yes | The shared secret that lets Vulpes read the notes of finished Cape calls; the same value on both, and the link is off while unset. | Unset |
| `GROWTH_CAPE_SECRET` | Yes | The shared secret that lets Swift's outreach put people on Cape's call lists; the same value on both, and the link is off while unset. | Unset |
| `CODEFOX_SUITE` |  | The products installed on this server, comma separated, as `foxden init` writes it; the app switcher and the links between products read it. | Unset |
| `RECALL_ORIGIN` |  | The address of Arctic, the meetings app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `CORSAC_ORIGIN` |  | The address of Corsac, the signatures app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `PAMPAS_ORIGIN` |  | The address of Pampas, the forms app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `COMMUNICATIONS_ORIGIN` |  | The address of Culpeo, the support inbox, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `LIBRARY_ORIGIN` |  | The address of Vulpes, the documents and files app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `GROWTH_ORIGIN` |  | The address of Swift, the marketing app (campaigns, sign-up forms and their audience), for the app switcher; CODEFOX_APEX never fills it. | Unset |
| `SECHURA_ORIGIN` |  | The work management app address for the app switcher. Leave blank to hide its tile. | Unset |
| `CODEFOX_AUTH_ISSUER` |  | The address of your Foxden Admin for sign-in, such as `https://admin.example.com`: the login page adds Continue with Codefox and the first Owner is SEED_OWNER_EMAIL's sign-in; unset, people sign in with passwords only. | Unset |
| `BACKUP_PASSPHRASE_FILE` |  | A root-only file holding the passphrase the hourly database dumps are encrypted with; without one, the database backup refuses to run. | Unset |
| `BACKUP_RCLONE_REMOTE` | Yes | The rclone remote the hourly database dumps (already encrypted) are copied to, such as `s3:my-bucket/cape`; unset, the dumps stay on this server and the health check reports backups as not off the server. | Unset |
| `BACKUP_ALERT_CMD` |  | A shell command the backup (deploy/backup.sh) runs when a run fails, such as a request to a monitoring service; the failure message is in BACKUP_ALERT_MSG. | Unset |
| `BACKUP_HEARTBEAT_CMD` |  | A shell command the hourly database backup runs after a dump has been copied off the server (BACKUP_RCLONE_REMOTE), such as a heartbeat ping; a dump kept only on this server sends none. | Unset |
| `MONITOR_ALERT_CMD` |  | A shell command the minute-by-minute monitor (deploy/monitor.sh) runs after three failing minutes in a row and again on recovery, such as a request to a monitoring service; the message is in MONITOR_ALERT_MSG. | Unset |
| `MONITOR_HEARTBEAT_CMD` |  | A shell command the monitor runs after every healthy minute, such as a heartbeat ping to a monitoring service, so something notices if the server or its schedule stops. | Unset |
