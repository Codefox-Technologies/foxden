---
title: Set up Arctic for your team
type: task
order: 50
who: Can manage
mode: both
---

# Set up Arctic for your team

This page takes someone who can manage Arctic through making it ready for colleagues: checking that it works, giving
people access, connecting the notetaker's own accounts, and choosing how meetings are shared and how the notetaker looks.

## Before you start

- You can manage Arctic. On a server where Foxden Admin is connected, the manager email given when Arctic was installed
  can manage it, and after that whoever can manage Arctic changes levels on its **People** page; on a server that hands
  Arctic's people to Admin, the Owner gives you that level in Admin instead. On a server where Arctic runs alone, the
  first account that can manage it is made with the setup link that whoever runs the server holds; see
  [Running Arctic](/self-host/running-arctic).
- For the notetaker's own accounts, you have addresses made for it, such as `notetaker@your-company.com`. Never use a
  person's own account.

## Check that Arctic works

1. Open **Settings**, then **Notetaker** under **Server**. **Room for calls** says how many notetakers answer and how
   many calls they can be in at once.
2. Send the notetaker to a test call: follow [Record your first meeting](/apps/arctic/get-started).

Right after an install, `<Arctic's address>/onboarding` shows the same checks with a button that starts the test
meeting.

## Give people access

When Arctic is connected to Admin, who can sign in is decided in Admin, under **Workspace** › **People**. See
[Give people access to the apps](/run-your-company/people). Depending on how your server was set up, Arctic's own
**People** page then either shows the list without changes, or still lets you change whether each person **can use** or
**can manage** Arctic.

When Arctic runs alone:

1. Open **Settings**, then **People**.
2. Under **Invite someone**, type the person's **Email address**.
3. Choose their **Level**.
4. Select **Send invitation**. Arctic shows a link.
5. Copy the link and send it to the person yourself. Arctic sends no invitation email.

From the same page you change a person's level or deactivate them. On a server where people sign in with a password,
**Reset link** makes a link for someone who forgot theirs.

## Connect the notetaker's accounts

The notetaker joins meetings with accounts of its own. Each one is optional, but Google Meet hosts in Google Workspace
usually let in signed-in people only, so most teams connect at least the Google account.

| Account | What it changes |
|---|---|
| **Google Meet** | The notetaker joins Meet as this account. Without it, it tries to join as a guest. |
| **Zoom (experimental)** | Needed only for hosts that let in signed-in Zoom users only. Without it, it joins as a guest. |
| **Microsoft Teams (experimental)** | The notetaker joins your organization's meetings as a member, not as an unverified guest. |

1. Open **Settings**, then **Notetaker** under **Server**.
2. Under **Accounts**, on the account's card, select **Connect**.
3. Type the notetaker's **Email** and **Password**.
4. If the account uses an authenticator app for two-step sign-in, select
   **This account uses an authenticator app for 2FA?** and paste its **Authenticator setup key**. The notetaker then
   types the codes itself.
5. Leave the option to keep the password ticked, so the notetaker can answer the provider's "verify it's you" checks on
   its own. It starts ticked.
6. Select **Connect**. If the provider asks for a code or a tap on a phone, Arctic asks you for it on the page. If it
   asks for something Arctic cannot pass on, such as a captcha, a live browser opens on the page for you to finish.

For an account that signs in with SSO, a passkey or a security key, select **Sign in in a live browser instead**.

Arctic checks every 15 minutes that each account is still signed in, and signs it in again by itself when it can. The
card reads **Kept signed in automatically.** while that works, and **Auto-reconnect needs a hand. Sign in again below.**
when it needs you. You cannot connect an account while the notetaker is in a meeting.

## Choose how new meetings are shared

1. Open **Settings**, then **Company**.
2. Set **Default sharing for new items**.

It starts at **Private**. A meeting brought in from a calendar starts at this level when its owner chose no sharing
rule. When an owner's rule shares a meeting, it is shared at this level, or with everyone at your company while nobody
has changed it. A meeting someone sends the notetaker to by hand always starts at **Only you**. The levels are explained in
[Share a meeting](/apps/arctic/share-a-meeting#who-can-see-a-meeting) and, across the apps, in
[Sharing](/run-your-company/sharing).

## Brand the notetaker

1. Open **Settings**, then **Notetaker**.
2. Under **The notetaker**, type the **Display name in calls**. Participants see it in the attendee list.
3. Choose a picture for the notetaker's camera tile: a PNG, JPEG or WebP image.

Your company's logo and name come from Admin. An Arctic that runs alone has them under **Settings**, **Company**, in
**Branding**, with the **Attribution** line.

On Google Meet, a notetaker signed in with a Google account shows that account's own name instead.

You run Arctic, so the law on recording meetings is yours to follow, where you are and where the people in the call
are: whether they must be told, and whether they must agree. See [Self-host](/self-host/#you-are-the-operator).

## Offer Arabic transcripts

Arctic's usual transcription does not hear Arabic. Turning on **Arabic transcripts** lets each meeting's owner have a
call's transcript written again in Arabic, and adds Arabic to **Import recordings**. It is off by default.

Turn it on in the server's settings, under the notetaker, or have an agent call `set_install_config` with
`ARABIC_TRANSCRIPTION` set to `1`. **Re-transcribe the full recording after the call** must stay on.

What it changes on your server:

- The first Arabic transcript downloads a 680 MB model to the server. Nothing else is sent anywhere, and no audio
  leaves the server.
- Each call's audio stays on the server for 24 hours after its transcript is written, about 60 MB per hour of call,
  so there is something to write the Arabic one from. Turning the setting off deletes what is kept within the hour.

## Keep a glossary

A glossary teaches Arctic the names and terms your company uses, so notes spell them right and the transcript shows
them right.

1. Open **Settings**, then **Glossary**.
2. Select **Add a term**.
3. Type the **Term** as it should be written.
4. Under **Sounds like**, add the ways it tends to be misheard.
5. Select **Save**.

Under **Suggested from your meetings**, Arctic offers terms its AI found in recent meetings: select **Accept**, or the ✕
beside it to dismiss one. **Accept all** and **Dismiss all** decide the whole list, or what your search shows. Accepting
all takes the spellings; tick **Also correct what they were heard as** to have the transcripts corrected too. Without AI the page shows **Suggestions are off**, and the terms you add still work.

A glossary holds up to 300 terms. Everyone can read it; only people who can manage Arctic change it.

## Troubleshooting

### A colleague is waiting for an invitation email

Arctic sends none. Copy the link from **People** and send it yourself.

### Someone who should manage Arctic can only use it

When Admin is connected, give them the level in Admin, or in Arctic's **People** page if your server keeps levels in
Arctic. When Arctic runs alone, change it under **People**.

### The notetaker's Google account keeps signing out

Google asks the account to verify itself from time to time. Keep its password and, if it uses one, its authenticator
setup key under **Settings**, **Notetaker**, so the notetaker can clear the check on its own.
