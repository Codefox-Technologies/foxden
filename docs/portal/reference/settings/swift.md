---
title: Swift settings
type: reference
generated: tools/foxden/manifests/growth.yaml
order: 10
---

# Swift settings

This page is generated from the code. To change it, change the code it is read from.

These are the settings in Swift's `.env` file on your server: the ones `foxden init` asks for or creates, and the ones you set yourself. Read one with `foxden config get <KEY>` (add `--reveal` for a secret). Change one you set with `foxden config set <KEY> <value>`, or for a secret `foxden config set <KEY> --stdin`. `foxden config list --json` says, key by key, whether it is yours to set.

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
| `APP_SECRET` | Yes | The root secret every encryption and signing key in the product is derived from; at least 32 characters, and back it up with the database. Every unsubscribe, preferences and tracked link already in a reader's inbox is signed under it: to change it, move the old value to APP_SECRET_PREVIOUS first. |
| `POSTGRES_PASSWORD` | Yes | The password of the database owner in the product's own Postgres container, used by migrations and backups; hex only, since it is placed in a connection URL. |
| `GROWTH_DB_APP_PASSWORD` | Yes | The password of `growth_app`, the database login the app and worker connect as, which owns nothing and is made by the migration step; hex only, since it is placed in a connection URL. |
| `UPDATER_SECRET` | Yes | The secret that signs requests to the box updater, which installs updates and restarts the product; `foxden init` generates it. |
| `GROWTH_SETUP_TOKEN` | Yes | A setup code of at least 16 characters that opens the first-account page, as `/setup?token=<code>`, on an install that does not sign in through Foxden Admin; unset in production, nobody can create the first account that way, and once a person exists it opens nothing. |

## Worked out at install

Filled in from your other answers, such as your domain.

| Setting | Secret | What it is for |
| --- | --- | --- |
| `DATABASE_URL` | Yes | The Postgres connection URL the app, the worker and the migration step use; the production Compose file builds it from GROWTH_DB_APP_PASSWORD for its own database, so set it only when running Swift outside that file. |
| `BASE_URL` |  | This server's public address, such as `https://growth.example.com`; every redirect, the session cookie and the sign-in return address are built from it, so it must match the address people open. |
| `SEED_OWNER_EMAIL` |  | The email address that becomes the first person who can manage Swift when it first signs in through Foxden Admin on a fresh install; ignored once the install is set up. |

## Optional

The app works without these. A new install starts each one as it is in the example file, which the **Default** column gives: a value, or the default the app uses while the setting is blank. The installer sets some of them for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; `foxden config unset` puts back the default.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `TAG` |  | The image tag every service of this product runs, a commit SHA or `latest`; `foxden update` moves it and `foxden config set TAG` pins it. | `latest` |
| `COMPOSE_FILE` |  | The Compose files this install runs, separated by `:`, so the scripts and a plain `docker compose` run the same stack. | `docker-compose.deploy.yml` |
| `BOX_POSTGRES` |  | The box's one Postgres server the product's database lives on (foxden-postgres); blank means the product's own db service. | Unset |
| `UPDATER_MIN_FREE_GB` |  | The free disk space, in GB, the updater requires before it applies an update. | `4` |
| `UPDATER_SNAPSHOT_KEEP` |  | How many database snapshots, taken before each update, the updater keeps. | `2` |
| `UPDATER_AUTO_UPDATE` |  | Set to `1` to have the updater install each new release on its own (it checks hourly), or `0` to leave updates to you; `foxden init` writes `1` on a new install. | `0` |
| `UPDATER_CHECK` |  | Set to `0` to stop the updater asking the image registry for a newer build when Settings > Updates is opened; it then also keeps automatic updates off, and the registry is reached only when someone runs `foxden update`. | `1` |
| `CODEFOX_APEX` |  | The domain every suite product's address is built from, such as `example.com` for `crm.example.com`; a bare domain with no scheme, and it never turns a feature on by itself. | Unset |
| `GROWTH_REGISTRY` |  | The registry the product's images are pulled from. | `ghcr.io/codefox-technologies/foxden-suite` |
| `GROWTH_PORT` |  | The loopback port the app listens on, for the host's web server to proxy to. | `3440` |
| `ACCESS_ENFORCEMENT` |  | What the product does with Admin's access feed: `off` ignores it, `shadow` only logs who would be turned away, and `enforce` turns them away. | `shadow` |
| `PEOPLE_MANAGED_BY` |  | Who manages this product's people and levels: `admin` hands it to Foxden Admin (it needs CODEFOX_AUTH_ISSUER, the feed pair and ACCESS_ENFORCEMENT=enforce), and `growth` keeps Swift's own People page in charge. | `growth` |
| `EMAIL_BACKEND` |  | How Swift sends email: `resend`, `smtp`, or `none` to send nothing; connected to Foxden Admin, its Server, Connections sets the service for every product. | `none` |
| `CAPTCHA_PROVIDER` |  | The captcha subscribe forms switch on by themselves after a burst of submits: `turnstile` or `hcaptcha`, with its site key and secret, all three or none (the names Pampas reads). Unset, a form has no captcha. | Unset |
| `CAPTCHA_SITE_KEY` | Yes | Public site key for the captcha provider used by sign-up forms. Set with `CAPTCHA_PROVIDER` and `CAPTCHA_SECRET`. | Unset |
| `CAPTCHA_SECRET` | Yes | Private verification key for the captcha provider used by sign-up forms. Set with `CAPTCHA_PROVIDER` and `CAPTCHA_SITE_KEY`. | Unset |
| `APP_SECRET_PREVIOUS` | Yes | Secrets APP_SECRET replaced, a comma list, each at least 32 characters. To rotate: put the current APP_SECRET here (after any older ones), then set a new APP_SECRET; sessions end, and every link already in a reader's inbox keeps working. Blank: no rotation yet. | Unset |
| `GROWTH_STUDIO_MATERIAL` |  | Whether the studio reads calls from Cape, meetings from Arctic and pages from Library: `off` and it writes only from a brief, a past campaign and the brand voice. Unset: on. It is about reading other products' content: a customer's signed release in Corsac reads none, so it is not covered (CORSAC_API_KEY decides it). | Unset |

## Set by Foxden

The same on every install. Do not change these.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `COMPOSE_PROFILES` |  | The Compose profiles this install runs, comma separated; none are needed for updates, which the box updater does. | Unset |

## Set by you

The installer does not manage these. It writes some of them itself: the links to the other apps installed on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with `foxden config set` when a page of this guide or the app asks for one. The **Default** column gives what a new install starts with: a value, or the default the app uses while the setting is blank.

| Setting | Secret | What it is for | Default |
| --- | --- | --- | --- |
| `CODEFOX_AUTH_ISSUER` |  | The address of your Foxden Admin as the sign-in provider, such as `https://admin.example.com`; set, people sign in through Admin and must be given access to Swift there first, and unset, Swift's own password sign-in is used. | Unset |
| `CODEFOX_AUTH_ORIGIN` |  | The address of your Foxden Admin, which this product reads its access feed, workspace and people profiles from and answers for its activity, updates and setup; filled from CODEFOX_APEX when unset. | Unset |
| `CODEFOX_AUTH_FEED_SECRET` | Yes | The shared secret for every call between Admin and Swift, in both directions; the same value as FEED_SECRET_GROWTH in Admin, at least 32 characters. | Unset |
| `RESEND_API_KEY` | Yes | The Resend API key used to send email when EMAIL_BACKEND is `resend`; a key with full access also lets Swift read Resend's own check of each sending domain, and one that may only send leaves that check to DNS. | Unset |
| `EMAIL_FROM` |  | The suite's sending address; Swift sends as the senders a person adds on Settings, Sending instead. | Unset |
| `SMTP_URL` | Yes | The SMTP server to send email through when EMAIL_BACKEND is `smtp`, as smtp://user:password@host:port. | Unset |
| `RESEND_WEBHOOK_SECRET` | Yes | The signing secret (`whsec_...`) of the Resend webhook that posts delivery reports to `<BASE_URL>/api/hooks/email`; unset, reports are refused and Resend keeps retrying them. | Unset |
| `CODEFOX_SUITE` |  | The products installed on this server, comma separated, as `foxden init` writes it; the app switcher and the links between products read it. | Unset |
| `CODEFOX_SUITE_HOME` |  | The playground's landing page, as an https address, for the app switcher's row back to it; set only by the playground's deploy, and blank everywhere else. | Unset |
| `RECALL_ORIGIN` |  | The address of Arctic, the meetings app, for the app switcher; filled from CODEFOX_APEX when unset. | Unset |
| `FENNEC_ORIGIN` |  | The address of Fennec, the relationships app, for the app switcher; filled from CODEFOX_APEX when unset. | Unset |
| `CORSAC_ORIGIN` |  | The address of Corsac, the signatures app, for the app switcher; filled from CODEFOX_APEX when unset. | Unset |
| `PAMPAS_ORIGIN` |  | The address of Pampas, the forms app, for the app switcher; filled from CODEFOX_APEX when unset. | Unset |
| `COMMUNICATIONS_ORIGIN` |  | The address of Culpeo, the support inbox, for the app switcher; filled from CODEFOX_APEX when unset. | Unset |
| `CAPE_ORIGIN` |  | The address of Cape, the calls app, for the app switcher; filled from CODEFOX_APEX when unset. | Unset |
| `LIBRARY_ORIGIN` |  | The address of Vulpes, the documents and files app, for the app switcher; filled from CODEFOX_APEX when unset. | Unset |
| `GROWTH_ORIGIN` |  | Swift's explicit address for the suite, such as `https://growth.example.com`. Set this in Admin to register Swift for sign-in. | Unset |
| `SECHURA_ORIGIN` |  | Sechura's explicit address in the app switcher, such as `https://work.example.com`. The switcher does not synchronise records with Swift. | Unset |
| `CODEFOX_OAUTH_RELAY` |  | Optional HTTPS origin of the Foxden portal that relays provider sign-in callbacks. | Unset |
| `LIBRARY_FILES_SECRET` | Yes | The secret that lets Swift keep its files (each list you import, until its import is over) in Vulpes, the same value as Vulpes' FILES_SECRET_GROWTH; unset, they stay on this server's data volume unless the suite links the two. | Unset |
| `GROWTH_FENNEC_SECRET` | Yes | The secret that links Swift and Fennec, the same value as Fennec's GROWTH_FENNEC_SECRET: with it and FENNEC_ORIGIN, Fennec's contacts appear in Swift, managed there, an unsubscribe in either stops both, and sent and clicked reach each person's timeline in Fennec. Unset, Swift runs alone. | Unset |
| `GROWTH_PAGE_DOMAINS_KEY` | Yes | The secret at the end of the address this server's front door (the suite's Caddy) asks before it fetches a certificate for an address of your own, such as go.yourcompany.com: the foxden CLI writes it here once Caddy carries the same, and with it pages may live at such addresses. Unset, pages live at Swift's own address only. | Unset |
| `GROWTH_PAMPAS_SECRET` | Yes | The secret that links Pampas to Swift, the same value as Pampas' GROWTH_PAMPAS_SECRET: with it a Pampas form's Swift destination delivers its responses here as sign-ups. Unset, Pampas delivers nothing. | Unset |
| `GROWTH_CAPE_SECRET` | Yes | The secret that links Swift's outreach to Cape, the same value as Cape's GROWTH_CAPE_SECRET: with it a sequence's call steps put people on Cape's call lists, and Cape asks before each dial whether they are still in. Unset, call steps wait. | Unset |
| `GROWTH_CULPEO_SECRET` | Yes | The secret that links Swift's outreach to Culpeo, the same value as Culpeo's GROWTH_CULPEO_SECRET: with it a sequence's WhatsApp steps go as approved templates from Culpeo's number, and Culpeo says what came back. Unset, WhatsApp steps wait. | Unset |
| `CORSAC_API_KEY` | Yes | Swift's key for Corsac, the same as Corsac's GROWTH_SERVICE_KEY, written by the foxden CLI: with it a customer can agree to be quoted by signing a release in Corsac. Unset, nothing of Corsac shows. | Unset |
| `BACKUP_PASSPHRASE_FILE` |  | The file holding the passphrase nightly backups are encrypted with; without one, the backup refuses to run. | `/etc/foxden/growth-backup.pass` when that file exists |
| `BACKUP_RCLONE_REMOTE` | Yes | The rclone remote, as `name:path`, that each nightly backup (the database and the data volume) is copied to off the server; unset, backups stay on the server only. | Unset |
| `OUTREACH_MAIL_PRIVATE_TARGETS` |  | The private hosts and ranges an operator lets outreach's mailboxes reach (a company's own mail relay on a private network), comma or space separated IPs, CIDRs and host names. Link-local and cloud metadata addresses are refused whatever it says. | blank, and outreach's mail servers must be publicly reachable |
| `GOOGLE_CLIENT_ID` |  | The client ID of the suite's Google OAuth app (set once on Foxden Admin's Connections), through which an outreach mailbox in the company's own Google account connects; set it with GOOGLE_CLIENT_SECRET. Never a way to sign in to Swift. | blank, and Google mailboxes cannot connect |
| `GOOGLE_CLIENT_SECRET` | Yes | The client secret of the suite's Google OAuth app, the other half of GOOGLE_CLIENT_ID. | Unset |
| `ENTRA_CLIENT_ID` |  | The application (client) ID of the suite's Microsoft Entra app, through which an outreach mailbox in a Microsoft 365 account connects; set it with ENTRA_CLIENT_SECRET. | blank, and Microsoft mailboxes cannot connect |
| `ENTRA_CLIENT_SECRET` | Yes | The client secret of the suite's Microsoft Entra app, the other half of ENTRA_CLIENT_ID. | Unset |
| `ENTRA_ALLOWED_TENANTS` |  | One Microsoft Entra tenant ID here pins Microsoft's consent page to that tenant. | blank, any work account |
| `GROWTH_ARCTIC_SECRET` | Yes | The secret Swift and Arctic share (the same value as Arctic's GROWTH_ARCTIC_SECRET), with which outreach asks for a member's booking link for an email's `{{booking_link}}`. | blank, and no booking link is offered |
