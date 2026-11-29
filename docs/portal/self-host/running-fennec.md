---
title: Running Fennec
type: concept
order: 110
who: Operator
mode: both
---

# Running Fennec

This page covers what is specific to running Fennec, the CRM, on your server: its parts, its data, and what to watch.

## Where it runs

| What | Where |
|---|---|
| Folder | `/opt/codefox-crm` |
| Address | `crm.<your-domain>` |
| On the server | `127.0.0.1:3010` (the app) and `127.0.0.1:3011` (its assistant tools, reached at `crm.<your-domain>/mcp`) |
| Services | `app`, `worker`, `mcp`, `acquisition-worker`, `db`, `migrate`, `updater` |
| Smallest size | See [Server sizes](/reference/sizing) |
| Settings | [Fennec settings](/reference/settings/fennec) |

## Its data

- **Database**: contacts, companies, deals and everything else in the CRM.
- **Uploaded files** (`proposals-data`): proposals, partner agreements and the documents written for a client, while
  Fennec runs without Vulpes. The database holds only their names, so a backup of the database alone would point at
  files that are not there. Once Fennec and Vulpes are linked, new files are stored in Vulpes and backed up with it;
  files written before the link stay on this volume.
- **The acquisition queue** (`acquisition-spool`): work in progress for the campaigns worker. It is rebuilt from the
  database and is not backed up.

The nightly backup at 01:15 holds the database and the uploaded files, as two encrypted files with the same time
in their names. See [Back up and restore](/self-host/backup).

## The secret that must not change

Fennec's `APP_SECRET` protects every stored Google and Microsoft 365 connection, every assistant key and connector,
staff sessions and invitations, partner portal sessions and invitations, partner intake links, and the unsubscribe
links in emails already sent. With a different one they all stop working, and everyone is signed out. Keep a copy off the server, and on a new
server put it back before you restore Fennec.

## Google, Microsoft and email

- Fennec uses the server's Google client for Google sign-in and for each person's Gmail and Calendar, and the
  Microsoft client for Microsoft 365 sign-in, mail and calendar. Both are set once for the whole server, in Admin on
  **Server** › **Connections** (Admin's page, not the **Server** group in Fennec's own settings); until then, Gmail,
  Calendar and Google sign-in are off. Without Admin, set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, or
  `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` and `ENTRA_ALLOWED_TENANTS`, with `foxden suite set`; see
  [Change what every app shares](/self-host/configure#change-what-every-app-shares).
- Fennec sends through Resend, or through your own mail server with `SMTP_URL`. See
  [Set up outgoing email](/self-host/email).
- Without Admin, Fennec signs people in by itself: with Google or Microsoft when their client is set. With neither,
  the hand-over screen says where to find a one-time setup link that makes the first account.

## Quote PDFs

A quote's **Download PDF** button appears only where Fennec runs its own PDF renderer, and the install does not turn
it on. People can still print a quote from their browser.

## Acquisition (off on a new install)

**Acquisition** finds companies that are hiring for roles your offer fits, from public LinkedIn job posts, and
scores them as prospects for campaigns. A new install has it switched off (`DISABLED_MODULES` is `acquisition`), so
it is not in Fennec's menu or search and its address answers "Not found". Everything else in Fennec works without it.

It is off for two reasons. Its `acquisition-worker` service collects those job posts automatically, and LinkedIn's
terms do not allow automated collection, so whether you may run it is a judgement for your company and where it
works. And its scoring starts from one sales team's ideal customer, which you would tune before relying on it.

While it is off the `acquisition-worker` service still runs but does nothing: it checks once an hour and logs that the
module is off.

To switch it on, once you have decided you may:

- **In Admin:** **Server** › **Products** › **Fennec**, clear `DISABLED_MODULES`, then **Restart to apply**.
- **With the CLI:** `foxden config unset DISABLED_MODULES --product fennec`, then `foxden restart --product fennec`.

**Acquisition** then appears in Fennec's menu. To switch it off again, set `DISABLED_MODULES` back to `acquisition`;
its scans stop, and the prospects already found stay until its retention purge removes them.

## Call with Cape

**Call with Cape** makes Cape this instance's dialler: every call button starts a call there, and Cape's calls move
leads. It needs Fennec and Cape linked. It is a switch in Admin, on **Server** › **Products** › **Fennec**; it sets
`CAPE_DIAL` to `1` (`on` and `true` also read as on). Left off, Cape's calls are logged beside CloudTalk's and the
buttons stay CloudTalk's.

## Who manages Fennec's people

With Admin on the server, Admin decides who can use Fennec and at which level. A Fennec installed before Admin keeps
its own **People** page until you hand its people to Admin. See
[Connect an app to Admin](/self-host/configure#connect-an-app-to-admin).

## Links to other apps

Arctic, Corsac, Pampas, Cape and Culpeo each link to Fennec, and Fennec links to Corsac and Vulpes. The installer
wires each link that has both apps on the server; `foxden link` shows them.
