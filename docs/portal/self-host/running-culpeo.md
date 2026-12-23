---
title: Running Culpeo
type: concept
order: 150
who: Operator
mode: connected
needs: Admin
---

# Running Culpeo

This page covers what is specific to running Culpeo, the support chat, on your server: its first account, its data,
its Slack connection, and what a restore changes.

## Where it runs

| What | Where |
|---|---|
| Folder | `/opt/communications` |
| Address | `agent.<your-domain>` |
| On the server | `127.0.0.1:3024` |
| Services | `app` (with the background jobs, AI assistance and the Slack and email sweeps, inside it), `db`, `migrate`, and `worker` only if you run the background jobs apart (`WORKER_IN_APP=0` and `worker` in `COMPOSE_PROFILES`) |
| Settings | [Culpeo settings](/reference/settings/culpeo) |

In `foxden` commands, name it `culpeo` or `communications`, for example `foxden status --product culpeo`.

## The first account

Install Culpeo with Foxden Admin. When you pick Culpeo alone in the `foxden init` wizard, the installer adds Admin
beside it when the server has room for both, so pick a server with room for both. People then sign in to Culpeo through
Admin, and the level each person has in Admin decides what they can do in Culpeo.

A Culpeo that runs with no Admin has a setup link instead. The installer prints it with a token it keeps as
`COMMUNICATIONS_SETUP_TOKEN`: whoever opens it makes the first account, which can manage Culpeo, and signs in. It opens
only while nobody has an account and Admin is not connected, and opens nothing once one exists.

The first person to sign in to Culpeo through Admin creates its first account. At that moment Culpeo sets each of its
inboxes to **Drafts replies for people**: a person can ask the AI for a suggested reply or a summary, and a person reads
and sends every reply. An inbox added later starts with AI off, and each channel's page changes it. AI runs
through Admin's AI gateway, so it needs a provider key there; see [AI](/run-your-company/ai).

## Its data

- **Database**: conversations, inboxes and settings, and the agent's knowledge sources with their original files.
- **Attachments**: files pasted into a conversation, in Culpeo's data folder (`culpeo-data`). On a server with
  Vulpes, the files Culpeo stores once it is linked to Vulpes are kept in Vulpes instead.

The nightly backup at 01:50 holds the database and the data folder. See [Back up and restore](/self-host/backup).

## Slack

An inbox can answer in Slack. Its tokens are entered on Culpeo's **Channels** page, and stored sealed under
Culpeo's `APP_SECRET`. The installer can also take the Slack bot
token, signing secret and app-level token; leave them blank to connect Slack in Culpeo later. The app-level
token is only for Socket Mode, when Slack cannot reach your server.

## Visitor checks

Culpeo can check new chat visitors with Cloudflare Turnstile. Set `COMMUNICATIONS_TURNSTILE_SITE_KEY` and
`COMMUNICATIONS_TURNSTILE_SECRET_KEY`, and add Culpeo's address to the widget in Cloudflare. While Culpeo's address
is missing from the widget, every new visitor is refused. Culpeo accepts a check only from its own host name (taken
from `BASE_URL`); set `COMMUNICATIONS_TURNSTILE_HOSTNAMES`, a comma-separated list, only when Culpeo is served on other
host names too.

The whole server accepts 100 new chats every five minutes, across every inbox. To change that, set
`COMMUNICATIONS_VISITOR_SESSIONS_PER_5_MINUTES`.

## Email

Culpeo emails a visitor to reopen their conversation. It sends through Resend only, with its own
`COMMUNICATIONS_RESEND_API_KEY` and `COMMUNICATIONS_EMAIL_FROM`, which `foxden email set` and **Server** ›
**Connections** write for you. See [Set up outgoing email](/self-host/email).

### Receive email

Mail sent to your support address can arrive in Culpeo as conversations, through a Mailgun account. Admin has the form,
with the steps and the address Mailgun needs:

1. In Admin, open **Server** › **Products** › **Culpeo**. Under **Support by email**, select **Set up**.
2. Choose a name under your domain only for this, such as `in.example.com`, and add it in Mailgun. Never use the domain
   your people already read their mail on: Admin refuses one whose mail goes somewhere else.
3. Point its mail (MX) records at Mailgun, and in Mailgun add a route that forwards to the address the form shows. It ends
   in `/mime`, which makes Mailgun send the whole email.
4. Fill in the name and Mailgun's HTTP webhook signing key, and select **Save and restart**.
5. In Culpeo, **Channels** now shows an email address for each channel, such as `support@in.example.com`. Send an email to
   one: Admin says **Working** once an email has arrived.
6. Forward the address your customers write to, such as `support@example.com`, to that channel's address. A plain forward
   keeps the sender's signature. A group or mailing list can change the email on the way, and then Culpeo can't show the
   customer card.

Without Admin, set the two values yourself: `COMMUNICATIONS_INBOUND_EMAIL_DOMAIN` and
`COMMUNICATIONS_MAILGUN_SIGNING_KEY`. The address to forward to is
`https://<Culpeo's address>/api/email/inbound/mailgun/mime`.

Replies go out through Resend, so the two keys above must be set too. An email larger than 25 MB is not received. If a
proxy in front of Culpeo limits the size of a request, allow 26 MB on that path.

## Record an evaluation

An inbox can be set to **Auto** (the agent replies to visitors without review) only while a passing live evaluation
is on record on this server. It counts for 30 days (`COMMUNICATIONS_AI_EVALUATION_WINDOW_DAYS`, 1 to 365); then Auto
is suspended and conversations go to people until a new one is recorded. The **Agent** card on a channel's page shows the day it
lapses. Recording one is a server task, so whoever runs the server does it, before that day.

The evaluation runs a fixed set of test conversations through Admin's AI and needs a throwaway database for them.
AI must be working for Culpeo first (Admin has a model for it). On the server, as root:

```sh
cd /opt/communications
# 1. A throwaway database for the test conversations, reachable inside Culpeo's app only.
docker run -d --rm --name culpeo-eval-db --network container:$(docker compose ps -q app) \
  -e POSTGRES_USER=communications_test -e POSTGRES_PASSWORD=communications_test -e POSTGRES_DB=communications_test \
  postgres:19-alpine -p 54426 -c listen_addresses=127.0.0.1
# 2. Run it live through Admin and record the result in Culpeo's own database.
docker compose exec -e COMMUNICATIONS_AI_EVAL_LIVE=true -e COMMUNICATIONS_AI_EVAL_RECORD=true app \
  sh -c 'COMMUNICATIONS_AI_EVAL_RECORD_DATABASE_URL="$DATABASE_URL" npm run evaluate:assistance'
# 3. Remove the throwaway database.
docker stop culpeo-eval-db
```

Only a run where every case passes lets Auto be saved. A passing run names the model that answered; the Owner then
lists that model as evaluated for Culpeo in Admin, under **Workspace** › **AI**, or the agent's replies are held
back.

## After a restore

`foxden backup restore` keeps Culpeo's `APP_SECRET`. On a new server, put the old one back in
`/opt/communications/.env` before you restore, as [Back up and restore](/self-host/backup) describes.

Without the old `APP_SECRET`, the emailed links that reopen a conversation or stop its email updates, and staff
sessions, stop working; people sign in again. The Slack tokens, and the WhatsApp tokens when WhatsApp is on, cannot be
opened either, because they are sealed under it:

1. Paste the Slack bot token, signing secret and app-level token again on **Channels**. Existing threads
   carry on.
2. If WhatsApp is turned on (`COMMUNICATIONS_CONNECTORS` lists it; the **WhatsApp number** card shows only then) and
   connected, paste its access token, app secret and verify token again on **Channels**.

On a new address, with either secret:

1. Change the Slack app's Request URLs to it and verify them in Slack.
2. If WhatsApp is connected, change the Callback URL in Meta's WhatsApp settings.
3. Add the address to the Turnstile widget in Cloudflare.
