---
title: Set up Culpeo for your team
type: task
order: 50
who: Can manage
mode: both
---

# Set up Culpeo for your team

This page takes someone who can manage Culpeo through getting colleagues answering: the first account, people and the
inboxes each one sees, Slack, and keeping an eye on the queue.

## Before you start

- You can manage Culpeo. Its **Settings** appear in the rail only for people who can manage it.
- At least one inbox exists. See [Put the chat on your website](/apps/culpeo/add-the-chat-to-your-website).

## Get the first account

**When Culpeo is connected to Foxden Admin**, people sign in with the company sign-in once the Owner gives them Culpeo in
Admin. When your server lets Admin manage Culpeo's people, whether each person **can use** or **can manage** Culpeo is
set in Admin too; see [Give people access to the apps](/run-your-company/people). Otherwise every new account starts as
**Can use**, and someone who can manage Culpeo changes it.

**When Culpeo runs alone**, there is no sign-up page. The server's installer prints a setup link. Open it, enter your
**Name**, **Email** and a password of at least 12 characters, and you are signed in as the first account, which can
manage Culpeo. The link works only while nobody has an account. Ask whoever runs the server for it, or see
[Running Culpeo](/self-host/running-culpeo).

## Add people

When Culpeo runs alone, or Admin does not manage its people:

1. Open **Settings**, then **People**.
2. Under **Add a person**, enter the **Name** and the **Email**.
3. Type a **Temporary password** of at least 12 characters, or select **Generate**.
4. Choose the **Role**: **Can use** or **Can manage**.
5. Select **Add a person**. The person appears in the list.
6. Give the person their password yourself. Culpeo sends no invitation email.

A person who forgets their password selects **Forgot your password?** on the sign-in page, enters their email and gets
a link to choose a new one. The link works once and for an hour, and using it signs the account out everywhere. The
link shows only when your server can send email, and only people who have a password in Culpeo can use it; people who
sign in through Admin change their password there.

To change someone's level later, choose **Can use** or **Can manage** in the **Role** column of their row.

When Admin manages people, this tab is called **Inboxes**, and people are added and given their level in Admin. The
tab's description says whether switching people off happens there too or stays here.

## Give each person their inboxes

People who can use Culpeo see only the inboxes they are given. People who can manage it see **All inboxes**.

1. Open **Settings**, then **People** (or **Inboxes**).
2. On the person's row, under **Inboxes**, tick the inboxes they should answer. The change is saved at once. The
   boxes can be ticked only for someone whose status is **Active**.

Inbox access is always set here, even when Admin manages who can sign in. Someone with no inbox sees an empty queue.

## Switch someone off

1. On the person's row in **Settings** › **People**, open the actions menu and choose **Disable**.
2. Confirm with **Disable**. Their sessions end at once; the account and its history stay.

To let them back in, choose **Enable** in the same menu. The last person who can manage Culpeo cannot be disabled or
changed to **Can use**.

## Mirror an inbox in Slack

Your team can follow conversations in Slack. Open **Settings**, then **Slack**, and choose for each inbox under **Slack
delivery**:

- **Off**: nothing goes to Slack.
- **Incoming webhook (notifications only)**: one message in a Slack channel for each conversation that needs people.
  Paste the **Webhook URL** from your Slack app. Nothing comes back from Slack.
- **Slack app thread (a thread per conversation)**: Culpeo posts a thread through your own Slack app. Connect the app
  under **Slack app** first, paste the **Channel link**, then choose **Open a thread for** and **Replying from the
  thread**: off (read-only), a message goes to the visitor, or a message is kept as an internal note.

On a Culpeo whose address starts with `http://`, Slack cannot send events to it, so **Slack app** offers only Socket
Mode: Culpeo's worker opens the connection to Slack itself, and you paste an app-level token in place of the two Request
URLs.

Under **What leaves for Slack**, choose the full text, a summary written by the agent (Slack app threads only, and only
in an inbox where the agent is set up), or metadata only, and under **Mention when people are needed**, who Slack
should alert. Anyone in the Slack channel can read what you send there. Only a member of the Slack workspace the app is
in, whose Slack email matches an active Culpeo account with access to that inbox, can reply or press the buttons.

## Keep an eye on the queue

- **Overview** shows the queue right now, who is carrying it, where conversations arrive from and what the agent did,
  for today, 7 days or 30 days (UTC).
- **People** shows each teammate's **Open** conversations and, of those, how many have a visitor waiting over an hour
  (**Waiting 1h+**), with their **Replies**, **Notes** and **Resolved** over the last 7 days.
- **Channels** shows each inbox's agent: **Off**, **Drafts replies**, **Answering**, **Auto suspended** or **No model**.

## Export your data

Open **Settings**, then **Data export**, and select **Download data export**. You get one JSON file with every inbox,
contact, conversation, message and tag, and your knowledge sources with their original files. Attachments' files, the
agent's runs and the activity history are not in it. Each export is recorded, and shows on Admin's **Activity** page
when Culpeo is connected to Admin.

## Troubleshooting

### Nobody can manage Culpeo after connecting it to Admin

New accounts start as **Can use** unless Admin manages Culpeo's people. Ask the Owner, or whoever runs the server, to
give one person the manage level; see [Running Culpeo](/self-host/running-culpeo).

### Forgot your password? is missing from the sign-in page

Your server cannot send email yet. Ask whoever runs it to switch email on; see [Set up outgoing email](/self-host/email).

### The temporary password is refused

Culpeo needs at least 12 characters, even though the form's hint says eight.

### A colleague's queue is empty

They have no inbox yet. Tick their inboxes in **Settings** › **People** (or **Inboxes**).
