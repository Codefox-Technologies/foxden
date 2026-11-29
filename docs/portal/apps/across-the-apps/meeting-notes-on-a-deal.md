---
title: Put a meeting's notes on a Fennec deal
type: tutorial
order: 20
who: Can use
mode: connected
needs: Arctic and Fennec on one server and connected; AI for the notes
---

# Put a meeting's notes on a Fennec deal

This tutorial shows you how a meeting Arctic records reaches Fennec: its summary, transcript and follow-up tasks land
on the contact you met and on their open deal, with no copying. It also shows the one choice that decides whether a
meeting goes at all: its sharing.

## Before you start

- Arctic and Fennec are on the same server and connected. On Foxden Admin's **Server** › **Products** page, under
  **How your products work together**, **Meetings in the CRM** shows whether the link works. If it does not, the Owner
  selects **Connect the products** there.
- AI is on in Admin, so Arctic writes the meeting's notes, summary and action items. Arctic sends a meeting to Fennec
  only once they are written. See [Turn on AI and watch what it costs](/run-your-company/ai).
- The people you meet are contacts in Fennec, with the email address they use for the meeting.

## 1. Know which meetings go to Fennec

Arctic sends Fennec only a meeting shared with the whole company, at the level called **Share with members**. On a
meeting, Arctic shows that level as **Everyone at** and your company's name. A meeting that is **Private** (**Only
you** on a meeting) or **Share with managers only** never leaves Arctic.

If a meeting Fennec already holds is deleted in Arctic, or its sharing is lowered below **Share with members**
(to **Private** or **Share with managers only**), Arctic tells Fennec and Fennec removes the meeting from the contact
and the deal: the summary, the transcript and the activity on the timeline. Follow-up tasks already created from its
action items stay, because someone may have started on them. Sharing the meeting with the company again brings it
back to Fennec as a new meeting, and its action items become tasks again.

A new meeting starts **Private** unless someone chose otherwise. Two settings in Arctic change that for meetings
imported from your calendar from then on:

- your own rule, under **Who imported meetings are for** in Arctic's calendar settings;
- the company's default, **Default sharing for new items** on Arctic's **Company** settings, which someone who can
  manage Arctic sets.

Meetings already recorded keep their level. The levels are explained in
[Sharing](/run-your-company/sharing).

## 2. Share the meeting with the company

For a meeting that is not shared with the company yet:

1. In Arctic, open the meeting.
2. Select **Share**.
3. Choose **Everyone at** your company's name.

You can do this before the meeting or after it. A meeting shared after its notes were written goes to Fennec when you
share it.

## 3. Hold the meeting

Arctic joins, records and transcribes the meeting as usual; see [Arctic](/apps/arctic/). Once its notes are written,
Arctic sends the meeting to Fennec. Nothing goes when the call ends.

An imported recording reaches Fennec the same way (see [Import recordings](/apps/arctic/import-recordings)). It has no
call to read people from, so name them when you import: the email addresses you type under **People in this meeting**
are the ones Fennec matches.

## 4. Find it in Fennec

Fennec matches the meeting to its contacts by the email addresses of the people from outside your company on the
meeting. For each contact it finds:

- the meeting appears on the contact's open deal, or on the contact when they have no open deal, with the meeting's
  summary, the transcript, who took part and how long it lasted;
- if the contact is a lead Fennec is still working, the recorded meeting can move the lead to **Meeting held**; see
  [Work your leads](/apps/fennec/work-your-leads#book-a-meeting-and-record-what-happened).

Each action item in the summary becomes one follow-up task, once, on the deal of the first matched contact who has an
open deal. Other contacts' deals get no tasks.

Fennec takes each meeting once, so you never see it twice. Changes made in Arctic after that, such as notes written
again, do not reach Fennec.

People Fennec does not know are left out. A meeting never creates a contact: a person becomes a lead only when
someone decides they are one.

## 5. Find it in Vulpes

When Vulpes is on the server, **Meeting notes in the Library** on Admin's **Products** page connects it to Arctic.
Once someone who can manage Vulpes has chosen an agent under **Settings**, **Brain**, **Who it acts as**, each call
with people from a client on it becomes call notes in the **Calls** folder of that client's space, which Vulpes can
search and answer from. See [Set up Vulpes for your team](/apps/library/set-up-for-your-team#let-the-brain-work). The
transcript stays in Arctic: Vulpes gets the summary and the notes.

## Bookings become leads too

A guest who books a time through one of your Arctic booking links arrives in Fennec as a lead, through the same link,
when that booking link has **Create a lead in your CRM** switched on. It starts off; see
[Send the notetaker to your meetings](/apps/arctic/send-the-notetaker#let-people-book-a-meeting-with-you). There is no
reply task for the lead, because the meeting is already in the diary.

## Troubleshooting

### The meeting is not in Fennec

1. Check that the meeting is shared with **Everyone at** your company.
2. Check that the person you met is a Fennec contact, with the email address the meeting used. People from inside
   your company are never matched.
3. Check **Meetings in the CRM** on Admin's **Products** page.
4. Check that the meeting has notes in Arctic. Arctic sends it only once they are written, so with AI off in Admin it
   never goes. Turn AI on, then select **Enhance now** on the meeting's **Notes** tab.
