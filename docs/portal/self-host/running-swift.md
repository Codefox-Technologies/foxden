---
title: Running Swift
type: concept
order: 175
who: Operator
mode: both
needs: a mail service for campaigns
---

# Running Swift

This page covers what is specific to running Swift, the marketing app, on your server: its services, its mail, the
web addresses its pages live at, its data and backups, its links to the other apps, and the practice mode a preview
runs in.

## Where it runs

| What | Where |
|---|---|
| Folder | `/opt/growth` |
| Address | `growth.<your-domain>` |
| On the server | `127.0.0.1:3440` (`GROWTH_PORT`) |
| Services | `app`, `worker` (background work), `sender` (the one process that hands campaign mail to the mail service, so the pace it keeps is the server's whole pace), `db`, `migrate` |
| Smallest server on its own | 2 vCPU, 3 GB RAM, 21 GB free under `/opt` |
| Beside other apps | it adds 0.5 vCPU, 0.75 GB RAM and 9 GB of disk |

Swift's id stays `growth` everywhere on the server: its folder, its address, its settings' names and its tools' prefix.
Like the other apps it can keep its database on the server's shared Postgres.

## Its settings

The installer writes the secrets, the database and the address. The settings you may set yourself in its `.env`:

| Setting | What it is for |
|---|---|
| `EMAIL_BACKEND` | How the suite's own mail leaves Swift: `resend`, `smtp`, or `none` (the default, which sends nothing). Swift's own mail services, set on its **Settings** › **Sending** page, do not need it. |
| `RESEND_WEBHOOK_SECRET` | The signing secret of the Resend webhook that reports what happened to mail sent through the suite's Resend account. Without it those reports are refused. |
| `CAPTCHA_PROVIDER`, `CAPTCHA_SITE_KEY`, `CAPTCHA_SECRET` | The captcha sign-up forms use: `turnstile` (Cloudflare) or `hcaptcha`, all three together. |
| `APP_SECRET_PREVIOUS` | The secrets `APP_SECRET` replaced. See below. |
| `GROWTH_STUDIO_MATERIAL` | Whether the studio reads calls from Cape, meetings from Arctic and pages from Vulpes: `on` (the default) or `off`. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | The suite's Google app, for outreach mailboxes in Google accounts. It is never a way to sign in to Swift. Unset, a Google mailbox cannot connect with Google's own sign-in. |
| `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET`, `ENTRA_ALLOWED_TENANTS` | The suite's Microsoft app, for outreach mailboxes in Microsoft 365. A tenant ID in the last one limits it to that tenant. |
| `OUTREACH_MAIL_PRIVATE_TARGETS` | The private hosts and ranges outreach's mail servers may be on. Blank, they must be reachable on the public internet. |

The Google and Microsoft settings are the same for every app: set them once, as
[Change server settings](/self-host/configure) describes.

## Mail

A new install sends no mail. Swift alone in the suite keeps mail services of its own (Amazon SES, Postmark, another
mail server, or Foxden's mail service), saved in its database and set on its **Settings** › **Sending** page, under **Mail services**; see
[Set up Swift for your team](/apps/swift/set-up-for-your-team#choose-how-mail-leaves). Admin's **Server** ›
**Products** reads a saved service as Swift's email being ready; the command line reads only the `.env`, so to it
Swift's email looks not set up.

Point each mail service's delivery reports at the address its own page in Swift shows,
`https://growth.<your-domain>/api/hooks/email/<service>`. Foxden's mail service reports through Resend, at
`https://growth.<your-domain>/api/hooks/email`. A mail server that sends no reports can use the **Bounce mailbox**
on **Settings** › **Sending**. Without any of them, bounces and complaints are not heard.

## Pages on addresses of your own

A company can put its pages and short links on addresses of its own (**Settings** › **Websites**, under **Your own web addresses**). The server's
web entrance gets a certificate for such an address only after asking Swift whether the address is one of its own, so
a stranger's domain pointed at your server gets nothing.

## Posting and ads

Posting services, social network apps and the ad platform key are set on Swift's **Settings** › **Connections** page and
kept in its database, sealed. Admin's **Server** › **Products** reads them as **Posting** and **Ad platforms**; the
command line reads them as not connected.

## Its data

- **Database**: everything Swift knows.
- **The data volume** (`growth-data`): the pictures members upload for their emails, Swift's own files while it is not
  linked to Vulpes, lists waiting to be imported, and the country file from DB-IP, fetched each month, that turns a
  visit into a country.

The nightly backup at 02:00 holds both. Linked to Vulpes, new files are kept there and backed up with it. See
[Back up and restore](/self-host/backup).

## The secret that must not change

Every encryption and signing key in Swift comes from its `APP_SECRET`, and every unsubscribe, preferences and tracked
link already in a reader's inbox is signed under it. Keep a copy off the server with the backup. To change it, put
the current value in `APP_SECRET_PREVIOUS` first, then set a new one: sessions end, and every link already sent keeps
working.

## After a restore or a domain move

- With Admin, point Admin's address for Swift at the new domain: Admin refuses every sign-in to Swift until it moves.
- Check each sending domain again on **Settings** › **Sending**, and point each mail service's delivery reports at the
  new address.

## Links to the other apps

Each link is a secret both ends hold, written by **Connect the apps** on Admin's **Server** › **Connections**, or by
`foxden link set`:

| Link | Settings | What it carries |
|---|---|---|
| Swift and Fennec | `GROWTH_FENNEC_SECRET` | Contacts, companies and deals into Swift; timeline entries, scores and unsubscribes into Fennec. |
| Pampas and Swift | `GROWTH_PAMPAS_SECRET` | Pampas responses as sign-ups and survey answers. |
| Swift and Cape | `GROWTH_CAPE_SECRET` | Outreach call lists, and Cape's check before each dial. |
| Swift and Culpeo | `GROWTH_CULPEO_SECRET` | Outreach WhatsApp templates, and what came back. |
| Swift and Arctic | `GROWTH_ARCTIC_SECRET` | Each member's booking link for outreach mail. |
| Swift and Corsac | `CORSAC_API_KEY` | Testimonial releases sent for signature. |
| Swift and Vulpes | `LIBRARY_FILES_SECRET` | Swift's files kept in Vulpes. |

Each is off until both ends hold it.

## Email, AI and sign-in

- **AI** (drafts, subject lines, pictures, the reading of moods and answers) goes through Admin's AI gateway. Without
  it, those features are off and say so; emails are written, checked and sent without them. What reaches the model is
  the brief, the email being written, the brand voice and the material a draft reads (call and meeting transcripts and
  Vulpes pages, unless `GROWTH_STUDIO_MATERIAL=off`).
- **Sign-in**: with Admin on the server, people sign in to Swift through Admin; grant Swift in Admin first, or every
  sign-in is refused. On its own, the setup link (`/setup?token=...`) creates Swift's first account; `foxden console link --product growth` prints it again until that
  account exists.

## Practice mode

A preview, the demo and Swift's own tests run in practice mode: each outside service has a practice stand-in, switched
on by a folder setting that is never in a deploy file. Nothing leaves the server: each practice service answers inside
Swift's own process and writes what it would have sent to its folder.

| Setting | What it stands in for |
|---|---|
| `EMAIL_FILE_DIR` | Mail services, outreach mailboxes and the suite's mail: each message is written to the folder. |
| `FENNEC_FAKE_DIR` | Fennec, at an address nothing answers. |
| `CAPE_FAKE_DIR` | Cape's call lists and its check before each dial. |
| `CULPEO_FAKE_DIR` | Culpeo's WhatsApp templates and what came back. |
| `PAMPAS_FAKE_DIR` | Pampas' sign-ups and survey answers. |
| `ARCTIC_FAKE_DIR` | Arctic's booking links and bookings. |
| `CORSAC_FAKE_DIR` | Corsac's testimonial releases. |
| `LIBRARY_FAKE_DIR` | The Vulpes pages the studio reads. |
| `AI_FAKE_DIR` | Admin's AI gateway: answers made in code from the ask, with no model. |
| `SOCIAL_FAKE_DIR` | The social networks and posting services: posts are recorded, never published. |
| `PAID_FAKE_DIR` | The ad platforms. |
| `DESTINATIONS_FAKE_DIR` | Webhooks, Slack and Teams. |
| `LISTENING_FAKE_DIR` | The sources listening reads. |
| `WATCHING_FAKE_DIR` | The public web pages Swift reads, such as your website for the brand voice. |

Practice mode is refused beside the real thing. Swift does not start with `FENNEC_FAKE_DIR`, `CAPE_FAKE_DIR`,
`CULPEO_FAKE_DIR`, `PAMPAS_FAKE_DIR` or `ARCTIC_FAKE_DIR` set beside that link's real secret, `CORSAC_FAKE_DIR` beside
`CORSAC_API_KEY`, or `LIBRARY_FAKE_DIR` while Admin is connected. The practice AI is ignored, and says so, while Admin's
gateway is connected. Without its folder, as on a server installed from the deploy files, a practice social account
refuses to publish and no practice ad account is offered.
