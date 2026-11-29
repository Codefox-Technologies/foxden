---
title: Work your leads
type: task
order: 30
who: Can use
mode: both
---

# Work your leads

This page shows you how to bring leads into Fennec, work them through the lead stages, and convert the good ones into
opportunities.

## Before you start

- You can use Fennec.
- To log email and meetings from your own mailbox, connect it first: see
  [Connect your mail and calendar](/apps/fennec/contacts-and-companies#connect-your-mail-and-calendar).

## Know where leads come from

Leads reach **Leads** in several ways. The **Channel** column says which:

- **Website**: a form on your website or a Pampas form sends each enquiry to Fennec. A second enquiry from the
  same person folds onto their open lead instead of making a new one.
- **Outbound**: your team found the person, through a Lusha capture, prospecting or an accepted **Acquisition**
  prospect (Acquisition is off unless your server switches it on, see
  [Running Fennec](/self-host/running-fennec#acquisition-off-on-a-new-install)).
- **Manual**: someone pressed **+ New lead**, or an AI assistant added it.
- **Import**: a spreadsheet brought in with **Import CSV**.
- **Referral**: a partner introduced the person.

A lead from a form or another channel goes to whoever your team's routing names. If nobody is named, it stays
unassigned until someone takes it. A new lead from a form also gets a **First response** task, due by the end of the
next business day unless your team has set another deadline.

## Add a lead by hand

1. Select **Leads**, then **+ New lead**.
2. Fill in **Name**, **Company**, and an **Email**, a **Mobile** or an **HQ / switchboard** number, plus the other
   fields you know.
3. Select **Create lead**. You own the lead.

## Import leads from a spreadsheet

1. Select **Leads**, then **Import CSV**.
2. Under **When someone is already here**, choose **Skip them** or **Fill their empty fields**. Pick this first:
   choosing the file imports it.
3. Select **Choose a CSV file**, or drop the file on it. The file needs a header row and, on each row, a name and an
   email or mobile. Fennec imports it at once, matching columns by their headings and ignoring any other column, then
   reports **New leads**, **Already in your CRM** and **Missing or invalid details**.

Each imported row becomes a lead owned by you, without a first-response task. A row with the same email or mobile as
someone Fennec already holds, or the same person at a matching company, is not added twice. A file holds up to 2 MB
and 10,000 rows.

## Work a lead through the stages

Open a lead to see its stage bar, its timeline, and tiles for the next meeting, touchpoints, last touch and open tasks.

1. Select **Log activity** to record a call, an email, a message or a note. Pick an **Outcome** for a call if there
   is one.
2. Move the lead on: select **Move to** with the next stage's name, for example **Move to Attempted**. The move happens
   at once. To jump to another stage, select **Change stage** and pick it; a move to **Meeting held** asks for the
   meeting's day, and a move back asks first. A logged call or email moves a **New** lead on by itself unless your team
   has switched that off.

## Book a meeting and record what happened

1. On the lead's **Meetings** card, select **Add meeting**.
2. Fill in the **Date and time**.
3. Select **Add the meeting**. The lead moves to **Meeting booked**.
4. After the meeting date, Fennec asks for the outcome: select **Record the outcome**.
5. Say whether it happened, was a no-show or was moved. "A calendar booking does not confirm attendance."

When your calendar or Arctic is connected, Fennec moves leads to **Meeting booked** and **Meeting held** from the
meetings it sees. This is on for a new install; a person who can manage Fennec turns it off under **Options**, in
**Let the calendar move a lead's stage**.

If a link from Pampas or Arctic opens **Not filed yet**, Fennec has not made the record. It files a form response
within a minute or two of it arriving, and a meeting within a minute or two of it ending, and only when one of the
people on it is already known in Fennec. Select **Try again** shortly.

## Park, disqualify or reopen a lead

- To park a lead, move it to **Nurture**. It waits there until you come back to it; booking a meeting brings it back
  into the working stages.
- To take a lead out of the work, select **Disqualify**, pick a **Reason**, add a **Note (optional)**, and confirm. The
  stage it reached is kept for reporting.
- To bring a disqualified lead back, select **Reopen**, say **What changed**, choose the stage it **Goes back to**
  (**New**, **Attempted** or **Contacted**), and confirm. The disqualification stays in its history. **Reopen** shows
  only when the lead's disqualify reason is marked **Can reopen** and the person is not Do Not Call. On a new install,
  only **No response** reopens; a person who can manage Fennec marks other reasons in **Edit list…** beside the reason
  picker.

To act on many leads at once, tick them in the list and use **Assign to…**, **Move to stage…** or
**Disqualify selected**.

## Convert a lead into an opportunity

1. On the lead's page, select **Convert**. The button shows once the lead reaches a stage that converts, and opens
   **Convert to Opportunity**.
2. If the company already has an open opportunity, choose **Add to** that opportunity, or **Create a new opportunity**.
3. For a new opportunity, check the **Opportunity title** and **Company**, pick the pipeline and stage, and add the value,
   owner and close date.
4. If other people were at the meeting with this lead, tick them under **Also from the meeting** to put them on the same
   opportunity.
5. Select **Convert to Opportunity**, or **Add to opportunity** when you picked an open one. Fennec opens the
   opportunity, and the person becomes a contact on it.

## Work your tasks

Tasks are the calls and emails you owe, each tied to a record. They come from **New task**, from a record's follow-up,
from new leads (the first-response task) and from your team's automation rules.

1. Select **Tasks**. The menu shows a red count when any of yours are overdue.
2. Pick a tab: **Open**, **Overdue**, **Today**, **Upcoming**, **No date**, **Done** or **Dismissed**.
3. Select **Mark done** when a task is finished, or open it to reschedule it or hand it to a teammate. A
   first-response task keeps its due date: "The first-response SLA sets this date."

The bell at the top of the page collects the rest: "New leads, tasks coming due, missed calls, opened documents and
anything that needs you land here."

## Troubleshooting

### There is no Convert button

The lead is at a stage that does not convert, such as **New**. **Convert** appears once the lead reaches a stage that
converts: move it there, then convert. A person who can manage Fennec decides which stages convert.

### An imported file is refused

"The CSV needs a header row and at least one data row" means the file is empty or has no header. Once your team's lead
sources are saved in Settings, a row naming a source that is not on the list is refused too: fix the source in the file,
or ask a person who can manage Fennec to add it under **Picklists**.

### Imported people do not show in Contacts

That is the list's default filter: "A person shows in Contacts once they are on an opportunity." To see everyone, set
the **People** filter to **Everyone**. To work new people, import them on **Leads** and convert them when they are
ready.

### A lead has no first-response task

Leads you import never get a first-response task. On a new install, only new leads from a website form or a referral
get one, so leads you add by hand do not.
