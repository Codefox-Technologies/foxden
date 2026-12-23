---
title: Install Foxden
type: task
order: 20
who: Operator
mode: both
---

# Install Foxden

This page takes you from an empty Linux server to your first sign-in as the Owner, with the `foxden` command-line
tool.

## Before you start

- A server that meets [Plan your server](/self-host/plan), with its public IP address.
- A domain you control, and an `A` record for `*.your-domain` pointing at the server. For Arctic on its own, a record
  for the one name it will use.
- An email address you read. You become the Owner, and it is the contact for the certificates.
- Optional, and fine to add later in Admin: a Resend account for email, a Google or Microsoft client for sign-in, and
  an AI provider key.

## Get the foxden tool

Install it on the computer you work from (Linux or macOS, Intel or ARM; on Windows, inside WSL), or on the server
itself.

1. Run the installer:

   ```bash
   curl -fsSL https://admin.codefox.ai/cli | bash
   ```

   It downloads the newest release from the public Foxden repository on GitHub, with no sign-in, checks its SHA-256 checksum (and its signature when `cosign` is installed),
   prints the checked digest, and puts `foxden` in `/usr/local/bin`. It asks for your password when that folder
   needs `sudo`. It does not start an install.
2. Check it: `foxden --version`.

To read the installer before you run it, download it with `curl -fsSL https://admin.codefox.ai/cli -o install.sh`,
read it, then run `bash install.sh`.

## Point foxden at the server

Pick one way.

- **From your computer.** Run `foxden connect root@203.0.113.7`, with your server's user and address. The first time,
  `foxden` shows the server's SSH fingerprint and asks you to trust it. The user must be root or have passwordless
  sudo, and SSH must use a key. Every server command after this runs on that server over SSH.
- **On the server.** Sign in to the server over SSH as yourself and run the commands there. You do not need to be
  root: when a step needs root, `foxden` says which one and asks for your sudo password. When you run `foxden init`,
  it asks **This looks like a server (...). Install here?** Answer yes. If it does not ask and says no server is
  connected, run it as `FOXDEN_LOCAL=1 foxden init`.

## Install

1. Run `foxden init`.
2. At **Which products go on this box?**, select each app you want with the space bar. Each row says whether it
   fits on this server by itself, and the bars under the list show what the apps you picked need together. Admin is added for you
   when you pick two or more, or one app other than Arctic when the server has room for both. When it does not, the
   line under the bars says the app goes on alone.
3. Press Enter.

   `foxden` checks the server before it asks anything else: root access, the operating system, the processor, that
   ports 80 and 443 are free, the size, that `ghcr.io` can be reached, and the Docker version. A server that fails a
   check costs you no more answers; the message says what to fix. See [Fix server problems](/self-host/troubleshoot).
4. Type your domain alone at **Your domain**, for example `example.com`, not `admin.example.com`. Foxden runs on your
   own domain, and each app gets its own name under it. For Arctic on its own, the question is **Web address for it**:
   type the one name it uses, such as `meet.example.com`.

   Where Codefox is giving out free addresses when you install, a question comes first: **Which web address should it
   have?**, with **A free address from Codefox** or **My own domain**. Choose your own domain: a free address ends in
   `hosted.codefox.ai` and cannot send email.

   If the DNS record is missing, `foxden` shows the exact record to make and asks **DNS is not ready. What now?**:
   **wait** (it checks every 10 seconds for up to 10 minutes), **continue anyway**, or **quit**. Your answers so far
   are kept when you quit or press Ctrl-C while it waits. Once the record is live, run `foxden init --resume`: it
   starts again at the DNS check.
5. Type your email address. It becomes the Owner's address and the certificate contact. With Admin, the apps
   show your email's domain as the company's name until you set the name in Admin.
6. Answer the question that starts **Add ... now? Not needed to start**. Answer no to install now and set these up
   later in Admin. Answer yes to give them now: how people sign in (email link, Google, Microsoft, or decide later in
   Admin), the Resend sender and key, the Google or Microsoft client, the AI key, the registry login, and an off-site
   backup destination. Secrets are typed at a hidden prompt. The registry login is only for private images: the
   public app images are pulled without signing in, so leave it out.
7. Read the plan `foxden` shows. Nothing has been written yet.
8. Answer yes at **Apply this plan to ...?**

   `foxden` then works through the plan and shows each step: the firewall (it allows SSH, 80 and 443, and refuses
   rather than lock you out when it cannot tell your SSH port), system packages, Docker when it is missing, log size
   limits, each app's files and `.env` with its secrets made fresh, nightly backups with their passphrase file, the
   images, the databases, each app started and checked, then the shared web server and the links between apps. The
   first install takes several minutes, most of it downloading images. A new install starts with automatic updates on
   for each app except Arctic and Cape; see [Update and restart the apps](/self-host/update).

If a step fails, or you press Ctrl-C while it installs, run `foxden init --resume` once the cause is fixed. It keeps
the steps already done and your answers, and the hand-over is the same as for an install that never stopped. Its
progress file never holds a secret, so for secrets:

- The ones `foxden` made, such as database passwords, are in each app's settings already and are kept.
- The email service key you gave is read back from Admin's settings once the step that writes them has run, and the
  registry login is found again on the server.
- Any other secret you typed, such as a Google client secret, is asked again. In a script, pass it again as a flag.

## Read the hand-over screen

When the install finishes, `foxden` prints what you need next. Keep a copy of it.

- **Open this link to finish setting up:** a link into Admin. Keep it private: it works until someone has signed in
  another way, for as long as that way stays set up. `foxden console link` prints it again.
- Each app's address, and whether it answered over HTTPS. A certificate usually arrives within a minute of the
  install; reload once before you worry.
- **These cannot be recovered if the box is lost. Escrow them today:** the secrets in each app's `.env` and each
  backup passphrase file. Copy them into your password manager now. See
  [Keys, secrets and access](/self-host/secure).
- **Backups:** when each app is backed up each night, and whether an off-site copy is set up.
- **Mail is off:** the apps that will not send email until you set it up. See
  [Set up outgoing email](/self-host/email).
- **Updates:** which apps update themselves.

## Sign in for the first time

1. Open the setup link from the hand-over screen. It signs you in to Admin as the Owner.
2. Carry on with [your first day as Owner](/get-started/first-day): name the company, set up sign-in for your people
   and give them access.

An app installed without Admin, and without a Google or Microsoft client, gets its own setup link instead, which
creates that app's first account: Arctic, Corsac, Pampas, Cape, Vulpes and Swift print it, and for Fennec the screen
says where to find it. See the app's page under
[Self-host](/self-host/).
Sechura has no setup link: [Running Sechura](/self-host/running-sechura) says how its first account is made.

## Add an app later

**In Admin:**

1. Open **Server** › **Products**.
2. Select **Add a product**. Apps the server has no room for are listed with the reason.
3. Select **Add** beside the app.
4. Select **Add** and the app's name, for example **Add Corsac**. The server installs it and connects it to Admin and
   the other apps. This takes a few minutes, and Admin restarts once on the way.
5. Give people access to it on **People**. Until you do, nobody can open it.

**With the CLI:** run `foxden init --products <app>`, for example `foxden init --products corsac`. With Admin on the
server, the new app is connected to it. The hand-over screen then says **Give the new products out**: give people
access on **People** in Admin.

## Install without questions

For a script, give every answer as a flag and add `--yes`:

```bash
foxden init --non-interactive --products fennec,corsac --domain example.com --admin-email you@example.com --yes
```

Without `--products`, a no-questions install installs Arctic alone. Run on the server itself, a no-questions install needs `FOXDEN_LOCAL=1`, because it never asks **Install here?**:
`FOXDEN_LOCAL=1 foxden init --non-interactive ...`. With nobody there to type a sudo password, the user it runs as
needs passwordless sudo (or is root). Once the apps are installed, later commands on that server find it without it.

To have a coding agent do it, see [Install with a coding agent](/self-host/with-an-agent): `foxden env` tells it what
each answer is, where it comes from and which ones it can leave blank, and writes the answers file.

Each question has a flag and a `FOXDEN_*` variable; a secret's flag names a file (`--resend-api-key-file`), never the
value. A missing answer is reported with the flag and variable for each. `foxden list <app>` prints the full line
for one app, and `--dry-run` shows the plan without changing anything. See
[foxden in scripts and agents](/connect/cli-scripting).

## There is no uninstall

`foxden` installs and adds apps, but has no command that removes one.
