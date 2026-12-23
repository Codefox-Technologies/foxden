---
title: Vulpes settings
type: reference
generated: tools/foxden/manifests/library.yaml
order: 10
---

# Vulpes settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Vulpes's `.env` file on your server: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

## You answer at install

The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).

| Setting | Secret | What the installer asks | What it is for | Where to get it |
| --- | --- | --- | --- | --- |
| `UPDATER_REGISTRY_USERNAME` |  | Registry username, only for private images (blank = public) | The username for pulling the product's images from a private registry; blank pulls public images without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in, which is all public images need. |
| `UPDATER_REGISTRY_TOKEN` | Yes | Registry pull token, only for private images (blank = public) | The token for pulling the product's images from a private registry, with UPDATER_REGISTRY_USERNAME; blank pulls without signing in. | Only for private images. Foxden's images are public.. Blank: Pulls without signing in. |

## Created at install

Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `APP_SECRET` | Yes | The root secret every encryption and signing key in the product is derived from; at least 32 characters, and back it up with the database. |
| `POSTGRES_PASSWORD` | Yes | The password of the database owner in the product's own Postgres container, used by migrations and backups; hex only, since it is placed in a connection URL. |
| `LIBRARY_DB_APP_PASSWORD` | Yes | The password of `library_app`, the database login the app, the collab service and the extractor connect as, which owns nothing; `migrate` sets it on every run, so it can be regenerated, and it is in no backup. |
| `UPDATER_SECRET` | Yes | The secret that signs requests to the box updater, which installs updates and restarts the product; `foxden init` generates it. |
| `LIBRARY_SETUP_TOKEN` | Yes | The password, at least 16 characters, that opens the first-boot `/setup` page to create the first administrator with a password; unset, `/setup` stays shut in production, and once an administrator exists it opens nothing. |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `BASE_URL` |  | Vulpes' public HTTPS address, such as `https://library.example.com`; every redirect and sign-in callback is built on it, and browsers reach live editing at its `/collab` path. |
| `SEED_OWNER_EMAIL` |  | The email address that becomes the first administrator when it first signs in on a fresh install; ignored once the install is set up. |
| `ALLOWED_EMAIL_DOMAINS` |  | Email domains, comma separated, whose verified Google or Microsoft accounts may sign in and join; unset, nobody joins by domain alone. |

## Optional

The app works without these. A new install starts each one as it is in the example file, which the **Default** column gives: a value, or the default the app uses while the setting is blank. The installer sets some of them for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `TAG` |  | The image tag every service of this product runs, a commit SHA or `latest`; `foxden update` moves it and `foxden config set TAG` pins it. | `latest` |
| `COMPOSE_FILE` |  | The Compose files this install runs, separated by `:`, written by `foxden init` so the scripts and a plain `docker compose` run the same stack. | `docker-compose.deploy.yml` |
| `BOX_POSTGRES` |  | The box's one Postgres server the product's database lives on (foxden-postgres); blank means the product's own db service. | Unset |
| `LIBRARY_REGISTRY` |  | The registry and namespace every Vulpes image is pulled from, as `<registry>/codefox-library:<TAG>`; set it to the name you tagged your own builds with. | `ghcr.io/codefox-technologies/foxden-suite` |
| `LIBRARY_PORT` |  | The loopback port the app listens on for your reverse proxy. | `3480` |
| `LIBRARY_COLLAB_PORT` |  | The loopback port the live-editing (collab) service listens on, which your reverse proxy sends `/collab` to. | `3481` |
| `UPDATER_MIN_FREE_GB` |  | The free disk space, in GB, the updater requires before it applies an update. | `4` |
| `CODEFOX_APEX` |  | The domain every suite product's address is built from, such as `example.com` for `crm.example.com`; a bare domain with no scheme, and it never turns a feature on by itself. | Unset |
| `ACCESS_ENFORCEMENT` |  | What the product does with Admin's access feed: `off` ignores it, `shadow` only logs who would be turned away, and `enforce` turns them away. | `shadow` |
| `COLLAB_URL` |  | Where browsers reach the live-editing (collab) service, a `ws://` or `wss://` URL ending in `/collab`, only when it has an address of its own; unset, it is `/collab` on BASE_URL through the reverse proxy. | Unset |
| `LIBRARY_S3_REGION` |  | The region of the S3-compatible file store's bucket. | `us-east-1` |
| `LIBRARY_MAX_FILE_MB` |  | The largest file one version may hold, in MB; it also caps the total size of one artifact's files. | `500` |
| `LIBRARY_MAX_DOC_MB` |  | The most text one doc may hold, in MB (fractions allowed): a larger write is refused, and live editing allows a doc's stored history eight times it and one change four times it. | `2` |
| `LIBRARY_EXTRACT_CONCURRENCY` |  | How many files the extractor reads and scans at once, each in its own process with a 512 MB heap; lower it on a small server. | two per CPU |
| `LIBRARY_BLOB_RETENTION_DAYS` |  | How many days a file's bytes stay after nothing refers to them before the sweeper deletes them; keep it above BACKUP_KEEP_DAYS so every kept backup can still be restored. | `35` |
| `LIBRARY_SPACE_QUOTA_MB` |  | The upload quota, in MB, of a space that has none of its own (one can be set per space in its settings); `0` is no quota. | `10240` |
| `LIBRARY_ARTIFACT_INLINE_KB` |  | The largest image, in KB, written into an artifact's page; larger images, and all video and audio, are streamed from a media link instead. | `256` |
| `LIBRARY_ARTIFACT_MAX_FILES` |  | The most files one artifact may hold, its HTML included; together they are held to LIBRARY_MAX_FILE_MB. | `500` |
| `LIBRARY_FRAME_TOKEN_SECONDS` | Yes | How many seconds an artifact's single-use frame link works before it is used. | `120` |
| `LIBRARY_MEDIA_TOKEN_HOURS` | Yes | How many hours an artifact's media links keep working for a reader who keeps it open; each request still checks the reader's access. | `12` |
| `LIBRARY_OUTBOX_RETENTION_DAYS` |  | How many days the job queue keeps write events and finished jobs before the extractor's sweep deletes them. | `30` |
| `LIBRARY_MIRROR_DELIVERY_RETENTION_DAYS` |  | How many days a mirrored space's webhook delivery IDs are kept to refuse a replay; a push older than this is refused too. | `30` |
| `LIBRARY_SUITE_GUIDE` |  | `on` gives each organisation a read-only Suite guide space with the handbook page and MCP doc of every product this server has, updated with each release; unset or `off` gives none (the template sets `on` for a new install). | `on` |
| `BACKUP_KEEP_DAYS` |  | How many days the nightly backup keeps its encrypted dumps, and the file copies they refer to, on this server; copies already on the remote are not pruned, and LIBRARY_BLOB_RETENTION_DAYS must stay above it. | `14` |
| `MONITOR_BACKUP_MAX_AGE_HOURS` |  | How many hours may pass without a new backup before `deploy/monitor.sh` alerts. | `26` |
| `LIBRARY_ALERT_ACK_P95_MS` |  | The edit acknowledgement time at the 95th percentile, in milliseconds, above which the monitor alerts. | `150` |
| `LIBRARY_ALERT_UPDATE_LOG_MB` |  | The size of the live-editing update log on disk, in MB, above which the monitor alerts. | `1024` |
| `LIBRARY_ALERT_UNCOMPACTED` |  | The number of one page's live-editing updates not yet compacted above which the monitor alerts, a sign compaction is not keeping up. | `20000` |
| `LIBRARY_ALERT_CLASH_HOURS` |  | The age, in hours, of the oldest open edit clash above which the monitor alerts. | `72` |
| `LIBRARY_ALERT_EXTRACT_WAIT_MINUTES` |  | How many minutes a file may wait to be read by the extractor before the monitor alerts. | `30` |
| `LIBRARY_ALERT_EXTRACT_FAILURES` |  | The number of files the extractor failed on in 24 hours, plus extraction jobs given up, above which the monitor alerts. | `5` |
| `LIBRARY_ALERT_NOT_SCANNED` |  | The number of files that could not be scanned in 24 hours above which the monitor alerts. | `50` |
| `LIBRARY_ALERT_CREDENTIAL_FLAGS` | Yes | The number of versions saved with a credential-shaped value in 24 hours above which the monitor alerts; `0` alerts on the first. | `0` |
| `LIBRARY_ALERT_OUTBOX_WAIT_MINUTES` |  | How many minutes an outbox delivery may wait before the monitor alerts. | `15` |
| `LIBRARY_ALERT_OUTBOX_FAILED` |  | The number of outbox deliveries given up after their last attempt above which the monitor alerts; `0` alerts on the first. | `0` |
| `LIBRARY_DELIVERY_ATTEMPTS` |  | How many times a delivery (mail, Fennec, Corsac, a PDF) is tried before it is given up, waiting 2^n minutes after the nth try; `12` is about 2.8 days. | `12` |
| `LIBRARY_RENDER_TIMEOUT_SECONDS` |  | A PDF render's deadline in seconds, at most `900`; a render past it is stopped and the PDF refused. | `60` |
| `LIBRARY_RENDER_MAX_PAGES` |  | The most pages one PDF may have; a longer document is refused. | `500` |
| `LIBRARY_RENDER_MAX_MB` |  | The most a page sent to the renderer may weigh, in MB with its images included; the renderer service takes the same limit. | `50` |
| `LIBRARY_BRAND_LOGO_KB` |  | The largest logo, in KB, an organisation's brand may carry (Settings, Company). | `512` |
| `LIBRARY_ALERT_RENDER_FAILURES` |  | The number of PDFs asked for and not made in 24 hours above which the monitor alerts. | `5` |
| `LIBRARY_RENDERER_MEMORY` |  | The renderer container's memory limit in Docker's format, such as `1g`; a render that needs more is stopped, and a change needs `docker compose up -d renderer`. | `1g` |
| `LIBRARY_RENDERER_CPUS` |  | How many CPUs the renderer container may use. | `1` |
| `LIBRARY_RENDERER_PIDS` |  | The most processes and threads the renderer container may run. | `512` |
| `LIBRARY_RENDERER_TMP_MB` |  | The size, in MB, of the renderer's in-memory `/tmp`, which counts against its memory limit while a render uses it. | `256` |
| `LIBRARY_VERIFY_CODE_MINUTES` |  | How many minutes a verification code emailed to a share's reader works. | `10` |
| `LIBRARY_VERIFY_CODE_TRIES` |  | How many wrong entries a verification code takes before it stops working. | `5` |
| `LIBRARY_VERIFY_CODES_PER_ADDRESS` |  | How many verification codes one email address may be sent in an hour. | `5` |
| `LIBRARY_VERIFY_CODES_PER_LINK` |  | How many verification codes may be asked for through one share link in an hour, whoever asks; a room's own invitation link allows three times this. | `20` |
| `LIBRARY_SHARE_PASSWORD_TRIES` | Yes | How many wrong passwords one share link takes in an hour before it makes the reader wait. | `10` |
| `LIBRARY_SHARE_VISIT_HOURS` |  | How many hours an outside reader's visit lasts before the link asks for its password or a code again. | `12` |
| `LIBRARY_SHARE_EXPIRY_DAYS` |  | How many days a new share link or emailed share lasts unless its sharer sets otherwise; `0` is no expiry unless they set one. | `30` |
| `LIBRARY_ROOM_ALERT_AFTER_SECONDS` |  | How many seconds of reading make a room visit count as an open; before that nothing about the visit is sent to anyone, so a link scanner is not counted as a reader. | `10` |
| `LIBRARY_ROOM_READING_NOW_SECONDS` |  | How recent, in seconds, a reader's last activity must be for a room to show them as reading now. | `45` |
| `LIBRARY_ROOM_PROGRESS_MINUTES` |  | How often, in minutes, a room visit's inbox entry is updated with its progress while it is read. | `3` |
| `LIBRARY_ROOM_CALLS_PER_MINUTE` |  | How many requests one room link may make a minute. | `120` |
| `LIBRARY_ROOM_QUESTIONS_PER_HOUR` |  | How many questions visitors may send through one room link an hour. | `10` |
| `LIBRARY_ROOM_ALERT_STALE_HOURS` |  | How many hours old a room alert may be when it is first tried; an older one (the delivery lane was off) is dropped rather than sent late. | `24` |
| `LIBRARY_ROOM_TIME_ZONE` |  | The IANA time zone, such as `Europe/London`, that room alerts write their times in for mail, Slack and a visit's summary. | `UTC` |
| `LIBRARY_GATE_RECONCILE_MINUTES` |  | How often, in minutes, the delivery lane checks every room gate step whose state Corsac or Fennec holds; a step not confirmed for longer is checked again before its gated items are shown. | `15` |
| `LIBRARY_GATE_RECONCILE_BUDGET_MS` |  | How many milliseconds Corsac or Fennec has to answer a gate check before it counts as unreachable and the gated item stays locked. | `3000` |
| `LIBRARY_ALERT_GATE_GAPS` |  | The number of room gate steps left unconfirmed by their signing source for two reconciliation intervals above which the monitor alerts; `0` alerts on the first. | `0` |
| `LIBRARY_COMMENT_MAX_CHARS` |  | The longest comment, in characters. | `10000` |
| `LIBRARY_MENTIONS_PER_COMMENT` |  | How many people one comment may mention. | `20` |
| `LIBRARY_THREADS_PER_PAGE` |  | How many open comment threads one page may hold; every saved version re-anchors them while the page is locked, so this bounds that work. | `1000` |
| `LIBRARY_OPEN_PROPOSALS_PER_PAGE` |  | How many open suggestions one page may hold, and how many proposed new pages may wait in one space. | `50` |
| `LIBRARY_CLOSED_PROPOSAL_DAYS` |  | How many days after a suggestion closes its text is removed and only its record kept; `0` keeps it for good. | `0` |
| `LIBRARY_DIGEST_HOUR` |  | The hour, `0` to `23`, the daily digest email goes out for an organisation that has not set its own. | `8` |
| `LIBRARY_DEFAULT_TIME_ZONE` |  | The IANA time zone, such as `Europe/London`, the digest hour is counted in for an organisation that has not set its own. | `UTC` |
| `LIBRARY_NOTICE_STALE_HOURS` |  | How many hours old a notification email may be when it is first tried; an older one (the delivery lane was off) is dropped rather than sent late. | `24` |
| `LIBRARY_INBOX_RETENTION_DAYS` |  | How many days an inbox entry is kept. | `180` |
| `LIBRARY_AI_SESSION_IDLE_MINUTES` |  | Minutes without a write after which an AI connection that names no session starts a new one; one session is what `revert this AI session` undoes. | `30` |
| `LIBRARY_REVERT_PAGES_PER_CALL` |  | How many pages one `revert this AI session` call works through before it answers that the caller should carry on. | `200` |
| `LIBRARY_TEMPLATE_MAX_PAGES` |  | The most pages one `new from template` may copy. | `200` |
| `LIBRARY_ASK_PAGES` |  | How many pages one Ask answer may read. | `8` |
| `LIBRARY_ASK_PASSAGE_CHARS` |  | The longest passage, in characters, Ask takes from one page; it may not be longer than LIBRARY_ASK_CONTEXT_CHARS. | `2000` |
| `LIBRARY_ASK_CONTEXT_CHARS` |  | The most characters of passages one Ask answer may read in all. | `24000` |
| `LIBRARY_ASK_ANSWER_TOKENS` | Yes | The most tokens one Ask answer may take, thinking included; a cut-off or empty answer may be asked once more with twice this. | `4000` |
| `LIBRARY_ASK_PAGE_TOKENS` | Yes | The most tokens a whole page written by AI may take (a page's first draft, a room's front page); Admin's gateway may hold a call to a lower ceiling of its own. | `8000` |
| `LIBRARY_ASK_PER_MINUTE` |  | How many Ask questions one person may send a minute. | `6` |
| `LIBRARY_ASK_LOG_DAYS` |  | How many days the log of Ask answers (ids and counts, never a question or answer) is kept. | `90` |
| `LIBRARY_SUITE_TIMEOUT_MS` |  | How many milliseconds each call to Admin or another product may take when Vulpes shows links to other products' records; no answer in time counts as not allowed to see. | `2000` |
| `LIBRARY_SUITE_REFS_PER_VIEW` |  | The most records one view asks one product about when it shows links to other products' records. | `2000` |
| `LIBRARY_HYBRID_MIN_SIMILARITY` |  | How alike a page must be, as cosine similarity from `0` to `1`, to be found by meaning alone without any searched word; raise it if meaning-only results look unrelated. | `0.3` |
| `PEOPLE_MANAGED_BY` |  | Who manages this product's people and roles: `admin` hands it to Foxden Admin, and the product's own name keeps its own People page in charge. | the product's own name |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `COMPOSE_PROFILES` |  | Extra Compose profiles to run, comma separated: `extractor` runs the extractor in its own container (with `WORKER_IN_APP=0`); none are needed for updates, which the box updater does. | Unset |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. The **Default** column gives what a new install starts with: a value, or the default the app uses while the setting is blank.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `WORKER_IN_APP` |  | Whether the extractor (reading files, the sweeper, mirrors and outgoing mail and alerts) runs inside the app container (`1`, the default, one container less) or in a separate service (`0`, which also needs `extractor` added to COMPOSE_PROFILES). | `1` |
| `LIBRARY_PUBLIC_LINKS` |  | Set to `off` to stop anyone making a new share link, outside address or room join link for people outside the organisation, for a server open to the public; links and rooms that already exist keep working. Unset, sharing outside is on. | Unset |
| `GOOGLE_CLIENT_ID` |  | The client ID of your own Google OAuth app, for signing in with Google and, in a product that connects Google accounts, for that connection; set it with GOOGLE_CLIENT_SECRET. | Unset |
| `GOOGLE_CLIENT_SECRET` | Yes | The client secret of your own Google OAuth app, the other half of GOOGLE_CLIENT_ID. | Unset |
| `ENTRA_CLIENT_ID` |  | The application (client) ID of your own Microsoft Entra app registration, for signing in with Microsoft; set it with ENTRA_CLIENT_SECRET. | Unset |
| `ENTRA_CLIENT_SECRET` | Yes | The client secret of your own Microsoft Entra app registration, the other half of ENTRA_CLIENT_ID. | Unset |
| `ENTRA_ALLOWED_TENANTS` |  | Microsoft Entra tenant IDs, comma or space separated, whose members may sign in without a matching email domain or an invitation. | Unset |
| `CODEFOX_AUTH_ISSUER` |  | The address of your Foxden Admin as the sign-in issuer, such as `https://admin.example.com`: set, the sign-in page offers Codefox sign-in and the Google and Microsoft doors close, while the password door stays. | Unset |
| `CODEFOX_AUTH_ORIGIN` |  | The address of your Foxden Admin, which this product reads its access feed and workspace profile from; filled from CODEFOX_APEX when unset. | Unset |
| `CODEFOX_AUTH_FEED_SECRET` | Yes | The shared secret for reading Admin's access feed and workspace profile; the same value as the matching FEED_SECRET_* key in Admin, at least 32 characters. | Unset |
| `LIBRARY_S3_ENDPOINT` |  | The endpoint URL of an S3-compatible store (AWS, R2, MinIO) to keep files in, reached path-style; set it with the other three LIBRARY_S3_* keys, and unset keeps files on the `library-files` volume. | Unset |
| `LIBRARY_S3_BUCKET` |  | The bucket files are kept in on the S3-compatible store; set all four of LIBRARY_S3_ENDPOINT, LIBRARY_S3_BUCKET, LIBRARY_S3_ACCESS_KEY_ID and LIBRARY_S3_SECRET_ACCESS_KEY or none, since a partial set is refused at startup. | Unset |
| `LIBRARY_S3_ACCESS_KEY_ID` | Yes | The access key ID for the S3-compatible file store, with LIBRARY_S3_SECRET_ACCESS_KEY. | Unset |
| `LIBRARY_S3_SECRET_ACCESS_KEY` | Yes | The secret access key for the S3-compatible file store, the other half of LIBRARY_S3_ACCESS_KEY_ID. | Unset |
| `BACKUP_PASSPHRASE_FILE` |  | The file holding the passphrase nightly backups are encrypted with; without one, the backup refuses to run. | Unset |
| `BACKUP_RCLONE_REMOTE` | Yes | The rclone remote, as `name:path`, that each nightly backup is copied to off the server; unset, backups stay on the server only. | Unset |
| `LIBRARY_FILES_REMOTE` |  | An rclone crypt remote, as `name:path`, the nightly backup copies the file store to when BACKUP_RCLONE_REMOTE is set too; unset, the file copy stays on this server and the backup sends no heartbeat. | Unset |
| `BACKUP_FILES_SOURCE` |  | With an S3 file store only: rclone's name for the bucket, such as `library-s3:<bucket>`, which the nightly backup copies files from; without it the backup of an S3 store fails. | Unset |
| `BACKUP_ALERT_CMD` |  | A shell command the nightly backup runs when it fails, such as a request to a monitoring service; the failure message is in BACKUP_ALERT_MSG. | Unset |
| `BACKUP_HEARTBEAT_CMD` |  | A shell command the nightly backup runs when it succeeds with a copy off the server (BACKUP_RCLONE_REMOTE and LIBRARY_FILES_REMOTE both set), such as a heartbeat ping to a monitoring service. | Unset |
| `MONITOR_ALERT_CMD` |  | A shell command `deploy/monitor.sh` runs, with the problems in MONITOR_ALERT_MSG, when a problem has lasted three minutes, when the set of problems changes and when it clears; unset, findings stay in the monitor's log. | Unset |
| `MONITOR_HEARTBEAT_CMD` |  | A shell command `deploy/monitor.sh` runs each minute it finds nothing wrong, such as a heartbeat ping to a monitoring service. | Unset |
| `LIBRARY_ROOMS_ORIGIN` |  | A separate address for room and share links, such as `https://rooms.example.com`, on another host than BASE_URL's: it then serves only `/r/` links and BASE_URL redirects them there; unset, they are served on BASE_URL. | Unset |
| `LIBRARY_RENDERER_URL` |  | The address of the renderer service that makes PDFs, `http://renderer:3482` in the production compose file (the template sets it); unset, nothing is exported to PDF. | `http://renderer:3482` |
| `RESEND_API_KEY` | Yes | The Resend API key used to send email when EMAIL_BACKEND is `resend`. | Unset |
| `RESEND_WEBHOOK_SECRET` | Yes | The signing secret of the Resend delivery webhook, so the product can record deliveries and bounces; unset, those events are not received. | Unset |
| `LIBRARY_EMAIL_FROM` |  | The address Vulpes sends mail from, such as `Vulpes <library@example.com>`, on a domain verified with your mail provider; set it with RESEND_API_KEY or SMTP_URL, and unset, no mail is sent. | Unset |
| `SMTP_URL` | Yes | The SMTP server mail is sent through, as `smtp://user:pass@host:587` (or `smtps://` for port 465), with LIBRARY_EMAIL_FROM; a retry after a lost reply can send a message twice. | Unset |
| `EMAIL_BACKEND` |  | How mail is sent: `resend`, `smtp` or `none`; unset, Resend when RESEND_API_KEY is set, else SMTP when SMTP_URL is, else none. | Unset |
| `FENNEC_ORIGIN` |  | The address of Fennec, for client spaces, deal rooms and links to deals; filled from CODEFOX_APEX when unset, and the link stays off until LIBRARY_FENNEC_SECRET is set. | Unset |
| `LIBRARY_FENNEC_SECRET` | Yes | The shared secret that links Vulpes and Fennec for client spaces and deal rooms; the same value on both, and the link is off while unset. | Unset |
| `CORSAC_ORIGIN` |  | The address of Corsac, for a room's signing step and its signed documents; filled from CODEFOX_APEX when unset, and it switches nothing on by itself. | Unset |
| `CORSAC_API_KEY` | Yes | A full-scope Corsac API key of your organisation's service identity (an agent, not a person), which Vulpes sends documents for signing with; unset, rooms have no signing step. | Unset |
| `CORSAC_WEBHOOK_SECRET` | Yes | The secret Corsac signs its webhooks to Vulpes with, at least 16 characters, from Corsac's webhook settings; unset, Corsac's events are not received and the gate asks Corsac instead. | Unset |
| `PAMPAS_ORIGIN` |  | The address of Pampas, the forms app, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `COMMUNICATIONS_ORIGIN` |  | The address of Culpeo, the support inbox, for the app switcher and links to it; filled from CODEFOX_APEX when unset. | Unset |
| `CAPE_ORIGIN` |  | The address of Cape, where Vulpes reads a finished call's notes, and for the app switcher; filled from CODEFOX_APEX when unset, and no call is read until LIBRARY_CAPE_SECRET is set. | Unset |
| `GROWTH_ORIGIN` |  | The address of Swift, the marketing app (campaigns, sign-up forms and their audience), for the app switcher; CODEFOX_APEX never fills it. | Unset |
| `SECHURA_ORIGIN` |  | The work management app address for the app switcher. Leave blank to hide its tile. | Unset |
| `SLACK_BOT_TOKEN` | Yes | A Slack bot token with `chat:write` for room alerts, sent to the channel a room's owner names in its settings; unset, nothing is sent to Slack. | Unset |
| `SLACK_SIGNING_SECRET` | Yes | The signing secret of your Slack app (Basic Information), which verifies Slack's link events; with it and SLACK_BOT_TOKEN (which also needs `links:read` and `links:write`), a link to a page everyone in the company can read unfurls into a card in Slack. Unset, link cards are off and Slack shows its own preview. | Unset |
| `RECALL_ORIGIN` |  | The address of Arctic, for links to its meetings and for the call notes Vulpes loads from it; filled from CODEFOX_APEX when unset, and it switches nothing on by itself. | Unset |
| `LIBRARY_CORSAC_SECRET` | Yes | The shared secret that lets Vulpes show and file Corsac's signed documents; the same value on both, and the link is off while unset. | Unset |
| `CODEFOX_SUITE` |  | The products installed on this server, comma separated, as `foxden init` writes it; the app switcher, the links between products and the Suite guide read it. | Unset |
| `LIBRARY_ARCTIC_SECRET` | Yes | The shared secret between Arctic and Vulpes: Arctic sends meetings shared with the organisation to Vulpes as pages, and Vulpes asks Arctic for past calls; the same value on both, off while unset. | Unset |
| `LIBRARY_CAPE_SECRET` | Yes | The shared secret that lets Vulpes read the notes of finished Cape calls; the same value on both, and the link is off while unset. | Unset |
| `FILES_SECRET_CORSAC` | Yes | The secret Corsac signs its file requests to Vulpes with, so Corsac keeps its file bytes in Vulpes; the same value as Corsac's LIBRARY_FILES_SECRET (`foxden link set` writes both), and unset, Corsac keeps its files on its own volume. | Unset |
| `FILES_SECRET_PAMPAS` | Yes | The secret Pampas signs its file requests to Vulpes with, so Pampas keeps its file bytes in Vulpes; the same value as Pampas' LIBRARY_FILES_SECRET (`foxden link set` writes both), and unset, Pampas keeps its files on its own volume. | Unset |
| `FILES_SECRET_COMMUNICATIONS` | Yes | The secret Culpeo signs its file requests to Vulpes with, so Culpeo keeps its file bytes in Vulpes; the same value as Culpeo's LIBRARY_FILES_SECRET (`foxden link set` writes both), and unset, Culpeo keeps its files on its own volume. | Unset |
| `FILES_SECRET_FENNEC` | Yes | The secret Fennec signs its file requests to Vulpes with, so Fennec keeps its file bytes in Vulpes; the same value as Fennec's LIBRARY_FILES_SECRET (`foxden link set` writes both), and unset, Fennec keeps its files on its own volume. | Unset |
| `FILES_SECRET_MANAGEMENT` | Yes | The secret Foxden Admin signs its file requests to Vulpes with, for the files people and agents hand the codefox MCP gateway; the same value as Admin's LIBRARY_FILES_SECRET (`foxden link set` writes both), and unset, Admin keeps them on its own volume. | Unset |
| `FILES_SECRET_GROWTH` | Yes | The secret Swift signs its file requests to Vulpes with, so Swift keeps its file bytes in Vulpes; the same value as Swift's LIBRARY_FILES_SECRET, and unset, Swift keeps its files on its own volume. | Unset |
| `FILES_SECRET_SECHURA` | Yes | Shared with Sechura as LIBRARY_FILES_SECRET when this Library stores its files. Leave blank for a standalone installation. | Unset |
