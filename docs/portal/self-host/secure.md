---
title: Keys, secrets and access
type: concept
order: 80
who: Operator
mode: both
---

# Keys, secrets and access

This page explains the keys and secrets a Foxden install creates, which ones you must never lose or change, and how
the server is reached: certificates, the firewall, the control service and the console.

## What the install creates

| Where | What | Readable by |
|---|---|---|
| `.env` in each app's folder (for Fennec, `/opt/codefox-crm/.env`) | Each app's settings, with the secrets the installer made: `APP_SECRET` (or Arctic's `AUTH_SECRET`), the database passwords, the updater's secret, the setup token, and in Admin one feed secret per app. | root only |
| `/etc/foxden/<app>-backup.pass` | The passphrase that encrypts that app's backups: `fennec-backup.pass`, `arctic-backup.pass`, `corsac-backup.pass`, `pampas-backup.pass`, `communications-backup.pass` for Culpeo, `cape-backup.pass`, `library-backup.pass`, `growth-backup.pass` for Swift, `sechura-backup.pass`, and `management-backup.pass` for Admin. The hand-over screen names each file. | root only |
| `/etc/foxden/box.key` | The box key: every secret that links two apps (Arctic to Fennec, Fennec to Corsac, and the others) is worked out from it. The feed secrets between Admin and each app are not: they are random, and written into both `.env` files. | root only |
| `/etc/foxden/suite.env` | The settings every app shares, typed once: the Google and Microsoft clients, the Resend key and sender, the AI key. | root only |
| `/root/.config/rclone/rclone.conf` | The key to your off-site backup bucket, once you set one. | root only |
| `/etc/foxden/control.key` | Only on a server where you ran `foxden console on` to run the control service on the host yourself: the key Admin signs its requests with. By default there is no such file: Admin and the control service both work the key out from Admin's `APP_SECRET`, so it needs no copy of its own. | root only |

The hand-over screen at the end of the install lists the secrets and passphrase files under **These cannot be
recovered if the box is lost. Escrow them today**. Copy them off the server the same day, into a password manager or
another safe place. None of them is in any backup. See [Back up and restore](/self-host/backup).

## What you must never lose or change

- **The backup passphrase files.** They are the only key to the backups. A new passphrase does not open old backups.
- **Admin's `APP_SECRET`.** It protects Admin's signing keys. With a different one, Admin's keys cannot be opened,
  and no app can trust what Admin signs. The control service's key is also made from it.
- **Corsac's `APP_SECRET`.** It protects the key that seals documents. With a different one, that key cannot be
  opened, and documents already sealed cannot be signed again.
- **Fennec's `APP_SECRET`.** Google and Microsoft connections, assistant keys, unsubscribe links already mailed, and
  partner portal invitations and intake links depend on it. A new one also signs everybody out.
- **Cape's `APP_SECRET`.** It protects stored documents and the phone account saved in Cape.
- **Swift's `APP_SECRET`.** Every unsubscribe, preferences and tracked link already sent is signed under it. To change it, see [Running Swift](/self-host/running-swift).
- **Sechura's `APP_SECRET`.** It encrypts the credentials saved in Sechura, and signs its links. To change it, see [Running Sechura](/self-host/running-sechura).
- **Arctic's `AUTH_SECRET`** (or `CALENDAR_TOKEN_KEY`, when you set one). It encrypts every transcript and calendar
  connection. With a different one, the transcripts cannot be read.

The installer never makes a secret again once it exists: running `foxden init` again on an installed server keeps
every secret in `.env`. `foxden config` refuses to change a secret the installer made, and Admin never changes one.

## Certificates

By default, Caddy gets a certificate from Let's Encrypt for each app's address as soon as it starts with that
address, with your email as the contact. It renews them by itself. Ports 80 and 443 must be reachable from the internet for this.

For a server reachable only on an office network or a VPN, `foxden init --tls-mode internal` makes Caddy use its own
certificate authority instead. The mode is chosen at install and cannot be switched later. Arctic on its own cannot
use it; install it with Admin (`--products arctic,admin`) instead.

Every browser that opens the apps must trust that authority's root certificate. Print it on the server with
`docker compose -f /opt/foxden/ingress/docker-compose.yml exec caddy cat /data/caddy/pki/authorities/local/root.crt`
and install it on each computer that opens the apps.

The apps call each other over https too, so they must trust it as well, or sign-in through Admin fails. `foxden init`
sets that up: it copies the root to `/etc/foxden/internal-root.crt` and writes a `compose.override.yaml` in each app's
folder that mounts it, points Node at it (`NODE_EXTRA_CA_CERTS`) and maps each app's address to the server, then
recreates the apps. Running `foxden init` again to add an app rewrites those files, so every app can reach the new
one. `foxden restart` and `foxden update` read the file, so the trust stays. A `compose.override.yaml` you wrote
yourself is left alone; it then needs the same lines for each service that calls another app, for example Fennec's:

```yaml
services:
  app:
    extra_hosts: ["admin.example.com:host-gateway", "crm.example.com:host-gateway"]
    environment: { NODE_EXTRA_CA_CERTS: /etc/foxden/internal-root.crt }
    volumes: ["/etc/foxden/internal-root.crt:/etc/foxden/internal-root.crt:ro"]
```

If you run Fennec's worker apart (`WORKER_IN_APP=0`), give `worker` the same `environment` and `volumes` lines. It
shares the app container's network, so it uses the app's `extra_hosts` and lists none of its own. Then run
`foxden restart --product fennec`.

## Firewall and network

- The installer turns on the `ufw` firewall: it denies everything coming in except SSH, 80 and 443. It keeps the
  rules already on the server; `--reset-firewall` deletes them first. It refuses to turn the firewall on when it
  cannot tell which port SSH uses, rather than lock you out.
- The apps listen only on `127.0.0.1`. Caddy is the only thing that answers from outside.
- A cloud provider's firewall in front of the server must also allow 80 and 443.

What leaves the server: downloads of app images from `ghcr.io`, a question to the registry whether a newer build
exists (when someone looks at an app's updates, and once an hour per app with automatic updates on; set
`UPDATER_CHECK=0` in an app's settings to stop it), Let's Encrypt, Corsac's requests to a timestamp authority for each
seal and for the audit record at each final event (never for test documents), and the services you connect yourself
(Resend, Google, Microsoft, your AI provider, your backup bucket).

## The console and the control service

The buttons on Foxden Admin's **Server** pages are the Owner's. They change the server through the control service: a
small service that Admin's stack runs, which accepts only signed requests over a socket on the server
(`/run/foxden/control.sock`) and runs `foxden` commands from a fixed list. It runs as root on the server by design.
Every change it is asked for is written to `/var/log/foxden/control.jsonl`.

This means that whoever can act as the Owner in Admin can change the server's settings, update and restart apps, add
apps, run backups and set where off-site copies go. They cannot restore a backup, read a secret, or change a database
password, a session secret, the updater, the box key, where images come from, which build runs, or the backup
passphrase. Protect the Owner's sign-in accordingly. See
[Sign-in](/run-your-company/sign-in).

To turn the control service off, set `FOXDEN_CONTROL=off` in Admin's settings and restart Admin:

```bash
foxden config set FOXDEN_CONTROL off --product admin
foxden restart --product admin
```

Admin's **Server** pages lose their buttons, and you change the server with the CLI only.

## The setup link

The link on the hand-over screen signs the first Owner in to Admin without a password. Keep it private. It stops
working once someone has signed in another way (an email link, Google or Microsoft), for as long as that way stays
set up. `foxden console link` prints it again.

## Sign-in to the server

`foxden` reaches the server over SSH with a key, as root or a user with passwordless sudo. Keep that key as safe as
the server: it can do everything the server can.
