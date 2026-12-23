---
title: Share a meeting
type: task
order: 40
who: Can use
mode: both
---

# Share a meeting

This page lets you decide who can open a meeting you own: your company, the people who manage Arctic, named people, or
anyone with a link. It also explains what reaches Fennec and Vulpes, because that follows the same choice.

## Who can see a meeting

Every meeting has one of three levels:

| On the meeting | Who can open it |
|---|---|
| **Everyone at** your company | Everyone in your company who can use Arctic |
| **You and the managers at** your company | You and the people who can manage Arctic |
| **Only you** | You alone |

Whatever the level, the people you add by name can always open it. At the two wider levels the people invited to the
call can open it too. **Only you** is stricter: people invited to the call cannot open it unless you add them by name,
and it is kept from the people who manage Arctic and from your company's Owner. A meeting at **Only you** that you have
shared with named people reads **You and 2 people you shared it with**. Its title, notes, summary, people's names and
chat are also stored encrypted, so they cannot be read from the database directly.

A meeting starts at **Only you** when you send the notetaker by hand. A meeting from your calendar starts where your
calendar rule puts it (see
[Send the notetaker to your meetings](/apps/arctic/send-the-notetaker#choose-who-imported-meetings-are-for)), or at your
company's default sharing, which is **Only you** until someone who can manage Arctic changes it.

Only the meeting's owner changes its level, adds people or makes a link.

## Change who can see it

1. Open the meeting and select **Share**.
2. Under **Who can see this**, choose the level. It is saved at once.

When a private meeting ends and colleagues were in the call, Arctic offers **Share with** your company at the top of the
meeting. Choose **No thanks** to keep it private; Arctic asks once.

## Add people

1. Select **Share**.
2. Under **Shared with**, type a name or an email address, or pick a colleague from the list.
3. Select **Share** beside the field. You can add up to 100 people, from your company or outside it.

A share lets someone view the meeting, nothing more: it does not invite them to the call or let them change it. They get
an email saying they have access (when email is set up on your server), with no content in it, and they sign in to read
the meeting. Someone outside your company needs a way to sign in to Arctic to open it.

## Share a link

1. Select **Share**.
2. Under **Link sharing**, select **Create link**.
3. Choose when it expires under **Link expires**: **Never**, **7 days** or **30 days**.
4. Select **Copy link** and send it.

Anyone with the link can open a read-only page without signing in. It shows the title, the date, the recording if there
is one, the short summary, the decisions, the action items and the topics. It never shows the notes or the transcript.

If Vulpes is connected and people from outside were invited, you can also tick **Also show it to** followed by their
names. They then find the meeting on the page they sign in to, once a colleague has let them in from Fennec. It is off
until you tick it, for every link you make. They get no email about it, and it goes when you revoke the link.

To cut off access, select **Revoke link**. The old link stops working at once.

## Send a copy

Under **Send a copy** in **Share**, choose **Copy as Markdown** or **Download .md**. A copy is the whole meeting as
text: the short summary, action items, decisions, links shared in the chat, the notes, the full transcript and the
chat. Check it before you send it on. It does not let anyone open the meeting in Arctic.

## Send a meeting to Fennec and Vulpes

When your server links Arctic to Fennec or Vulpes, Arctic sends them meetings shared with everyone at your company,
once the notes are written. There is no separate button: to send a meeting, set it to **Everyone at** your company.

- **Fennec** receives the title, the people on the invite, the summary (with its action items) and the full transcript,
  and files the meeting with your CRM records. It does not receive the written notes.
- **Vulpes** receives the notes and the summary, never the transcript. If someone who can manage Vulpes chose
  **Every call matched to a company** for its call notes, Vulpes also receives calls at any level that had someone on
  them whom Fennec files under a company.

Meetings at **You and the managers at** your company or **Only you** are not sent to Fennec. Changing a meeting back to
a narrower level, or deleting it, takes it out of Vulpes (unless Vulpes takes it as a call with an outside guest).
Fennec keeps the copy it already received. It takes each meeting once: changes made in Arctic after that do not reach
it.

## Troubleshooting

### A colleague cannot open the meeting

Check the level under **Share**. A meeting at **Only you** opens only for you and the people you added by name, not for the people invited to the call.

### The link asks for a password

Your server still has its shared password in front of Arctic. Anyone with the link also needs that password. Ask whoever
runs the server; see [Running Arctic](/self-host/running-arctic).

### The meeting is not in Fennec

Check that it is shared with everyone at your company and that its notes are written. Arctic sends it when both are
true. If neither is the problem, Arctic may not be linked to Fennec on your server.
