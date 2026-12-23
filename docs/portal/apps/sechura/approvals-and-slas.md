---
title: Set approvals and service targets
type: task
order: 80
who: Can manage
mode: both
keywords: approval policy, sla, response time, resolution, business hours, holidays, escalate
---

# Set approvals and service targets

This page lets you say who must agree to something before it goes on, and how fast work must be answered and finished.

## Write an approval policy

1. Open **Settings** › **Approval policies** and make a policy for one type of record.
2. Add its steps. In a step everyone can be asked at once or one after another. Say how many must approve, and give a
   step a condition if it applies only sometimes, such as above an amount.
3. Choose who approves: a person, a team, everyone with a role, a person named on the record or on a linked record, the
   client's contacts, or an address outside your company.
4. Under **When nobody decides**, set when to remind, who to escalate to, and when to give up.
5. Under **Edits that ask again**, choose the fields whose change makes an approval start over.

Then write an automation with the step **Ask for approval**, such as when an order moves to a stage. See
[Automate a board](/apps/sechura/automations).

## Decide on a request

1. Open **Home**. What you are asked to decide is under **Waiting on you**.
2. Open the record, read it, and select **Approve** or **Reject**. You can give a reason.

If the record changed while you read it, Sechura asks you to look again before your answer counts. What you asked others
for is under **You asked for**.

## Ask someone outside

An approver with an address outside your company gets an email with one link to approve and one to reject. Each works
once, and stops at the approval's deadline or after seven days, whichever is sooner. They see only the fields and files the
board shows clients. This needs the client portal on, and a board that is not private.

They can read [Approve a request from an email](/apps/sechura/approve-from-an-email). If a link went to the wrong
person, select **Revoke emailed links** on the record.

## Set a service target

1. Set the working hours, time zone and holidays under **Settings** › **Workspace**.
2. Open **Settings** › **SLA policies** and select **New SLA policy**. The record type needs a status column.
3. Set the hours to respond, to resolve, or both. Each clock counts business hours or every hour.
4. Say what the clock starts from, and what counts as a response.
5. Choose when to warn, as a share of the target. It warns at 75% unless you change it.
6. If several policies could match a record, give each a rank. The lowest that matches is used.

A record under a policy shows its clock on its card. **Home** lists those close to being missed under **SLAs at risk**,
and an automation can start when one is close or missed.

## Troubleshooting

### Nobody is asked to approve

A policy asks nobody by itself: an automation, or a person, asks. Check that the automation that asks is **Live**.

### The outside approver's link has expired

Ask for the approval again. A new request sends new links.

### "An SLA needs a record type with a status field."

Add a status column to the board first.
