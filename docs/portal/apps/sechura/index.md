---
title: Sechura, the work app
type: concept
order: 80
who: Everyone
mode: both
---

# Sechura, the work app

This page explains what Sechura is, who works in it, and the ideas every other Sechura guide builds on.

Sechura (Sechura Work on its own screens, **Work** in the menu the apps share) is where a team keeps its projects and
its boards. A board holds records: tasks, jobs, orders, tickets, or whatever you call them. Automations move the
routine parts along, approvals and service targets keep the promises, and a client portal shows clients the part that
is theirs.

## Who uses it

| Level | What they do in Sechura |
|---|---|
| **Can use** | Works on records on the boards they reach, starts projects, logs time, exports, and proposes changes to how boards and automations are set up. |
| **Can manage** | Everything above, plus creating boards at once, approving proposed changes, installing templates, client accounts, public links, policies, people and the server's settings. |
| **Guest** | Works on records, only on the boards they are named on. A guest proposes nothing and exports nothing. |

The **Owner** of your company manages every connected app, Sechura included. When Foxden Admin manages people, the
level each person holds there is their level in Sechura.

Clients are not members. A client signs in to the [client portal](/apps/sechura/client-portal), and never sees the rest of
Sechura.

## Who sees a board

The level says what someone may do in Sechura. The board says who reaches its records.

| The board is shared with | Who reaches it |
|---|---|
| **Everyone in the workspace** | Every member. A guest only when added by name. |
| **Managers and people added** | People who can manage Sechura, and those added by name. |
| **Only people added (private)** | Its owner and the people added. A manager who is not added cannot open it. |

A person added to a board may be given less than full editing: **Edit everything**, **Edit content**, **Edit what's
assigned to them**, or **View and comment**. Lists, search, dashboards, exports and agents all follow the same rule, so
nobody finds in a search what they could not open.

## The rail

| Row | What it holds |
|---|---|
| **Home** | Your work across every board, to tick off as you finish it. What waits on you, what you asked others for, and today in your other apps. |
| **Projects** | Every board you can open, with what is late first, by time or by person. |
| **My time** | The hours you logged, week by week, and what you are booked on. |
| **Add new** | A project, a board, a dashboard, an automation, a start from a template, and folders. |
| **Favourites** | The boards you starred. |
| **Boards** | Your boards, in the folders the team keeps them in. A private board wears a lock. |
| **Dashboards**, **Automations**, **Settings** (Workspace) | Figures across boards, the rules that run by themselves, and everything that is set up once. |

Press **Ctrl K** (**Cmd K** on a Mac) to find a board, a record or a page. **Help** says what the page you are on is
for.

## How a change to a board is made

Records change at once. How a board is built (its columns, labels, shared views and automations) is a **change** the
board's owner or a manager applies. Someone else on the board sees **Propose** on the same button, and their change waits
under **Settings** › **Changes** until it is approved. An applied change can be undone the same way.

## Sechura and the other apps

Each link is made by the Owner with **Connect the apps** on Admin's **Server** › **Connections**. Without a link,
Sechura works on its own and that part is off.

- **Fennec**: a client account can be linked to its company in Fennec, and the company and its deals then show the
  client's open work. A won deal can make the client's project. See
  [A won deal that becomes a project](/apps/across-the-apps/deal-to-project).
- **Pampas**: each response to a Pampas form can make a record on a board, with its files. See
  [Take in work with forms and email](/apps/sechura/forms-and-intake).
- **Corsac**: a document can go out for signature from a record. See
  [Make documents and emails](/apps/sechura/documents-and-emails).
- **Culpeo** and **Arctic**: a support conversation, or what a meeting agreed, can become records on a board.
- **Arctic**, **Corsac** and **Cape**: an automation can start when a meeting ends, a document is signed or a call is
  wrapped up.
- **Vulpes**: a record can list up to 12 Vulpes pages, and each reader sees only those they may open in Vulpes. A client
  with one page for all their rooms finds their boards on it too: see [Run the client portal](/apps/sechura/client-portal).
- **Foxden Admin**: sign-in, people, AI, the events above, and the connection your AI assistant uses.

## Limits

- Changes need a connection. While you are offline Sechura says so, and queues nothing.
- A file on a record can be up to 25 MB. An import takes a file of up to 20 MB and 50,000 rows.
- AI runs through Foxden Admin, and stays off until a manager turns it on. A Sechura that is not connected to Admin has no
  AI.
- The screens are in English.

## In this section

- [Start your first project](/apps/sechura/get-started): from a list of tasks to a project with names and dates.
- [Run your projects](/apps/sechura/projects): what is late, who holds what, and the time line.
- [Work on boards and records](/apps/sechura/boards-and-records): records, columns, updates, files and access.
- [See a board your way](/apps/sechura/views): table, kanban, calendar, timeline and the rest.
- [Log time and book people](/apps/sechura/time-and-bookings): timers, hours, workload and bookings.
- [Automate a board](/apps/sechura/automations): rules, recipes, repeating records and runs that failed.
- [Take in work with forms and email](/apps/sechura/forms-and-intake): forms, Pampas, mailboxes and webhooks.
- [Set approvals and service targets](/apps/sechura/approvals-and-slas): who decides, and by when.
- [Build a dashboard](/apps/sechura/dashboards): figures from several boards on one page.
- [Make documents and emails](/apps/sechura/documents-and-emails): PDFs and emails filled from a record.
- [Use templates and spreadsheets](/apps/sechura/templates-and-spreadsheets): the gallery, import and export.
- [Share a view by link](/apps/sechura/share-by-link): a read-only page for people without an account.
- [Run the client portal](/apps/sechura/client-portal): accounts, contacts, and what clients see.
- [Set up Sechura for your team](/apps/sechura/set-up-for-your-team): people, hours, policies and connections.

Two pages are for people outside your company, to send them: [Use a client portal](/apps/sechura/use-the-client-portal)
and [Approve a request from an email](/apps/sechura/approve-from-an-email).

Running the server is in [Running Sechura](/self-host/running-sechura), and what an agent can do is in
[Sechura's agent tools](/connect/sechura-agent-tools).
