---
title: Running Sechura
type: concept
order: 177
who: Operator
mode: both
keywords: work boards, projects, client portal, worker, renderer
---

# Running Sechura

This page covers what is specific to running Sechura, the app for projects and work boards, on your server: its
services, its own database, its mail in and out, browser notifications, its data and backups, and its links to the
other apps.

## Where it runs

| What | Where |
|---|---|
| Folder | `/opt/sechura` |
| Address | `work.<your-domain>` |
| On the server | `127.0.0.1:3443` (`SECHURA_PORT`) |
| Services | `app`, `worker` (imports, exports, notifications, automations and documents), `renderer` (draws PDFs), `db`, and `migrate`, which runs once at each start and exits |
| Health | `/api/health`, with the build it runs. `/api/healthz` answers the same. |
| Smallest server on its own | 2 vCPU, 5 GB RAM, 30 GB free under `/opt` |
| Beside other apps | it adds 1 vCPU, 2.5 GB RAM and 12 GB of disk |

Run one `app`: rate limits, live updates and who else is on a board are kept in its memory. You can run more than one
`worker`. The `renderer` sits on a network of its own that only the `worker` joins, with no way out to the internet.

## Its database

Sechura always runs its own Postgres 19, and never uses the server's shared one. It works in five roles, so the running
app cannot reach past what a person may see:

| Role | What it does |
|---|---|
| `sechura` | The superuser: migrations, backups and the snapshot before an update. |
| `wl_owner` | Owns the tables. |
| `wl_ddl` | Makes and changes the table each kind of record has. |
| `wl_app` | The `app` and the `worker`, under row-level security. |
| `wl_portal` | The client portal, which reads only the copy made for clients. |

`migrate` sets the passwords of `wl_app` and `wl_portal` each time it runs. To change one, put a new value in
`WL_APP_PASSWORD` or `WL_PORTAL_PASSWORD` and run `foxden restart --product sechura`.

An update never moves Sechura to a new major version of Postgres. Preview that move with
`foxden db upgrade --product sechura`, then run it with `--apply`. Sechura is down while it runs, and the old data stays
as the way back.

## Its settings

The installer writes the secrets, the database passwords and the address, and asks for your organisation's name. The
settings you may set yourself in its `.env`:

| Setting | What it is for |
|---|---|
| `EMAIL_BACKEND`, `SMTP_URL`, `EMAIL_FROM` | Mail out. See [Mail out](#mail-out). |
| `EMAIL_INTAKE`, `MAILGUN_WEBHOOK_SIGNING_KEY` | Mail in. See [Mail in](#mail-in). |
| `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY`, `PUSH_VAPID_SUBJECT` | Browser notifications. See [Browser notifications](#browser-notifications). |
| `PORTAL_CNAME_TARGET` | The name a client portal's own domain must point at. Default: the host in `BASE_URL`. |
| `SECHURA_EGRESS_ALLOW` | Hosts that webhooks and mailboxes may reach on a private network or over plain HTTP. Default: none. |
| `SECHURA_EGRESS_DENY` | Hosts that webhooks and mailboxes never reach. |
| `SECHURA_COMPUTE_CONCURRENCY` | How many jobs for calculated columns each `worker` runs at once, 1 to 16. Default: 2. |
| `SECHURA_AI_CONCURRENCY` | How many AI jobs each `worker` runs at once, 1 to 16. Default: 2. |
| `ALLOWED_EMAIL_DOMAINS` | On its own, the email domains whose people may join by Google, an emailed link or your company directory. Blank lets nobody new in that way. |

Run `foxden restart --product sechura` after a change.

## Mail out

A new install sends no mail: no sign-in links, client invitations, notifications or digests. Sechura sends through your
own mail server only. It refuses `resend` as its `EMAIL_BACKEND`, so the sender and key you save for the other apps do not
reach it. Set all three:

```bash
printf '%s' 'smtp://user:password@mail.example.com:587' | foxden config set SMTP_URL --stdin --product sechura
foxden config set EMAIL_FROM 'Sechura <work@example.com>' --product sechura
foxden config set EMAIL_BACKEND smtp --product sechura
foxden restart --product sechura
```

## Mail in

An email can start an automation, for example one that makes a record. `EMAIL_INTAKE` says how mail arrives:

- **`imap`** (the default): Sechura reads mailboxes a manager adds under **Settings** › **Mail and webhooks**.
- **`mailgun`**: Mailgun posts each message to the address Sechura shows for that mailbox. Give Sechura Mailgun's
  signing key on the same page, or in `MAILGUN_WEBHOOK_SIGNING_KEY`. Without a key it takes nothing.
- **`off`**: no mail comes in.

## Browser notifications

Notifications on a phone or a computer are off until Sechura has a pair of keys. Make one, once:

```bash
cd /opt/sechura
docker compose exec app node scripts/vapid-keys.mjs
```

It prints `PUSH_VAPID_PUBLIC_KEY` and `PUSH_VAPID_PRIVATE_KEY`. Put both in `.env` and restart: Sechura does not start with
only one of them. `PUSH_VAPID_SUBJECT` is the contact the browser makers' push services see, a `mailto:` address or an
HTTPS address. Default: Sechura's own address. Each person then turns notifications on for each device under
**Settings** › **Security**.

A push carries no content through the push service: the device asks Sechura what to show. A locked screen can then show
a record's title and its board's name.

## A client portal on your own domain

The client portal is at `/portal` on Sechura's address. A manager can also give it a domain of its own under
**Settings** › **Client portal**. Two things there are yours to do:

1. Point the domain's CNAME at the name that page shows.
2. Add the domain to your reverse proxy, with a certificate. Foxden's own web entrance does not fetch one for it.

Sechura checks the CNAME again before it mails a link on that domain, and stops using a domain that no longer points at
it.

## Its data

- **Database**: boards, records, updates, history, automations and settings.
- **The data volume** (`sechura-data`): files, while Sechura is not linked to Vulpes.

Linked to Vulpes, new files are kept there and backed up with it. Files from before the link stay in the data volume, so
keep it.

## Back up and restore

The backup runs every night at 02:05. It writes two files with the same time in their names, the database and the files,
and both are needed to restore. It refuses to run without a passphrase file, so a copy that leaves the server is always
encrypted. Copies are kept for 14 days. See [Back up and restore](/self-host/backup).

`foxden backup --verify --product sechura` restores the newest pair into a throwaway database and checks it.

A restore keeps the server's `APP_SECRET`. The mailbox passwords, webhook keys and sign-in providers stored in Sechura
are sealed with it, so on a new server put the old one back in `/opt/sechura/.env` before you restore. A restore also
copies what is there first, as `sechura.pre-restore-` files in `backups/`.

## After a domain move

- With Admin, point Admin's address for Sechura at the new domain: Admin refuses every sign-in to Sechura until it moves.
- On its own, change the callback address at Google, Microsoft or your sign-in provider.
- Give each system that calls a Sechura webhook its new address, and change Mailgun's routes. Mailboxes read over IMAP
  reconnect by themselves.
- Point the CNAME of each client portal domain at the new name.

## Change the app secret

Sechura has no setting for an older secret. A command seals everything again under the new one. Back up first, then:

1. In `/opt/sechura`, stop the services that use it: `docker compose stop app worker`.
2. Put the current value in `OLD_APP_SECRET` and the new one in `APP_SECRET`, in your shell and not in a file.
3. Run
   `docker compose run --rm --no-deps -T -e OLD_APP_SECRET -e APP_SECRET app npm run rotate-app-secret`.
4. Put the new value in `.env` and run `docker compose up -d`.

Keep the old secret for the backups made before the change.

## Links to the other apps

Each link is a secret both ends hold, of at least 32 characters, written by **Connect the apps** on Admin's
**Server** › **Connections**, or by `foxden link set`:

| Link | Settings | What it carries |
|---|---|---|
| Sechura and Vulpes | `LIBRARY_FILES_SECRET` | Sechura's new files, kept in Vulpes, and a client's approvals and boards on the one page Vulpes keeps for them. |
| Sechura and Fennec | `SECHURA_FENNEC_SECRET` | A client account linked to its company in Fennec, that client's open work on the company's page, and the projects made from a won deal. |
| Pampas and Sechura | `PAMPAS_SECHURA_SECRET` | Form responses that make records on a board. |
| Culpeo and Sechura | `CULPEO_SECHURA_SECRET` | Support conversations that become records on a board, and the word back when one is finished. |
| Arctic and Sechura | `ARCTIC_SECHURA_SECRET` | Action items that become records on a board, and the tick back when one is finished. |
| Sechura and Corsac | `CORSAC_API_KEY`, which is Corsac's `SECHURA_SERVICE_KEY` | Documents sent for signature from a record. |

Each is off until both ends hold it. Your domain alone does not tell the other apps where Sechura is: its address is
written out as `SECHURA_ORIGIN` in Sechura and in each app that links to it.

## Sign-in, people and AI

- **With Admin**, people sign in to Sechura through Admin; grant Sechura in Admin first, or every sign-in is refused.
  Google, emailed links, sign-in providers and the company directory in Sechura are off. A manager's recovery password still
  works. The first person to sign in through Admin sets up the workspace,
  and the address you gave the installer (`SEED_OWNER_EMAIL`) manages it, whoever comes first.
- **Access taken away in Admin** is only logged until you set `ACCESS_ENFORCEMENT=enforce`. Set
  `PEOPLE_MANAGED_BY=admin` only together with it: Sechura does not start otherwise.
- **On its own**, people sign in with Google (`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, with the callback
  `https://work.<your-domain>/api/auth/google/callback`), with an emailed link once mail out is set up, or with Microsoft
  Entra or another OpenID Connect provider a manager adds under **Settings** › **Sign-in**.
- **On its own without Google**, make the first manager from `/opt/sechura`. The second command reads a recovery password of
  12 to 256 characters, which works at `/login` under **Sign in with a recovery password**:

  ```bash
  docker compose exec app npm run provision-workspace -- "Acme" ada@acme.example "Ada Morgan" Europe/London
  read -rs -p "Recovery password " PASSWORD
  printf '%s' "$PASSWORD" | docker compose exec -T app npm run set-break-glass -- ada@acme.example
  unset PASSWORD
  ```

- **AI** goes through Admin's AI gateway and is off until a manager switches it on under **Settings** › **Workspace**.
  That page says where the data goes. Without Admin, boards, automations and the portal work and AI stays off.

## Updates

With Admin, update Sechura from **Server** › **Products**. On its own, a manager can use **Settings** › **Updates**, or
you can run `foxden update --product sechura`. An update stops new work, lets running jobs finish, takes a snapshot of the
database, and puts the old build and database back if the new one is not healthy.

## When something is wrong

Run these in `/opt/sechura`.

| What you see | What to check |
|---|---|
| Sechura does not start | `docker compose ps -a`, then `docker compose logs --tail 100 migrate`. `app` and `worker` wait for `migrate` to finish well. |
| Imports, exports, notices or automations stop | `docker compose logs --tail 100 worker`. For PDFs, read `renderer` too. |
| Sign-in goes to the wrong address | `BASE_URL`, and Admin's address for Sechura, must be the address people open. |
| The client portal does not open | It is off until a manager turns it on under **Settings** › **Client portal**. |
| A file does not open | The link to Vulpes, then the data volume for a file from before the link. |

## Related pages

- [Set up Sechura for your team](/apps/sechura/set-up-for-your-team)
- [Sechura's agent tools and API](/connect/sechura-agent-tools)
- [Back up and restore](/self-host/backup)
- [Troubleshoot](/self-host/troubleshoot)
