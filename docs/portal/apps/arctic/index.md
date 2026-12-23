---
title: Arctic, the meeting notetaker
type: concept
order: 20
who: Everyone
mode: both
---

# Arctic, the meeting notetaker

Arctic sends a notetaker into your video calls. It listens, turns the speech into a transcript on your own server, and
writes notes, a summary and action items you can read, search and share afterwards. Arctic can also import recordings
you already have, such as audio files, videos and voice memos, as past meetings, and transcribe a call from its
[browser tab](/apps/arctic/send-the-notetaker#transcribe-a-call-with-no-notetaker-in-it) with no notetaker in it.

## Who uses it

- **People who can use Arctic** send the notetaker to their calls, connect their calendar so it joins on its own, make
  booking links, read every meeting they are allowed to see, and share the meetings they own.
- **People who can manage Arctic** also invite people, connect the notetaker's own accounts, set the company's default
  sharing, brand the notetaker and keep a glossary of names and terms. See
  [Set up Arctic for your team](/apps/arctic/set-up-for-your-team).
- **The meeting's owner** is the person who sent the notetaker, or whose calendar brought the meeting in. Only the owner
  changes who can see a meeting, re-writes its notes, removes parts of it, archives it or deletes it. Being able to
  manage Arctic does not change that.
- **Guests** in a call meet the notetaker as a participant. What they see is on
  [Join a meeting that has a notetaker](/apps/arctic/meeting-guests).

## The meeting platforms

The notetaker joins the call the way a person would, in a browser. How well that works depends on the platform. Arctic
marks Zoom and Teams as experimental on every screen.

| Platform | Support | How the notetaker joins |
|---|---|---|
| Google Meet | Supported | As the notetaker's own Google account, once someone who can manage Arctic connects it. Without that account it tries to join as a signed-out guest, which many Google Workspace hosts refuse. |
| Zoom | Experimental | As a guest. It signs in with the notetaker's Zoom account only when the host lets in signed-in users only, and only if that account is connected. Some meetings also need their passcode. |
| Microsoft Teams | Experimental | As a guest, which Teams marks as unverified and holds in the lobby. With the notetaker's Microsoft 365 account connected, it joins your own organization's meetings as a member instead. |

Every call needs someone in it to let the notetaker in. The notetaker waits 6 minutes in a Google Meet waiting room and
10 minutes in a Zoom waiting room or Teams lobby, then gives up.

## The main ideas

**A meeting** is one call: its title, link, invitees, owner, and what came out of it. Its status reads **Upcoming**,
**Bot sent**, **Joining…**, **Waiting to be admitted**, **In call**, **Recording**, **Done**, **Failed**, **Cancelled**
or **Not recorded**.

**The transcript** is built while the call runs and written again from the whole recording after it ends. Arctic
never sends the call's audio to an outside service: it turns speech into text on your own server, and on Google Meet
it also uses Meet's own live captions while the call runs. The text is stored encrypted, and nobody can edit it,
though you can rename the speakers.

**Notes and the summary** are written by AI from the transcript, in a template you choose. AI in Arctic goes through
Foxden Admin, so it works only when Arctic is connected to Admin and AI is set up there (see
[Turn on AI and watch what it costs](/run-your-company/ai)). When Arctic is not connected to Admin, it still writes
plain notes on the server, marked "Written locally, without AI".

**Who can see a meeting** is one of three levels: everyone at your company, you and the people who manage Arctic, or
only you. People the owner adds by name can always open it, and people invited to the call can too, except at **Only you**. A meeting you send the notetaker to
by hand starts at **Only you**. See [Share a meeting](/apps/arctic/share-a-meeting).

**What leaves Arctic.** When your server links Arctic to Fennec and Vulpes, a meeting shared with everyone at your company
goes to them once its notes are written. Fennec receives the summary (the short version, decisions, action items and
topics) and the full transcript, not the written notes. Vulpes receives the notes and the summary, never the
transcript.
When your server links Arctic to Swift, outreach mail can carry your own booking link, and Swift's studio can read a meeting you may open.
A meeting that is booked, moved, cancelled or finished can start an automation in Sechura.

## Limits

- One notetaker is in one meeting at a time. How many meetings your server can record at once depends on its size; when
  every notetaker is busy, a call you send it to is refused rather than queued.
- The notetaker leaves 30 seconds after it is left alone, after 15 minutes if nobody ever joined, and after 4 hours in any
  case.
- A video recording is made only when the server has video recording switched on, or when someone asks for it during
  the call. The transcript does not need one.
- When Arctic runs alone, invitations to it are not emailed: whoever invites you sends you a link.

## Pages in this section

- [Record your first meeting](/apps/arctic/get-started): send the notetaker to a call and read the notes.
- [Send the notetaker to your meetings](/apps/arctic/send-the-notetaker): now, or from your calendar, and booking
  links that let people put a meeting in your calendar.
- [Import recordings](/apps/arctic/import-recordings): turn files and voice memos into past meetings.
- [Read a meeting](/apps/arctic/read-a-meeting): notes, action items, transcript, recording and Ask.
- [Share a meeting](/apps/arctic/share-a-meeting): who can see it, links, copies, Fennec and Vulpes.
- [Set up Arctic for your team](/apps/arctic/set-up-for-your-team): people, the notetaker's accounts and defaults.
- [Join a meeting that has a notetaker](/apps/arctic/meeting-guests): for guests in a call.

Running the server is in [Running Arctic](/self-host/running-arctic), and every setting is listed in
[Arctic settings](/reference/settings/arctic).
