---
title: Running Cape
type: concept
order: 160
who: Operator
mode: both
needs: a Telnyx or Twilio account
---

# Running Cape

This page covers what is specific to running Cape, the calls app, on your server: its phone provider, its call
engine, its recordings and how to keep them, and why it never updates by itself.

## Where it runs

| What | Where |
|---|---|
| Folder | `/opt/cape` |
| Address | `calls.<your-domain>` |
| On the server | `127.0.0.1:3430` |
| Services | `app`, `engine` (the call engine), `db`, `migrate` |
| Settings | [Cape settings](/reference/settings/cape) |

Its smallest disk size leaves the recordings out. A recorded hour of calls takes about 29 MB, so plan the disk for the
hours you keep. Put recordings on a disk of their own with the `CAPE_DATA_DIR` setting.

## The phone provider

Cape makes and takes calls through your own account at Telnyx or Twilio. You can connect both accounts.
In Cape, choose which one handles calls under **Settings** › **Phone provider**. Cape starts on Twilio
and remembers your choice. You can switch five minutes after the last call on the live provider ends.
A recording or voicemail still on its way can be lost. Forwards stay in place until you change them under **Numbers**.

Setting `CAPE_VOICE_DRIVER` to `twilio` or `telnyx` locks the choice on the server. Older installations
may still have `twilio` set. To give Cape control, first run the updated version with the setting in place
so Cape remembers the current provider. In Admin, an Owner can then open **Server** › **Products** › **Cape**,
open **More settings**, choose **Clear** beside `CAPE_VOICE_DRIVER` and restart Cape. Leave the account credentials in place.

- **Twilio** lives in the server's settings. **Set up Twilio** on Cape's **Settings** › **Phone provider** page
  shows this server's addresses for the two TwiML Apps to make, with an API key, in the Twilio Console. Then set the six `TWILIO_*` values
  (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_API_KEY_SID`, `TWILIO_API_KEY_SECRET`, `TWILIO_TWIML_APP_SID`
  and `TWILIO_PREFLIGHT_APP_SID`) in Admin under **Server** › **Products** › **Cape**, or with
  `foxden config edit --product cape`, and restart Cape.
- **Telnyx** is connected in Cape: on **Settings** › **Phone provider**, select **Set up Telnyx**, paste the API
  key and the public key, and select **Verify and save** (the page asks for the account ID only when Telnyx does not
  return it). The Telnyx keys can instead be set on the server
  (`TELNYX_API_KEY` and the others); the **Phone provider** page then says the account is set in the server's
  settings.

Connect your phone numbers to Cape on **Settings** › **Phone provider**, under **Numbers on your account**
(**Connect to Phone**, or **Move to Phone** for a number that answers somewhere else). **Settings** › **Numbers** then
sets each connected number's name, greeting and menu.

The provider sends each call's events to `https://calls.<your-domain>`, so that address must be reachable from the
internet. See [Set up Cape for your team](/apps/cape/set-up-for-your-team) for the rest of Cape's own setup.

A Twilio account homed outside the US is set with `CAPE_TWILIO_REGION`: `us1` (the default), `ie1` or `au1`. Every call
Cape makes to Twilio then goes to that region (`api.dublin.ie1.twilio.com` or `api.sydney.au1.twilio.com`), and the
`TWILIO_*` keys must be the ones made in that region. Set it with `foxden config set CAPE_TWILIO_REGION ie1 --product
cape`, or in Admin under **Server** › **Products** › **Cape**, then restart Cape.

Twilio's outage message (two TwiML Bins) is set up on **Settings** › **Phone provider**, or by an agent with the
`cape_get_twilio_fallback` and `cape_set_twilio_fallback` tools. From a copy of the repository,
`pnpm exec tsx scripts/twilio-fallback-bins.ts` in `products/cape` prints the same two Bins; then set the second Bin's URL as
each number's "Primary handler fails" URL in the Twilio Console.

## Calling out

Outbound calls are off for the whole server until you switch them on: in Admin under **Server** › **Products** ›
**Cape**, or with `foxden config set CAPE_OUTBOUND on --product cape` and a restart of Cape. Until then every call out is refused, and Cape's **Settings** › **Calling rules** says so. Once it is on, the
calling rules a manager sets in Cape decide each call; see
[Cape, the call centre](/apps/cape/#calling-out-the-limits).

## Updates are always by hand

Cape never updates itself: an update restarts the call engine, which would cut live calls. New installs leave its
automatic updates off. Update it when no calls are running, from **Server** ›
**Products** or with `foxden update --product cape`. The update waits until the engine runs the new build and takes
calls again before it reports healthy.

## Its data

- **Database**: calls, lists, campaigns and settings.
- **Recordings**: the audio of recorded calls, in Cape's data folder (`cape-data`, or the disk `CAPE_DATA_DIR` names).

With Admin connected, the recordings folder and the off-server copy of recordings are set in Admin under **Server** ›
**Products** › **Cape** (**Recordings folder** and **Off-server copy of recordings**), and Cape's **Recording** settings
send a manager there.

The nightly backup at 01:45 holds the database only. The recordings are not in it: to keep them off the server, set
up the separate recordings copy described in [Back up and restore](/self-host/backup). Until you do, `foxden backup`
says Cape's recordings are not backed up.

## The secret that must not change

Cape's `APP_SECRET` seals stored documents and the phone account saved on the **Phone provider** page. With a different one,
neither can be opened. Keep a copy off the server, and on a new server put it back before you restore Cape.

## After a restore or a domain move

The provider still sends calls to the old address until you change it:

- **Telnyx**: Cape's **Phone provider** page repairs the webhooks.
- **Twilio**: connect each number to Cape again under **Numbers on your account** on the **Phone provider** page;
  change the URLs of the two TwiML Apps in the Twilio Console yourself.

## Email and AI

Cape sends no email. Call transcripts, summaries and spoken prompts use AI through Admin's AI gateway; without a
provider key there, calls and recordings work and those features are off.

## Sign-in and people

With Admin on the server, people sign in to Cape through Admin. On its own, the hand-over screen prints a setup link
(`/setup?token=...`) that creates Cape's first account; `foxden console link --product cape` prints it again until that
account exists.
