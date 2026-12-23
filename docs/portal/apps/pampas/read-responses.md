---
title: Read and export responses
type: task
order: 40
who: Can use
mode: both
---

# Read and export responses

This page shows you how to read a form's responses, deal with suspected spam, see the summary, export everything as
a CSV file, and delete or restore a response.

## Before you start

- You can use Pampas.
- The AI summary and the AI brief need AI set up in Foxden Admin, and **Allow AI features** on for the form under
  **Share**. On a password-protected form it starts off until you turn it on. Deleted responses are never sent to AI.

## Find a response

1. Open the form and select **Responses**. The newest response is at the top.
2. Narrow the list:
   - **Status**: **All**, **Suspected spam** or **Deleted**.
   - **Verified**: **Email-verified** answers came from invited people who entered an email code.
   - **Search answers**, and a date range.
3. Select a response to open it.

A response shows its **Answers**, the **Details** (the version it was answered on, how long it took, and
**Hidden fields, as sent** and **UTM, as sent** from the link), and **Deliveries**: what was sent where, and whether
it arrived. If the respondent edited their answers, **Revisions** keeps the earlier answers, newest first. Answers sent
in test mode carry a **Test** mark.

## Review suspected spam

Pampas flags an answer as **Suspected spam** when the hidden trap field was filled, when it was submitted faster than
the minimum fill time, or when it used a disposable email domain. The respondent is never blocked. Instead the
answer is held back from the form's destinations until you decide.

1. Select **Status** › **Suspected spam**.
2. Open a response. It says why it was flagged.
3. Select **Accept response** to clear the flag. Its held deliveries go out to the form's destinations now.
4. Or select **Reject as spam**. The response is deleted and its held deliveries never go out. You can restore it
   from **Deleted** for 30 days.

## Read the summary

On **Responses**, select **Summary** for the form at a glance: **Completion rate**, **Median duration** and where people drop off, then a
chart for each question. A 0 to 10 opinion scale shows its NPS. Questions that are no longer on the published form
are under **Earlier versions**.

With AI on, select **Summarise responses** for a written summary: **Themes**, **Outliers** and a line **By
question**, each citing the responses it comes from. Select **View cited response** to read one.

## Brief one response with AI

1. Open a response.
2. Under **AI brief**, select **Brief this submission**. Pampas writes a short brief that cites the answers.
3. Select **Copy as Markdown**, or select **Attach to its lead** to add it to the person's open lead in Fennec. If
   that lead was converted or disqualified, Fennec opens a new lead with the brief.

## Export to CSV

1. Open **Responses**.
2. Select **Export CSV**. Pampas prepares the file and downloads it.

The export holds every submitted response that is not deleted. When you narrow the list with a search, the **Verified**
filter, a date range or **Suspected spam**, the button reads **Export filtered CSV** and the file holds only the
responses the list shows. On **Deleted** the button is greyed out: deleted responses are never exported, so switch the
list to **All** first. Suspected spam and test answers are included and marked in their own columns. There is one
column per question key, plus **Submitted at**, **Status**, **Verified email**, the five UTM columns, **Duration
(seconds)**, **Version**, **Suspected spam**, **Test response** and **Response ID**. A question a later version removed
keeps a column after the others while any response still holds an answer to it. A file upload or signature becomes a
link that works for seven days.

Deleting a response removes the form's ready exports at once, because they could still hold it. Export again afterwards.

## Delete and restore responses

1. Open a response and select **Delete response**, or tick several in the list and select **Delete**.
2. Confirm. The response leaves the list, the summary and exports at once, and deliveries not yet sent are
   cancelled.

To bring one back, select **Status** › **Deleted**, open it and select **Restore**. Deleted responses stay there for
30 days, then they are removed for good. Responses a respondent deleted from their own private link are there too.

Responses older than the form's retention period are deleted by Pampas without going through **Deleted**.

## Troubleshooting

### "No responses to export"

The form has no submitted responses yet, or every one is deleted. Answers people started but did not send are not
responses.

### The export button is greyed out

The list is on **Deleted**. Switch **Status** to **All** to export.

### "The export is taking too long"

Large exports run in the background. Select **Retry export** in a few minutes.

### A file link in the CSV says "expired" or no longer opens

File links in an export last seven days, and a file past the form's file retention period is gone. Export again for
fresh links.

### The summary has no written part

AI is not set up on this server, or **Allow AI features** is off for this form under **Share**. The counts and charts
still show.

### "This response can no longer be restored"

Its 30 days in **Deleted** are over, and it has been removed for good.
