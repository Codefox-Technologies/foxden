---
title: Run outreach
type: task
order: 50
who: Can use
mode: both
keywords: sequence, cold email, prospecting, cadence, whatsapp, linkedin
---

# Run outreach

This page lets you write to people one at a time from your own mailbox: a sequence of a few emails, a call, a WhatsApp
message and a LinkedIn note, stopped the moment they answer. Outreach is under **Outreach** in the rail: your sequences, and
**To do by hand**.

## Before you start

- Each member who writes has an outreach mailbox, connected under **Settings** › **Outreach**: a Google or Microsoft
  mailbox (asked in a consent of its own, to send that member's outreach mail and read its replies), or another mail
  server by IMAP and SMTP. Outreach mail goes from outreach domains apart from the company's own, and each domain and
  mailbox is checked before use.
- Call and WhatsApp steps need Swift linked to Fennec. Call steps need Cape linked
  too, and WhatsApp steps Culpeo with its WhatsApp number connected.

## Write a sequence

1. Open **Outreach** and select **New sequence**. Start from a shape (new site openings, after a demo request, lost
   deals six months on, after an event, a warm follow-up), or from nothing. It is a draft until a person who
   can manage Swift starts it.
2. Add steps, 1 to 12, each a number of business days after the one before (up to 30). The first step is an email or
   a LinkedIn step.

   | Step | What happens |
   |---|---|
   | Email | Plain text with merge fields (`{{first_name\|there}}`), up to 2,000 characters, from the member's mailbox. It starts a new thread or answers in the first email's thread, and can try up to two more versions. `{{booking_link}}` adds the sender's own Arctic booking link. |
   | Call | Puts the person on a call list in Cape, with the note the caller reads. |
   | WhatsApp | Sends an approved template from Culpeo's WhatsApp number, with its variables filled. |
   | LinkedIn | A connection note (up to 300 characters) or a message (up to 1,900), done by hand: it waits under **To do by hand**. A message opens only once the member records that they are connected. |
   | Task | Something for the member to do, under **To do by hand**. |

3. Choose the mailboxes the mail comes from (1 to 10; a person keeps the one they started with), the hours it may go
   in, read in each person's own time zone, and whether its emails count opens and clicks. Both are off by default,
   for deliverability.
4. Read **Before it starts**. **Save** keeps the draft; starting it, or publishing a change, lets its mail go. A live
   version is never edited in place: a change is a new version.

## Add people

Add people to a sequence with **Add people** on its page, or from a journey's **Add to outreach** step. **Add people**
has three steps:

1. **Pick**: search your people by name, address or company.
2. **Check**: Swift reads each person against your rules for their country. Those who **Can be reached** say on what
   basis; those **Left out** say why.
3. **Lines**: **Their first message** as it would go, with a first line of your own for a person, up to 300 characters,
   if you want one. The studio can draft it.

A sequence takes the number of new people a day you set, from 1 to 200. A batch an agent added waits for a person to
let it in.

## Follow a sequence

A sequence's page shows how far its people got, the latest replies, the health of its sending, and its people with where
each one is. When an email has several versions, **Keep only** ends the trial with the one you choose. Anyone who can
use Swift can pause a sequence; a person who can manage Swift resumes or archives it. **Duplicate** copies it as a
draft.

## What Swift knows about a person

Select a person's name on a sequence to see the reasons to write to them now, their country and the rule for it, and
whether their address can receive mail. Add a reason of your own, correct the facts, check the address, or leave them
alone, which stops all email to them. A reason is kept for 60 days. A UK company can be checked against Companies House.
To find new people, search Fennec's data provider in Fennec: whoever comes in there can be added here.

## To do by hand

**To do by hand**, on the Outreach page, lists the LinkedIn notes, calls and tasks your sequences ask of you, today and
overdue: **Mine**, or everyone's. For a LinkedIn note, **Copy the note** and **Open their profile**, then say you sent
it. Do each, or skip it, and record what came of it.

## Replies and stops

A reply stops that person's sequence and waits in the **Inbox**, in its outreach queue, where it can be labelled,
assigned and answered. An answer an agent drafted waits for the member or a manager to send it.

A no stops all email to that person, newsletters included: their address goes on **Do not mail**, and Fennec is told while
it is linked. That holds for the stop link, a reply that asks to stop, **No** on the page of the one ask, and **They said
no: stop all email** on a reply. While AI sorts replies, a clear no ("No thank you", "Not interested") counts too; "not
now", the wrong person, a question or an away message does not. A no AI read says so on the reply and on **Do not mail**,
where a manager takes the address off if AI read it wrong.

A person a manager took off **Do not mail** by hand can be added to a sequence again. Coming off any other way (they signed
up again, or Fennec allowed their email) lets newsletters go to them, and does not open them to outreach.

A person's sequence stops for any of these, shown on their row: **Replied**, **Booked a meeting** (through the
sender's Arctic booking link), **Asked to stop**, **On the do-not-mail list**, **Their address bounced**, **Someone at
their company replied**, **In a deal now**, **Talked on the phone**, **No longer in Fennec**, **Their mailbox was
removed**, **Left out by a rule**, **Stopped by a rule**, **Stopped by a person**, **Taken out of the sequence**, or
**No answer to the one ask**. A stop takes effect within a minute, and stopping is never held.

With Culpeo linked, an outreach email waits while support is talking to its person: **Wait while support is talking to
someone**, under **Settings** › **Outreach**.

## Rules by country

Under **Settings** › **Outreach**, **Rules by country** say, for each country (read from the person's in Fennec), which
channels may be used, on what basis, and what a message must carry. Tightening a rule applies at once, from the screen
or a tool. A change that allows more is a manager's, on the screen, and every change is recorded. The domains, the
mailboxes, their warm-up days and the pace mail keeps are on the same page.

A person who can manage Swift removes a mailbox with **Remove**, on the mailbox's own page. Swift deletes its password
and tokens, it sends and reads nothing more, and anyone waiting on it waits for another mailbox. With Foxden Admin, a
Google account removed here stays connected in your other apps.

## Calls through Cape

A call step puts the person on that step's call list in Cape (Cape makes the list the first time). Swift sends the
person's Fennec contact, name, company and the note the caller reads, never a number: Cape reads the numbers from
Fennec itself. Before each dial from such a list, Cape asks Swift whether the person is still in the sequence, and
refuses the dial when Swift says no or does not answer. What came of the call (its outcome) comes back to Swift and
shows on the person's step; a call wrapped as a booked meeting counts among the meetings booked. When Cape cannot take
someone (no number in Fennec, a number Cape may not call), its reason shows on the person's step.

## WhatsApp through Culpeo

A WhatsApp step sends one of the approved templates of Culpeo's WhatsApp business account to the person's Fennec
contact; Culpeo reads the number from Fennec. Before each try, Culpeo asks Swift whether the step is still on, and sends
nothing when Swift says no or does not answer. What came back reaches Swift: the person wrote, opted out, agreed, a
template went or failed (with Meta's code), or a template was paused. Meta does not deliver marketing templates to
United States numbers: use a utility template there, or skip the step.

## Sequences from Fennec

Fennec no longer sends sequences of its own. A Fennec that ran them hands them over to Swift once, by a manager's
start on the Outreach page: each sequence arrives as a draft, and the people who were in it wait until someone starts
it. From then on Fennec's automation enrols and stops people through Swift.

## With an agent

The `growth-outreach` toolset reaches sequences, prospects, outreach mailboxes and domains, replies, rules and
tasks. An agent can write a sequence (`create_sequence`, `check_sequence`), add people to it (`add_to_sequence`), and draft an
answer to a reply (`draft_outreach_reply`); starting a sequence, letting a batch in and sending an answer wait for a
person while the hold is on.

## Troubleshooting

### Someone was refused at admission

Their row says which rule refused them. The rule for their country is under **Settings** › **Outreach**.

### A call step says Cape could not take the person

Cape's reason shows on the step: most often the person has no number in Fennec, or Cape's calling rules do not allow
the number. See [Cape, the call centre](/apps/cape/#calling-out-the-limits).
