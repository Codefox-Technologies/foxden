# Operate Sechura Work

One Sechura installation holds one organisation. For a local trial, follow
[Try it from source](../README.md#try-it-from-source). This guide covers
installations using the deployment stack and a Foxden CLI that includes
Sechura. You need access to the matching images in the configured registry.
The public version is [Running Sechura](https://docs.codefox.ai/self-host/running-sechura).

## Set up the server

1. Run `foxden init` and select Sechura. Include Admin if it will handle
   staff sign-in. Use the installer to check capacity and set up the public
   address. Sechura uses a dedicated PostgreSQL database. The usual address
   is `https://work.example.com` for an example.com installation.
2. In the installation directory, check `docker compose ps -a`. The
   `migrate` service must exit successfully before `app` and `worker`
   start. Keep one app instance. Rate limits, live updates and
   [presence](presence.md) use process memory. The worker runs imports,
   exports, notifications, automations and document jobs. Only the worker
   joins the isolated network for `renderer`.
3. Check `GET /api/health` at the public address. A successful response
   checks database reachability and includes the build version. Older
   clients can still use `/api/healthz`. Check the worker and renderer
   separately. After sign-in, export a small view and render a sample PDF
   to test both.
4. Set up the first manager, check access in a second browser session,
   then [configure backups](#back-up-and-test-recovery) before adding live data.

The [deployment Compose file](../docker-compose.deploy.yml) reads
[the production environment](../.env.prod.example). Restrict `.env` to the
operator. Keep independent copies of `APP_SECRET`, the backup passphrase
and the server configuration outside the server. For manual staging,
generate distinct random values for `APP_SECRET`, `POSTGRES_PASSWORD`,
`WL_APP_PASSWORD`, `WL_PORTAL_PASSWORD` and `UPDATER_SECRET` with
`openssl rand -hex 32`. Keep the migration credentials separate from the
runtime roles `wl_app` and `wl_portal`.

Set `BASE_URL` to the exact HTTPS origin people open. If you supply the
reverse proxy, forward to the loopback binding on `SECHURA_PORT` (3443
by default). Terminate TLS, set the forwarded host and replace
`X-Forwarded-For` with the peer address. Keep tokens out of logs and
allow streaming responses. Review the [example proxy](../deploy/nginx-work.example.test.conf)
and [forwarding settings](../deploy/nginx-sechura-proxy.conf). Check body
limits for file uploads. The example's 30 MB cap can limit
an upload before Sechura sees it. After changing environment settings,
recreate the affected services with `docker compose up -d`. A restart
alone keeps the old environment.

## Set up the first manager

**Standalone**. On a fresh database, use the workspace and recovery password
commands in the [README](../README.md#try-it-from-source) in the installation
directory. For staff sign-in, choose one or more of the following.

- Configure OpenID Connect or Microsoft Entra under **Settings → Server →
  Sign-in**. For Google, supply both Google client settings and
  register `/api/auth/google/callback` on the Sechura origin.
- Set up SMTP for emailed sign-in links. New people joining directly by
  Google or email need an allowed domain in `ALLOWED_EMAIL_DOMAINS`.
  Leaving it blank admits existing people only through those methods.
- Manage staff under **Settings → Workspace → People**. For directory
  provisioning, create a token there, under **Company
  directory (SCIM)**. Point the provider at `/scim/v2`. SCIM manages people and
  teams, leaves levels to managers and needs allowed domains to add people.

**With Admin**. Register the Sechura origin as `SECHURA_ORIGIN` in Admin
and grant the first person access before signing in. Check that the
registered callback matches `BASE_URL` plus `/api/auth/codefox/callback`.
On an empty installation, the person named by `SEED_OWNER_EMAIL` signs in
through Admin to create the workspace. The same seed also works with a
verified Google sign-in on an independent installation. It has no effect
once a workspace exists.

| Connection | Settings and effect |
|---|---|
| Staff identity | `CODEFOX_AUTH_ISSUER` selects Admin for staff sign-in. Direct provider buttons, staff email links and SCIM close. Managers retain recovery passwords. Client sign-in stays separate. |
| Access feed and profiles | Set `CODEFOX_AUTH_ORIGIN` and `CODEFOX_AUTH_FEED_SECRET`, matching Admin's `FEED_SECRET_SECHURA`. The Admin address can derive from `CODEFOX_APEX`. The pair also enables company and people profiles and connects server settings to Admin. |
| Revocations and People | Check access decisions in `shadow` mode before setting `ACCESS_ENFORCEMENT=enforce`. Shadow logs decisions without blocking access. Set `PEOPLE_MANAGED_BY=admin` only with central sign-in and the enforcing feed. People then opens in Admin. |
| Files | Set `LIBRARY_ORIGIN` and `LIBRARY_FILES_SECRET`, matching `FILES_SECRET_SECHURA` in Vulpes. New objects go to Library. Keep the original local volume for older files. Only a missing object falls back to local storage. The same secret lets Library show a client their approvals and boards on the one page it keeps for them. |
| Assistant connections | Assistants connect in Admin, with central sign-in. Grant Sechura access and check the linked account with [the Foxden tools](mcp-server.md). |
| Built-in AI | The Admin feed pair connects the AI gateway. A manager must still review where data goes and enable features and limits under **Settings → Workspace → Workspace**. Without the gateway, built-in AI stays off. |

Once the feed pair is set, Admin reads four more things from Sechura. It
stores none of the first three.

| Place in Admin | What Sechura answers |
|---|---|
| **Today**, the panel at the side of Admin's pages | The open records that name the person and are due by the end of their day. Ticking one off moves it to the first done stage of the status its deadline follows, with the board's own rules. Sechura's Home shows the same day from the other apps, read from Admin. |
| **Shared outside** | Live links to a board's view, open form links and active client contacts while the portal is on. An Owner can stop each one. A link on a private board has no name there. |
| **Hand over**, on a person's record | How many open records name them, private boards counted apart. A manager passes the records on in Sechura. Admin does not move them, because changing who a record is for can start an automation. |
| **Activity** | Sechura's activity log, as ids and actions without content. |

Admin's notification bell also shows Sechura's notices to a person who signs in
through Admin.

For a suite that includes [Swift Growth](../../growth/README.md), give
the switcher the apps' explicit origins, `GROWTH_ORIGIN` and
`SECHURA_ORIGIN`. A shared apex alone does not add either product.
Opening Swift from the suite grants no additional access and does not
synchronise campaigns with Sechura records.

## Change staff sign-in

Before switching to or from Admin, confirm the new method works for a
manager and check recovery access at `/login?local=1`. Changing the issuer
does not revoke existing sessions. They can renew during use. Arrange a
maintenance window and tell staff that everyone will need to sign in again.

Stop the app and worker before changing the settings. With permission to
end all staff sessions, run the following against the intended Sechura
database. This removes member and guest sessions, leaving portal sessions
alone.

```bash
docker compose exec -T db psql -v ON_ERROR_STOP=1 -U sechura -d sechura -c \
  "DELETE FROM session WHERE principal_id IN (SELECT id FROM principal WHERE kind IN ('member', 'guest'));"
```

Start the stack with `docker compose up -d` and test sign-in, access and
sign-out. If nobody can sign in, reset an **existing active manager's**
password with `set-break-glass` from the README. This clears that
credential's lockout. Keep the existing workspace.

## Configure delivery

Set `EMAIL_BACKEND=smtp`, `SMTP_URL` and `EMAIL_FROM` on the deployment.
The default `none` leaves email links, invitations and digests unsent.
Check the sender and delivery to a test mailbox before inviting customers.
Under **Settings → Server → Mail and webhooks** configure inbound mailboxes. Choose
`EMAIL_INTAKE=imap`, `mailgun` with its signing key, or `off`.

For browser push, run `node scripts/vapid-keys.mjs` once and give the
app and worker the same key pair. Keep the private key secret. The
subject defaults to the HTTPS app address. Check device permissions and
quiet hours under **Settings → You → Security**.

## Back up and test recovery

1. Set `BACKUP_PASSPHRASE_FILE` to a protected passphrase file. Configure
   `BACKUP_RCLONE_REMOTE` for an off-site copy. Without the remote, the
   backup stays local and the success heartbeat is withheld. The default
   retention is 14 days.
2. Check `foxden backup --schedule`. Ensure one schedule runs this
   product's backup. Use `foxden backup --now --product sechura` to
   make a pair and `foxden backup --verify --product sechura` to test it.
   For a manually staged deployment, run `bash deploy/backup.sh` and
   `bash deploy/restore-verify.sh --local` from the installation directory.
   Run the verifier with `--offsite` to test the remote copy.
3. Keep the database dump and local file tar from the same run together.
   The verifier restores the database into disposable PostgreSQL and checks
   the matching archive. Also test a representative record and attachment
   on an isolated recovery installation. Back up Library and its file store
   separately if linked.

### Restore a backup

Put the original `APP_SECRET` and backup passphrase in place. Confirm the
target, available space, intended recovery point and matching pair. Verify
the chosen dump and inspect the plan. Replace `STAMP` with the backup's
actual timestamp.

```bash
dump=backups/sechura-STAMP.dump.gpg
bash deploy/restore-verify.sh "$dump" &&
  bash deploy/restore.sh "$dump" --dry-run
```

**A live restore replaces the database and local files.** Once authorised
and ready for downtime, run `bash deploy/restore.sh "$dump"`. The script
stops writers, saves a copy of the current data, replaces both parts and
runs migrations. If it fails after replacement starts, keep traffic off
and inspect its logs and the pre-restore pair before continuing. Check the
health endpoint, sign-in, representative records, attachments, worker and
renderer before reopening access. On a domain move also update Admin's
Sechura address, provider callbacks, inbound webhooks, mail routes and
portal DNS.

### Rotate the app secret

Back up first. Stop the app and worker while keeping PostgreSQL running.
Provide the old and new values securely in the operator environment as
`OLD_APP_SECRET` and `APP_SECRET`, then run the rotation once.

```bash
docker compose run --rm --no-deps -T -e OLD_APP_SECRET -e APP_SECRET app npm run rotate-app-secret
```

After success, persist the new secret for the app and worker and recreate
them. Keep the old secret protected for restoring backups made before
rotation. Recheck stored connections and password-protected links.

## Update and diagnose

`GET /api/health` reports the current build. On a connected
installation use **Admin → Server → Products**. On an independent
installation a manager can use **Settings → Server → Updates** when
the box updater is configured. The CLI equivalent is
`foxden update --product sechura --dry-run` to preview, followed by
`foxden update --product sechura` to apply after review.

A new major version of PostgreSQL never arrives with an update. The deploy
and the CLI refuse one until the data has moved. Preview the move with
`foxden db upgrade --product sechura` and run it with `--apply`. Sechura is
down while it runs. The old data volume stays as the way back.

Check the latest backup first. The updater pauses writes, drains active
work and snapshots the database. It checks the new build and rolls the
build and database back on a failed health check. That snapshot covers
the database only. After an update confirm the reported version, open a
board and test an export.

| Symptom | First check |
|---|---|
| App never starts | Check `docker compose ps -a` and `docker compose logs --tail 100 migrate`. Correct missing settings or role credentials before restarting. |
| Sign-in returns to the wrong host | Match `BASE_URL`, forwarded host, provider callback and Admin's `SECHURA_ORIGIN`. Check the product grant. |
| Imports, exports or reminders stall | Inspect `docker compose logs --tail 100 worker` and database connectivity. For PDFs also check `renderer`. |
| A portal record is missing | Check the account, board exposure and rebuilding status in the [portal guide](client-portal.md). |
| A file cannot be opened | Check the Library origin and matching secrets, then the original local volume. A failed Library request does not trigger a local fallback. |
