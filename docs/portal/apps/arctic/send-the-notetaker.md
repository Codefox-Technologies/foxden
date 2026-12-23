---
title: Send the notetaker to your meetings
type: task
order: 20
who: Can use
mode: both
---

# Send the notetaker to your meetings

This page lets you get Arctic's notetaker into your calls: by hand for a call starting now, or on its own from your
calendar. It also shows how to give people a booking link, so they can put a meeting in your calendar themselves.

## Send it to a call now

1. Select **New meeting** (Ctrl N, or ⌘N on a Mac).
2. Paste the link or Meet code into **Meeting link**.
3. Add a **Title** if you want one.
4. If the dialog shows **Who can see this**, choose who can see the meeting. It starts on **Only you** every time.
5. Select **Start recording**.

The dialog sends the notetaker now. To have it join a later meeting, use your calendar instead.

## Transcribe a call with no notetaker in it

Arctic can listen to the browser tab your call is in instead of joining it. It needs Chrome or Edge on a computer, and
the call open in a tab of that browser, not in the Zoom or Teams app.

1. Join the call in a browser tab.
2. In Arctic, select **New meeting**, then **Transcribe a tab**.
3. Leave **Include my microphone** on to have your own words in the transcript. Headphones work best.
4. Select **Choose the meeting tab**, pick the call's tab, and leave **Also share tab audio** on.

A bar at the bottom of Arctic shows that it is listening. Keep that Arctic tab open until you select **Stop**; then the
notes are written as for any other meeting. Muting yourself in the call does not mute you in Arctic: use **Mic on** in
the bar.

Nobody in the call sees a notetaker, so tell them you are transcribing. Arctic turns the sound into text on your own
server and keeps only the text, so there is no recording to play back. Everyone but you appears as **Others**. The
playground does not offer this.

## Let it in and follow the call

The meeting page shows a banner while the notetaker waits: **Admit the bot in your meeting** on Google Meet, **Admit the
bot from the Zoom waiting room**, or **Admit the bot from the Teams lobby**. Someone in the call has to let it in:

- On Google Meet, admit it when it asks to join.
- On Zoom, the host admits it from Participants, Waiting Room.
- On Teams, an organizer opens the lobby and admits it from Suspected threats.

The banner has **Open call** to jump into the call and **Stop bot** to call it off. Once it is in, the meeting page offers:

- **Stop recording** or **Record**, for the video recording. The transcript keeps going either way.
- **Rejoin**, if the notetaker dropped out.
- **Stop bot**, to make it leave.

People in the call can also talk to the notetaker in the call's chat. It answers to its name, for example
`@arctic leave`, `@arctic stop recording` or `@arctic help`. The name it answers to is the one it gives in its first
message.

## Let it join from your calendar

Connect your calendar once, then choose which meetings the notetaker joins.

1. Open **Settings**, then **Calendar**.
2. Connect your calendar in one of these ways:
   - Select **Connect Google Calendar** and sign in with Google.
   - Select **Connect Microsoft 365 Calendar (experimental)** and sign in with Microsoft.
   - Under **Add a calendar by link**, paste your calendar's private iCal address into **Private iCal address**, then
     select **Connect**.

   Google and Microsoft appear only when your server is set up for them; the link is always offered. Arctic only reads
   your calendar. It brings in the last 90 days as **Not recorded** history and your next 7 days as **Upcoming**, and
   checks for changes at least every minute. A meeting you move further ahead than that stays, at its new date.
   **Meetings** also shows everything else on your calendar, 60 days ahead: events with no video link, all-day events and
   calls further away. They carry a small calendar icon, open in Google Calendar or Outlook, and only you see them. The
   notetaker never joins one.
3. Open **Auto-join** at the foot of the rail. It reads **Off** until you choose.
4. Pick one rule:
   - **All meetings**: every meeting with a video link, except internal ones you do not organize.
   - **Meetings I organize**: only meetings where you are the organizer.
   - **Off**: never on its own; you choose each meeting.

The notetaker is sent 2 minutes before a meeting starts, and up to 10 minutes after. It skips meetings you declined. When
several colleagues have the same meeting in their calendars, one notetaker goes.

A call where everyone invited is from your company joins only through its organizer: if you are not the organizer, the
notetaker goes only when the organizer's own settings send it.

### Keep one meeting in or out

In **Meetings**, a coming meeting shows **Will join**, or **Won't join** when you point at it. Select it to switch: the
notetaker then joins or stays out of that meeting, whatever your rule says. An internal call you do not organize is the
exception: it still joins only through its organizer.

### Choose who imported meetings are for

Under **Who imported meetings are for** in **Settings**, **Calendar**:

- **Meetings with teammates** shares a meeting when someone else from your company is on it.
- **Every meeting** shares everything the notetaker joins from your calendar.
- **Nothing** keeps them to yourself.

The rule is applied once, when a meeting is brought in. If you never pick one, imported meetings take your company's
default sharing, which is **Only you** unless someone who can manage Arctic changed it. A meeting its organizer marked
private in the calendar always stays private.

## Let people book a meeting with you

A booking link lets someone pick a time that is free in your calendar. Arctic adds the meeting to your calendar, with
a Google Meet or Teams link, and your calendar sends the guest the invitation. It needs your Google or Microsoft
calendar connected with permission to add events; a calendar added by its iCal address cannot take bookings.

1. Select **Booking** in the rail.
2. If the page shows **Your calendar cannot take bookings yet**, select **Allow with Google Calendar** (or **Allow with
   Microsoft 365**) and give Arctic the permission it asks for.
3. Select **New link**. The **New booking link** dialog opens.
4. Type a **Name**. The guest sees it, and it is the meeting's title in both calendars.
5. Choose the **Length** and the **Time zone**, and add a **Description** if you want one.
6. Under **Hours**, switch on the days people can book and set the times for each. Anything already in your calendar
   is left out.
7. Set the **Gap around meetings**, the **Notice you need** (4 hours to start with) and **How far ahead** people can
   book (30 days to start with, 60 at most).
8. To file each person who books as a lead in Fennec, switch on **Create a lead in your CRM**. It appears only when
   Arctic is linked to a CRM, and starts off.
9. Select **Create link**.

On the link's card, select **Copy link** and send it. Each meeting someone books appears under **Booked with you**, with
**Join** and **Cancel**; cancelling removes it from your calendar and tells the guest. The switch on a card stops or
restarts bookings through that link, and its menu has **Edit** and **Delete**. Deleting a link stops its address
working; meetings already booked stay in your calendar.

If the page says **This server cannot take bookings**, your server has neither Google nor Microsoft calendars set up.
Ask whoever runs the server.

## Troubleshooting

### That tab was shared without its sound

Select **Choose the meeting tab** again, pick the call's tab rather than a window or a screen, and turn on **Also share
tab audio**.

### Nobody admitted the bot.

Nobody let the notetaker in before it gave up. Select **Try again** and admit it when it knocks. If someone denied it by
mistake, wait a couple of minutes before you send it again.

### Zoom needs the meeting passcode.

Select **Join with passcode** and type the passcode from the invitation.

### Zoom only admits signed-in users, or Teams asked the bot to sign in.

The host's settings refuse guests. Ask someone who can manage Arctic to connect the notetaker's Zoom or Microsoft 365
account, then select **Try again**.

### Google Meet treated the notetaker as a guest

The notetaker's Google account is signed out, and the host lets in signed-in people only. Someone who can manage Arctic
signs it in again under **Settings**, **Notetaker** (see
[Set up Arctic for your team](/apps/arctic/set-up-for-your-team#connect-the-notetaker-s-accounts)). Then send it back in.

### Every notetaker is already in another meeting. Try again when one finishes.

Your server's notetakers are all in calls. Nothing waits in line: try again when one finishes. A calendar meeting whose
joining window closes while they are busy fails. If this happens often, ask whoever runs the server about its size.

### The notetaker never joins on its own

Check **Auto-join** in the rail: it starts **Off**. Check that the meeting has a video link, that you did not decline
it, and, for an internal call, that you are its organizer.

### Your calendar stopped syncing

Google or Microsoft no longer lets Arctic read your calendar: access was withdrawn or ran out, or the calendar box was
left unticked when you connected. The bell tells you once. Select **Reconnect** above your meetings or under
**Settings**, **Calendar**. The meetings already in Arctic stay.

### This calendar link stopped working

Your calendar provider no longer serves the private address, usually because it was reset. Copy a fresh private iCal
address from your calendar and add it again.
