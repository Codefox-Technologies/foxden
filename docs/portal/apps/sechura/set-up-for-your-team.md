---
title: Set up Sechura for your team
type: task
order: 140
who: Can manage
mode: both
keywords: settings, people, guest, teams, roles, scim, working hours, notifications, api key, ai
---

# Set up Sechura for your team

This page lets a person who can manage Sechura set it up: people and teams, working hours, AI, the changes that wait,
and the connections to other systems.

## Before you start

**Settings** has three parts: You, Workspace and Server. A person who can use Sechura sees only the pages they may read.
Sechura asks you to confirm it's you before you change who gets in or what leaves, unless you signed in within the last
12 hours, and then takes you back to what you were doing.

## Add people

**When Foxden Admin manages people**, add them there and give each a level for Sechura. The first time they open
Sechura, their account is ready. A change of level there follows them here:

- A guest who becomes a member keeps their boards.
- A member who becomes a guest reaches only the boards they own or are named on, and is signed out.
- The last person who can manage Sechura is never made a guest.

**When Sechura runs alone**:

1. Open **Settings** › **People** and select **Add person**.
2. Give their name and email address, and choose **Member** or **Guest**. A guest sees only the boards they are named on.
3. Tell them where to sign in. Nothing is emailed.

An identity provider can add and remove members for you, under **Company directory (SCIM)** on the same page. It never
makes anyone a manager.

## Make teams

1. Open **Settings** › **Teams** and select **New team**.
2. Add its people. Automations, approvals and templates can then name the team, so the work goes on when a person leaves.

A **role bundle**, on **People**, names a group for column permissions, and can limit what its members do. It
never gives more, and never limits a manager.

## Set the workspace's hours

A new Sechura starts on the time zone set in Admin, or London where none is.

Open **Settings** › **Workspace** and set the name, time zone, first day of the week and currency. Then set the working hours
and holidays: service targets and schedules count by them.

## Choose what reaches you

Each person chooses for themselves. Open the bell and select **Notification settings**: which notices come by email, how
often a summary is sent, and which records you follow by yourself. While Sechura is connected to Admin, this opens
**Notifications** on [your profile](/run-your-company/your-profile) there.

Notices on this device and quiet hours are under **Settings** › **Security**, where the server has them set up.

## Name an owner for a board that has none

A board keeps running when its owner leaves or becomes a guest. Open **Settings** › **Workspace**, find
**Boards without an owner**, and choose a member under **New owner…**. A private board shows only its name there.

## Turn on AI

AI needs Foxden Admin, with AI set up there. A manager then turns it on under **Settings** › **Workspace**, after reading
where the data goes. It is off until then. **AI columns**, **AI steps in automations** and **Template drafts** each have
a switch of their own.

## Approve what waits

Open **Settings** › **Changes**. Each change says who proposed it and what it does. **Approve** it, or turn it down. A
manager decides on shared boards; on a private board, its owner does.

## Everything in Settings

| Page | Part | What it holds |
|---|---|---|
| **Profile** | You | Your name and picture, while Sechura is connected to Admin. |
| **Security** | You | Where you are signed in, notices on this device and quiet hours, and your API keys. |
| **Workspace** | Workspace | Name, time zone, currency, working hours, holidays, AI, archived boards, and boards without an owner. |
| **People** | Workspace | Who can sign in (a manager's; in Admin while Admin manages people). |
| **Teams** | Workspace | The teams work is given to. |
| **Client accounts** | Workspace | Your clients and their contacts (a manager's). |
| **Client portal** | Workspace | Sign-in, brand and addresses for clients (a manager's). |
| **Approval policies** | Workspace | Who must agree to what. |
| **SLA policies** | Workspace | How fast work is answered and finished. |
| **Documents and emails** | Workspace | The templates records are turned into. |
| **Sharing** | Workspace | Public links, public forms, and where a form may send people (a manager's). |
| **Changes** | Workspace | What was proposed, applied and undone. |
| **Mail and webhooks** | Server | Mailboxes, webhooks in, and signing keys for webhooks out (a manager's). |
| **Activity log** | Server | Who did what, and when (a manager's). |
| **Sign-in** | Server | How people sign in while Sechura runs alone (a manager's). |
| **Updates** | Server | The version running, while Sechura runs alone (a manager's). |

## Connect an agent or a script

An AI assistant works in Sechura through Foxden's own connection: see
[Sechura's agent tools](/connect/sechura-agent-tools). For a script, each person makes an API key under **Settings** ›
**Security**, either **Read and change** or **Read only**. A key reaches what its person reaches, at up to 120 calls a
minute. Deactivating the person stops it.

## Troubleshooting

### Someone signed in and sees no boards

The boards are private or for managers, or the person is a guest. Add them to a board by name.

### A member's change does not show

It waits under **Settings** › **Changes** for the board's owner or a manager.

### "AI isn't set up on this server"

Sechura is not connected to Admin. Connect it, then turn AI on.
