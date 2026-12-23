---
title: Automate a board
type: task
order: 60
who: Can use
mode: both
keywords: trigger, recipe, schedule, webhook, repeating, run, failed
---

# Automate a board

This page lets you write a rule that does something by itself, such as telling an owner the day before a task is due.

A person who can use Sechura writes an automation and proposes it. It starts to run once the board's owner or a manager
approves it: a manager on a shared board, the owner on a private one.

## Write an automation

1. On the board, select **Automate**. Or open **Automations** in the rail.
2. Take a recipe under **Start from a recipe**, or start from nothing.
3. Under **When**, choose what starts it.
4. Under **Only if**, add conditions, all or any of which must hold. Leave it empty to run every time.
5. Under **Then**, choose what happens. **Add a step** for each further thing.
6. Name it and save it.

### What can start one

- A record is created, changes, moves stage, or comes to match a condition.
- A date is reached, nothing has changed for a while, or a schedule comes round.
- Someone presses a button on the record.
- An approval is resolved, a service target is close to being missed or is missed, or time is logged.
- An email arrives, or another system calls a webhook.
- Something happens in another app: a deal moves stage or is won, a lead is created, a meeting ends, a document is signed
  by everyone, a call is wrapped up. These come through Foxden Admin, so they need Sechura connected to it.

### What it can do

It can set or clear a field, move the record, assign someone, notify people in the app or by email, create a
record, add a checklist, send an email, call a webhook, ask for approval, make a document, wait, archive the record, ask
AI, or repeat steps for each linked record.

## See what it did

Open the automation. Each run lists its steps, what each one did, and why it stopped if it did. **Resend** sends a failed
step again, and **Cancel run** stops one that waits. The **Needs attention** list on **Automations** collects the runs
that need a person.

| State | What it means |
|---|---|
| **Live** | It runs. |
| **Failing** | Its latest runs failed. Open it to see why. |
| **Not started** | It is saved and does not run. Select **Check and start**. |
| **Archived** | It is put away and does not run. |

A change to an automation makes a new version. Runs already under way finish on the version they began with.

When a change to automations waits for a person's yes, **Automations** says so at the top, with **Review**.

## Repeat a record

For a record that comes back on a rhythm, such as a monthly report, you need no automation: open the record and
choose **Repeat…**. The **Automations** page lists the repeating records, where you can stop one or restart it from now.

## Limits

- An archived board is quiet: its dates, schedules and repeating records start nothing until it is restored.
- An automation that sets off another stops after five in a row.
- A step that repeats takes up to 500 records.
- Text written by AI does not leave in an email or a webhook until a manager allows it for that automation, with
  **Allow sending AI text**.

## Troubleshooting

### It never runs

Check that it says **Live**, then read **Only if**: a condition that does not hold makes no run. If it starts from another
app, check that Sechura is connected to Admin.

### A step failed

Open the run. A step fails when the field it sets has gone, when nobody holds the role it assigns to, or when the server
cannot send email. Put that right, then **Resend**.
