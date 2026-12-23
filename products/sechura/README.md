# Sechura Work

Sechura organises work on boards. A team can take a request through a form,
assign a job, schedule it against other work and ask the customer to approve
the result. The job keeps its files, conversation, deadlines and history
together. A client sees only what the team shares with their account.

- [Start a board and work through a job](docs/getting-started.md)
- [Set up the client portal](docs/client-portal.md)
- [Run, connect, update and recover an installation](docs/operations.md)
- [Use the REST API or connect an assistant through Foxden](docs/mcp-server.md)
- [Develop and test Sechura](CONTRIBUTING.md)

The pages customers read are on docs.codefox.ai:
[Sechura](https://docs.codefox.ai/apps/sechura/),
[Get started](https://docs.codefox.ai/apps/sechura/get-started),
[Set up Sechura for your team](https://docs.codefox.ai/apps/sechura/set-up-for-your-team),
[Running Sechura](https://docs.codefox.ai/self-host/running-sechura) and
[Sechura's agent tools and API](https://docs.codefox.ai/connect/sechura-agent-tools).

## Choose how to start

If your organisation already runs Sechura, open the work app and sign in
with the method your team uses. If you have a customer invitation, follow
its link to `/portal`. Staff and customers sign in separately.

For a new installation, decide who manages access and where files belong.
The app can run independently. Foxden Admin can provide staff sign-in, company
and people profiles, access management, the Foxden MCP gateway and optional
AI. Linking Vulpes Library for files is a separate choice. See the
[operator guide](docs/operations.md) for what enables each connection.

## Try it from source

This trial uses the suite checkout, Bash, Docker with Compose, rsync and
OpenSSL. Use a clean shell without deployment settings. Start in
the Sechura product directory. Keep the new directory and its private `.env` for
subsequent starts. Docker needs real copies of the shared packages and renderer
in the build context.

```bash
context="$(mktemp -d "$HOME/sechura-build.XXXXXXXX")" &&
  rsync -aL --exclude node_modules --exclude .next --exclude data --exclude '.env*' \
    ./ "$context/" &&
  cd "$context" &&
  secret="$(openssl rand -hex 32)" &&
  (umask 077 && printf 'APP_SECRET=%s\n' "$secret" > .env) &&
  unset secret &&
  docker compose up --build -d
docker compose ps -a
```

Expect `migrate` to exit successfully and `db`, `app`, `worker` and `renderer`
to stay up. The stack uses PostgreSQL 19 and local file storage. The app
binds to loopback on port 3000 by default. Keep the trial private. The
database has development passwords and the app expects the browser origin
set in `compose.yaml`. For access from another machine use the deployment
configuration with the correct HTTPS origin.

On an empty database, replace the example values below with your workspace,
email, name and time zone. Use a recovery password of 12 to 256 characters.

```bash
docker compose exec app npm run provision-workspace -- "Acme" ada@acme.example "Ada Morgan" Europe/London
read -rs -p "Recovery password " PASSWORD
printf '%s' "$PASSWORD" | docker compose exec -T app npm run set-break-glass -- ada@acme.example
unset PASSWORD
```

Open `/login` at the app's configured origin and choose **Sign in with a
recovery password**. [Make a private board](docs/getting-started.md) and
assign yourself a job. Open **Home** to check it appeared. Email delivery
is off in this trial. Stop with `docker compose stop` and resume in the same
directory with `docker compose up -d`. Keep both data volumes.

## Configuration

The app reads these settings through [its environment schema](lib/config/env.ts)
and the shared file store. The [deployment template](.env.prod.example) also
covers Compose, the updater, worker concurrency and backup settings. The
[trial stack](compose.yaml) passes only a subset to its containers.

| Variable | What it does |
|---|---|
| `DATABASE_URL` | Postgres connection string. The app and worker connect as `wl_app`, which owns nothing and works under row-level security. The migration runner bootstraps the roles and migrates as `wl_owner` (`lib/db/roles.sql`). |
| `PORTAL_DATABASE_URL` | The client portal's own pool, as `wl_portal`, which reads the portal projection and nothing else. Unset, the portal refuses to serve. It never falls back to `DATABASE_URL`. |
| `APP_SECRET` | At least 32 characters. The keys that sign links and cursors, and that encrypt the secrets the app stores, are derived from it. |
| `BASE_URL` | The address people use, for links in email and sign-in redirects. |
| `ORG_NAME` | The organisation's name. |
| `STORAGE_DIR` | Standalone files and legacy reads during migration. Default `./data`. |
| `LIBRARY_ORIGIN`, `LIBRARY_FILES_SECRET` | Library address and shared file secret. When linked, the app and worker write new files to Library. Only a missing object falls back to local storage. With Foxden Admin connected too, a record's Pages part shows Library pages from this address, each as the person looking may read it there. |
| `PULSE_ORIGIN`, `PULSE_BUG_INTAKE_SECRET` | The app forwards bug reports to Pulse when the origin and matching intake secret are configured. The deployment gives the secret to the app only. |
| `SECHURA_FENNEC_SECRET` | The secret shared with Fennec (32+ characters, the same value on both). With it and Fennec's address (`FENNEC_ORIGIN`, which can come from `CODEFOX_APEX`), a client account can be linked to a company in Fennec, and Fennec shows that client's open work. Unset, the link is off. |
| `PAMPAS_SECHURA_SECRET` | The secret shared with Pampas (32+ characters, the same value on both). With it and Pampas's address (`PAMPAS_ORIGIN`, which can come from `CODEFOX_APEX`), a Pampas form can make records on a board, and the board shows the forms that feed it. Unset, the link is off. |
| `CULPEO_SECHURA_SECRET` | The secret shared with Culpeo (32+ characters, the same value on both). With it and Culpeo's address (`COMMUNICATIONS_ORIGIN`, which can come from `CODEFOX_APEX`), a support conversation becomes a record on a board, and Culpeo hears when it is finished. Unset, the link is off. |
| `ARCTIC_SECHURA_SECRET` | The secret shared with Arctic (32+ characters, the same value on both). With it and Arctic's address (`RECALL_ORIGIN`, which can come from `CODEFOX_APEX`), what a meeting agreed becomes records on a board, ticked off in the meeting when finished. Unset, the link is off. |
| `CORSAC_API_KEY` | Sechura's `csk_` key for Corsac, the same as Corsac's `SECHURA_SERVICE_KEY`. With it and Corsac's address (`CORSAC_ORIGIN`, which can come from `CODEFOX_APEX`), a person sends a document for signature from a record. Unset, nothing of it is drawn. |
| `EMAIL_BACKEND` | `smtp` or `none` (the default, which sends nothing). |
| `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY` | Optional browser notifications. Generate one pair with `node scripts/vapid-keys.mjs` and give the app and worker the same keys. Keep the private key secret. Leave both blank to turn push off. |
| `PUSH_VAPID_SUBJECT` | Contact address for the browser push service. Use a `mailto:` address or an HTTPS URL. Defaults to the HTTPS app address. |
| `SMTP_URL`, `EMAIL_FROM` | The SMTP server and sender, with `EMAIL_BACKEND=smtp`. |
| `RESEND_API_KEY` | Reserved by the shared mail configuration. Sechura only supports SMTP delivery. |
| `EMAIL_INTAKE` | `imap` (the default, with mailboxes set up in the app), `mailgun` or `off`. |
| `MAILGUN_WEBHOOK_SIGNING_KEY` | Mailgun's signing key, unless it is stored in the app. |
| `SECHURA_EGRESS_ALLOW`, `SECHURA_EGRESS_DENY` | Hosts outbound calls may reach although private or plain HTTP, and hosts never called. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in. Set both or neither. |
| `ALLOWED_EMAIL_DOMAINS` | Comma-separated domains whose people may join by signing in with Google or the emailed link. Unset or blank, nobody new joins that way, and SCIM adds nobody. Admin grants decide under central sign-in. |
| `CODEFOX_AUTH_ISSUER` | Foxden Admin's address. Set, staff sign in through Admin. The Google, Microsoft and OIDC buttons and the emailed staff link are off, and the break-glass password stays. Unset, the install signs people in on its own. When switching an existing install, [end prior staff sessions](docs/operations.md#change-staff-sign-in). |
| `CODEFOX_AUTH_ORIGIN`, `CODEFOX_AUTH_FEED_SECRET` | Admin's address and this product's feed secret there (32+ characters) enable the feed and signed invitations. The address can come from `CODEFOX_APEX`. |
| `PEOPLE_MANAGED_BY` | Set to `admin` for staff access managed in Foxden Admin. Requires central sign-in and an enforcing access feed. Leave blank for local management. |
| `ACCESS_ENFORCEMENT` | For revocations in Admin, `shadow` (the default) logs it, `enforce` turns the person away, `off` never asks. |
| `ADMIN_ORIGIN` | Where the MCP audit rail posts its rows and reads directives. Defaults to `CODEFOX_AUTH_ORIGIN`. With neither, or no feed secret, the rail only records. |
| `SEED_OWNER_EMAIL` | On an install with no workspace yet, the address whose first sign-in through Admin or Google sets it up as its first manager. |
| `PORTAL_CNAME_TARGET` | The name a custom portal domain's CNAME must point at to be verified. Defaults to the host in `BASE_URL`. TLS for a custom domain is your reverse proxy's. |
| `CODEFOX_OAUTH_RELAY` | Optional HTTPS relay origin for hosted Google sign-in. |
| `RENDERER_URL` | The document renderer’s internal URL, for the worker. |
| `SECHURA_FENCE_DIR` | The maintenance fence's shared directory, where an updater raises it. |
| `GIT_SHA` | The commit the image was built from. `/api/health` and `/api/healthz` report it. |

## Further reading

- [Who can see your presence](docs/presence.md)
- [Security and vulnerability reporting](SECURITY.md)

Copyright Codefox L.L.C-FZ. See the [Apache License 2.0](LICENSE),
[third-party licences](docs/licences.md) and [trademark policy](TRADEMARKS.md).
