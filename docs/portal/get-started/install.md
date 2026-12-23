---
title: Install Foxden on one server
type: quickstart
order: 20
who: Operator
mode: connected
---

# Install Foxden on one server

This page takes you from an empty Linux server to your first sign-in as the Owner, in the fewest steps. For every
choice the installer offers, and for installing from your own computer instead of on the server, read
[Install Foxden](/self-host/install).

## Before you start

- A 64-bit server (x86_64 or aarch64) running Ubuntu or Debian, that you can open a terminal on over SSH as root or as a user who can use `sudo`.
- Ports 80 and 443 free on the server and reachable from the internet.
- Enough processors, memory and disk for the apps you want. Apps on one server share part of it; [Server sizes](/reference/sizing)
  lists what each needs alone and beside others, and the installer checks the server before it installs anything.
- A domain you can add DNS records to, such as `yourcompany.com`. Each app gets its own name under it, such as
  `admin.yourcompany.com` and `crm.yourcompany.com`.
- An email address you read. It becomes the Owner's address.

## Install

1. On the server, download and install the `foxden` command:

   ```bash
   curl -fsSL https://admin.codefox.ai/cli | bash
   ```

   The script downloads the latest release from the public Foxden repository on GitHub with no sign-in, checks it
   against its published checksum (and its signature, when `cosign` is installed), and puts `foxden` in
   `/usr/local/bin`. It does not start an install.

2. Start the installer on this machine, as yourself:

   ```bash
   FOXDEN_LOCAL=1 foxden init
   ```

   `FOXDEN_LOCAL=1` tells `foxden` that this machine is the server. Over SSH, you can run `foxden init` alone: it
   asks whether to install here, and you answer yes. You do not need to become root first: installing needs root, so
   `foxden` says so and asks for your sudo password once (a server with passwordless sudo is not asked).

3. At **Which products go on this box?**, select the apps you want with the space bar, then press Enter. The bars
   under the list show how much of the server they use. When you pick two or more apps, the installer adds Foxden
   Admin to them. It does the same for one app other than Arctic when the server has room for both; when it does not,
   the line under the bars says the app goes on alone.

4. Type your domain alone, such as `yourcompany.com` and not `admin.yourcompany.com`, when the installer asks **Your
   domain**. Foxden runs on your own domain, and every app takes its name under it.

5. If your domain does not point at the server yet, the installer shows the record to create where you manage the
   domain: an `A` record with the server's address, such as one for `*.yourcompany.com`. Create it, then choose
   **wait**. The installer checks every 10 seconds for up to 10 minutes.

6. Type your email address. You become the Owner, and the address is the contact for the site's security
   certificates.

7. When the installer asks whether to add the optional settings now, answer no. You set sign-in, email and AI in
   Admin on your first day. The registry login is one of them: leave it out, because the app images are public and
   the server pulls them without signing in.

8. Read the plan, then answer yes at **Apply this plan to ...?**. The installer sets up the firewall, installs Docker
   when it is missing, installs the apps, gets their certificates, starts them and schedules their nightly backups.
   Each new app also starts with automatic updates on, except Arctic and Cape.

## Sign in as the Owner

When the installer finishes, it shows a hand-over screen.

1. Copy the link under **Open this link to finish setting up**. Keep it private: it signs in whoever opens it, until
   someone signs in another way, for as long as that way stays set up. If you lose it, `foxden console link` prints
   it again.
2. Copy the secrets and backup passphrase files listed under **These cannot be recovered if the box is lost.
   Escrow them today** to a safe place away from the server.
3. Open the link in your browser. Admin shows **Welcome to your Foxden**.
4. Select **Continue as** with your address. You are signed in as the Owner, and Admin opens on **Home**.

## If something is not right

- **A web address "did not answer over https"**: the certificate is not issued yet. Reload the address after a
  minute. If it stays red, check that the `*.yourcompany.com` record points at the server and that no firewall in
  front of the server blocks ports 80 and 443, then run `foxden doctor`.
- **The installer stops before installing**: it names the check that failed, such as a port already in use or a
  server too small for the apps you picked. Fix that and run `foxden init` again. If it stopped after you answered
  its questions, `foxden init --resume` carries on where it stopped.

More fixes are in [Troubleshoot your server](/self-host/troubleshoot).

## Next

[Set up your company on your first day](/get-started/first-day): name your company, choose how people sign in and
invite your team.
