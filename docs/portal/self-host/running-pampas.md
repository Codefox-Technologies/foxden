---
title: Running Pampas
type: concept
order: 140
who: Operator
mode: both
---

# Running Pampas

This page covers what is specific to running Pampas, the forms app, on your server: its data, its captcha keys, its
email, and what a restore changes for people who were filling in a form.

## Where it runs

| What | Where |
|---|---|
| Folder | `/opt/pampas` |
| Address | `forms.<your-domain>` |
| On the server | `127.0.0.1:3410` |
| Services | `app` (with the background jobs, emails, exports and reminders, inside it), `db`, `migrate`, and `worker` only if you run the background jobs apart (`WORKER_IN_APP=0` and `worker` in `COMPOSE_PROFILES`) |
| Settings | [Pampas settings](/reference/settings/pampas) |

Pampas answers only at its own address: a request for any other name gets an error (421), except its health address
`/api/healthz` and its assistant tools at `/api/suite/tools` (for the foxden gateway only). When you move the domain with `foxden domain set` or Admin, its
address moves with it.

## Its data

- **Database**: the forms and every answer.
- **Uploaded files**: the files and signatures people send with their answers, in Pampas' data folder
  (`pampas-data`). On a server with Vulpes, the files Pampas stores once it is linked to Vulpes are kept in Vulpes
  instead.

The nightly backup at 01:40 holds the database and the data folder. See [Back up and restore](/self-host/backup).

## Captcha

A form can ask for a captcha before it is sent. Pampas needs one provider's keys for it, set once for every form:
Cloudflare Turnstile or hCaptcha.

**In Admin:**

1. Open **Server** › **Products** and select **Pampas**.
2. Under **Captcha**, select **Set up** (or **Change**).
3. Choose the **Provider**, paste the **Site key** and the **Secret key**, and select **Save and restart**. The keys are
   checked with the provider before they are saved. **Remove** takes them away.

**With the CLI:** set `CAPTCHA_PROVIDER` (`turnstile` or `hcaptcha`), `CAPTCHA_SITE_KEY` and `CAPTCHA_SECRET`
together, for example with `foxden config import <file> --product pampas`, then `foxden restart --product pampas`.

## Email

Pampas sends no email until email is set up on the server: no notifications, and links are passed on by hand. It
sends through Resend, or through your own mail server with `SMTP_URL` and `EMAIL_BACKEND=smtp`. See
[Set up outgoing email](/self-host/email).

## After a restore

`foxden backup restore` keeps Pampas' `APP_SECRET`. On a new server, put the old one back in `/opt/pampas/.env`
before you restore, as [Back up and restore](/self-host/backup) describes, and nothing below is needed.

Without the old `APP_SECRET`, the links Pampas signed with it stop working: the personal links sent to named
recipients, their reminder stop links, the links respondents got to see or change their answer, and links to resume a
saved draft. Send them again. A public form's link keeps working. Pampas also seals some secrets with `APP_SECRET`,
so:

- On each webhook destination, select **Rotate secret** and give the new secret to the receiver. Until then its
  deliveries fail.
- If Fennec was paired in Pampas' **Settings**, pair it again there. A pairing the installer made is not affected.
- If captcha keys were saved in Pampas' **Settings**, save them again. Until then Pampas treats them as unset.

## Sign-in and people

With Admin on the server, people sign in to Pampas through Admin. On its own, the hand-over screen prints a setup link
(`/setup?token=...`) that creates Pampas' first account; `foxden console link --product pampas` prints it again until
that account exists.

## Links to other apps

With Fennec on the server, the installer pairs Pampas with it, so a form with a Fennec destination turns each
response into a lead. This pairing takes the place of any pairing made in Pampas' own settings.
Pampas links to Swift with `GROWTH_PAMPAS_SECRET` and to Sechura with `PAMPAS_SECHURA_SECRET`, each the same on both.
