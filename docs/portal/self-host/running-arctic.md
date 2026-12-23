---
title: Running Arctic
type: concept
order: 120
who: Operator
mode: both
---

# Running Arctic

This page covers what is specific to running Arctic, the meeting notetaker, on your server: its sizes, its notetaker
bots and their accounts, its sign-in, and what its backup leaves out.

## Where it runs

| What | Where |
|---|---|
| Folder | `/opt/recall` |
| Address | `meet.<your-domain>` beside other apps; on its own, the whole name you give it |
| On the server | `127.0.0.1:3000` |
| Services | `app`, `bot-service` (one per meeting it can record at once: `bot-service-2` and so on), `stt` (speech to text), `db`, and `caddy` when it runs on its own |
| Settings | [Arctic settings](/reference/settings/arctic) |

Arctic installed on its own runs its own Caddy web server on ports 80 and 443. Beside other apps it uses the shared
one. An Arctic installed on its own cannot be moved behind the shared web server by the installer.

## Sizes and meetings at once

Each meeting Arctic records has its own notetaker bot, a browser that joins the call. Arctic transcribes the audio on
your server (the `stt` service), so nothing leaves the server for transcription. Both keep the CPUs busy for as long
as a meeting runs, so give Arctic dedicated CPUs, not a burstable server type.

| Size | Meetings at once |
|---|---|
| `baseline` | 1 |
| `personal` | 2 |
| `fleet` | 4 |
| `fleet-8` | 8 (not yet proven) |

The installer picks the largest size the server meets, up to `fleet`. To choose one yourself, run
`foxden init --tier <size>`; `fleet-8` is never picked for you. `--tier` works only when Arctic is the one app you
install. The CPU, memory and disk for each are on [Server sizes](/reference/sizing).

## The notetaker accounts

A notetaker joins a meeting as a guest by default, and the meeting's host may have to let it in. To join as a signed-in
account instead, give Arctic its own accounts. Use accounts made for the notetaker, not a person's.

1. Open Arctic, then **Settings**, **Notetaker**.
2. Under **Accounts**, choose the account: Google (for Meet, needed when a meeting only admits signed-in accounts), Zoom (for hosts that
   admit only signed-in Zoom users), or Microsoft 365 (Teams joins as a member of your organisation instead of an
   unverified guest).
3. Type the account's email and password. The notetaker signs itself in; when the provider asks for a code or an
   approval on a phone, the page asks you for it.

Then set `BOT_ACCOUNT_NAME` to the Google account's name as Meet shows it, so the notetaker recognises itself in the
list of people in a call: `foxden config set BOT_ACCOUNT_NAME "Notetaker" --product arctic`, then
`foxden restart --product arctic`.

Google signs the notetaker out after a while. Arctic checks every 15 minutes and signs it in again by itself when the
password was kept on that page. `foxden doctor` warns from day 10 of its sign-in and fails at day 14; the warning
means Arctic could not do it alone: sign it in again on the same page.

## Sign-in

- **With Admin on the server**, people sign in to Arctic through Admin, and Admin decides who can use it.
- **On its own**, Arctic has a sign-in gate in front of every page: a username (`arctic` unless you chose another at
  install) and a password, either the one you typed or one the installer made and showed once on the hand-over
  screen. Behind it, people sign in with Google or Microsoft when Arctic's own client is set (`AUTH_GOOGLE_ID`,
  `AUTH_MICROSOFT_ID`), or with an email and password; the hand-over screen prints a setup link that makes the first
  account. Once everyone can sign in, set `ARCTIC_BASIC_AUTH_GATE` to `off` to remove
  the gate.
- **Your own single sign-on** (OpenID Connect, set with the `AUTH_OIDC_*` keys) adds a door beside the others. Set
  `AUTH_OIDC_AUTO_START` to `on` in the `.env` file and the sign-in page starts that door by itself, so someone already signed in to
  your identity provider comes straight back signed in. It does nothing until the single sign-on is set, and a
  refusal is shown, not retried.
- **To hide the Microsoft door** while the Microsoft client stays set for the calendar connection, set
  `AUTH_MICROSOFT_SIGNIN` to `off` in the `.env` file. Only the exact word `off` hides it; any other value leaves it as it was.

After the install, open `<Arctic's address>/onboarding` to finish setting Arctic up and check your first transcript.
See [Set up Arctic for your team](/apps/arctic/set-up-for-your-team).

## Calendar changes

Arctic asks Google and Microsoft to tell it when a connected calendar changes, so a change usually shows well within a
minute. It also checks every minute by itself, because a notice can be late or lost.

There is nothing to set up at Google or Microsoft, and nobody connects again. Arctic only needs its address (`APP_URL`)
to be public, on https, with a valid certificate. Google and Microsoft call `/api/webhooks/calendar/google` and
`/api/webhooks/calendar/microsoft` there. If your server is private, or a password or firewall in front of it stops those
two addresses, calendars still sync every minute.

## Recording imports

People can [import recordings](/apps/arctic/import-recordings) as past meetings. A recording waits in `IMPORT_DIR` (the
system's temporary folder when blank) while it is converted and transcribed, then is deleted, so keep free disk there:
Arctic refuses an upload when the server lacks room for it. To turn imports off for everyone, for example on a server
open to strangers, set `ARCTIC_IMPORTS` to `off`: every way of importing is then refused with "Importing recordings is
turned off on this server." Blank leaves imports on. Run `foxden config set ARCTIC_IMPORTS off --product arctic`, then
`foxden restart --product arctic`.

## Updates

Arctic keeps its own **Install updates automatically** switch in its **Settings** › **Updates**, and starts with it
off. An update waits, for up to 20 minutes, while meetings are being recorded, and gives up if they are still running.
See [Update and restart the apps](/self-host/update).

## Its data and its backup

The nightly backup at 01:35 holds Arctic's database: meetings, transcripts and calendar connections. It does not hold:

- the notetaker accounts' sign-ins: connect them again after a restore on a new server;
- video recordings, which the bots keep only when video recording is on.

Keep the `.env` file's `AUTH_SECRET` too (and `CALENDAR_TOKEN_KEY`, if you set one). Transcripts and calendar
connections are encrypted with it, and a restore without it cannot read them.

Arctic also installs a daily disk guard (at 04:17) that removes Arctic's old images and, above 75% disk use, clears
more, because a full disk stops the bots recording.
