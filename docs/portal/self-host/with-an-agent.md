---
title: Install with a coding agent
type: task
order: 25
who: Operator
mode: both
---

# Install with a coding agent

This page is for a coding agent (Claude Code, Codex, Cursor or any other) installing and running Foxden for a person,
and for the person who hands it the job. The agent can do the whole install. It asks the person only for what nobody
else can make, and most of that can be left blank and added later on Admin's console.

## What the agent needs from the person

Two things, at most:

- **Where to install**: a Linux server it can reach over SSH (`user@host`), or the server it is already on.
- **Their email address**, which makes them the Owner. The agent can often read it (`git config user.email`).

A domain is optional: without one, the install takes a free `<name>-xxxx.hosted.codefox.ai` address. Everything else
has a default, is made by `foxden`, or is a provider account (Google, Microsoft, Resend, an AI provider) that can be
added after the install.

No sign-in, account or install code is needed to get the tool or install the apps.

## Steps

1. Install the tool. It downloads the newest release from the public Foxden repository on GitHub and checks its
   checksum:

   ```bash
   curl -fsSL https://admin.codefox.ai/cli | bash
   ```

2. Ask `foxden` what the install takes. This runs anywhere and needs no server:

   ```bash
   foxden env --products admin,fennec --agent
   ```

   Every answer in the document says who supplies it, in `who`:

   | `who` | Meaning | What the agent does |
   |---|---|---|
   | `foxden` | `foxden` makes it: secrets, database passwords, addresses. | Never asks for it, never types it. |
   | `agent` | A choice with a default, or something on the machine. | Decides it, after the places in `lookFirst`. |
   | `person` | Only the person can make it, at a provider. | Leaves it blank unless the person wants it now; `url` and `steps` say how. |

   `required` marks the answers the install cannot go without. `blank` says what leaving one empty does.

3. Write the answers file, fill the empty required lines, and keep it private:

   ```bash
   foxden env --products admin,fennec --template --domain example.com > install.env
   chmod 600 install.env
   ```

   With `--domain`, the file also lists the redirect addresses to register at Google and Microsoft, for a person who
   sets up sign-in with either.

4. Point `foxden` at the server, then install:

   ```bash
   foxden connect user@host --agent
   foxden init --non-interactive --env-file install.env --agent
   ```

   On the server itself, run `FOXDEN_LOCAL=1 foxden init --non-interactive --env-file install.env --agent` instead.
   With nobody to type a sudo password, the user needs passwordless sudo (or is root).

5. Delete `install.env`. The install prints Admin's setup link: give it to the person. It signs them in as the Owner.

## After the install

- **One value**: `foxden env <KEY>`, such as `foxden env GOOGLE_CLIENT_ID`, explains any setting: who makes it, where
  it comes from, and what blank does.
- **Every setting on the server**: `foxden config list --product fennec --json`. Each key carries `settable`,
  `required`, its `shape` and the same `source`. Set one with `foxden config set`; a secret goes on stdin with
  `--stdin`, never on the command line.
- **Adding sign-in, email or AI later**: the Owner does it on Admin's **Server** › **Connections** and
  **Workspace** › **AI** pages, or the agent with `foxden suite set GOOGLE_CLIENT_ID --stdin` and `foxden email set`.
- **What to do next**: `foxden next --agent` names the one command to run now. `foxden checkup --agent` gives one
  verdict on the server.

## Rules the agent keeps

- Run every command with `--agent`. It prints one JSON document; branch on `ok`, and the first of `hints` is the
  command to run next.
- A change that needs confirming is refused with `needsConfirmation` and its plan. Pass `--yes` only once the person
  has agreed to that plan.
- Never ask the person for a value marked `who: foxden`, and never reuse an AI key found in the environment without
  asking: it bills their account.

For every flag, exit code and convention, see [Script the foxden command line](/connect/cli-scripting).
