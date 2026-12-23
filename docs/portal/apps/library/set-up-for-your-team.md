---
title: Set up Vulpes for your team
type: task
order: 60
who: Can manage
mode: both
---

# Set up Vulpes for your team

This page lets someone who can manage Vulpes bring their team in and shape Vulpes for the company: its kinds of
space, its spaces and who is in them, templates, the brand on PDFs and rooms, and what AI does.

Everything here is under **Settings**, in the **Workspace** part, which only people who can manage Vulpes see.

## Before you start

- You can manage Vulpes. While Vulpes is connected to Foxden Admin, the Owner gives you that level in Admin, and an
  Owner can manage every connected app. See [Give people access to the apps](/run-your-company/people).
- A new install already has two space types (**Team spaces** and **Clients**), three spaces (**Wiki**, **Company**
  and **Templates**) and starter templates. You can rename or change any of them. Their pages are signed as
  imported, not by you, so Home still offers your first steps.
- Where the server keeps the guide on, there is also a **Suite guide** space: the guides of the products this server
  runs, read only, and updated with each release.

## Bring people in

While Vulpes is connected to Admin and Admin manages people, **Settings**, **People** leads to Admin, where the Owner
invites people and gives each a level in Vulpes. Only an Owner sees that row, and the **Server setup** row: anyone
else who can manage Vulpes asks an Owner.

While Vulpes runs alone:

1. Open **Settings**, then **People**.
2. Select **Add person**.
3. Type their **Email address**.
4. Type their **Name**, if you want. They can change it later.
5. Under **Level**, choose **Can use** or **Can manage**.
6. Select **Add person**. Vulpes makes a set-your-password link. Nothing is emailed: copy the link and send it to
   them yourself.

**Add agent**, on the same page, adds an agent: an AI with a name its pages and edits are signed with.

## Decide the kinds of space

1. Open **Settings**, then **Space types**.
2. Open a type's row to change it, or select **New space type**.
3. Type a name for **One space** and for **Several**, the way your company says it.
4. Under **Who can open a new one**, choose where a new space of this kind starts.
5. Under **What AI may do**, choose **Save at once**, **Suggest** or **Only read**. With **Suggest**, an AI's change
   waits for a person to accept it.
6. Choose whether each is **for one client or company**, whether its spaces may hold **Rooms**, and whether their
   editors may share a page **outside**.
7. Select **Save**, or **Add the type** for a new one.

## Make the first spaces and add people to them

1. Select **New space** on **Home** or in the sidebar.
2. Type a **Name**.
3. Choose the **Kind of space**. This is asked only when there is more than one.
4. Under **Who can open it**, choose **Everyone**, **Managers** or **Private**.
5. Select **Create space**. You manage the space.
6. Open the space's **More** menu, then **People and settings**.
7. Under **People**, type their email address.
8. Choose what they can do: **Can read**, **Can edit** or **Can manage**.
9. Select **Add to space**.

The rest of the page sets who else can open the space, whether its pages may leave the company, what AI may do there, and
its name and look. **Archive** and **Delete** are in the same **More** menu.

## Offer templates

1. Open any page that should be a template.
2. Select **More actions**.
3. Select **Make a template for this space**, or **Make a template for the organisation** to offer it in every
   space.

A new install starts with templates for a person, a company, a project, a meeting, a decision, an overview and
instructions for agents. If they were removed, an AI assistant connected as someone who can manage Vulpes adds them back
(`library_add_starter_templates`).

## Set the company's name and brand

**Settings**, **Company** holds the **Company name** emails, rooms and PDFs use, and what PDFs wear and rooms start
from: the name on them, your colour, the paper size and the logo. While Vulpes is connected to Admin the name is set once
in Admin, this page is called **Brand**, and the company logo and colour set in Admin fill in until you set your own here.

A new room starts as one of four kinds: **Deal room**, **Diligence room**, **Investor or board room** or **Room**. An AI
assistant connected as someone who can manage Vulpes can change what a kind starts with, or add one.

## Decide what AI does

Everything here needs Vulpes connected to Admin with AI set up there. See [AI in Foxden Admin](/run-your-company/ai).
Open **Settings**, then **AI**. Each line is one switch, saved as you flip it, and says what it does and who can read the
result.

- **Finding things**: **Ask a question** gives people answers written from the pages they can open. **Search by meaning**
  finds a page that says the same thing in other words; while it is on, the text of each page and each search is sent
  through Admin to the AI service it uses, so switching it on asks you to confirm. If it cannot run because the database
  lacks the part it needs (pgvector), whoever runs the server adds it.
- **Work it does on its own**: call notes from Arctic, briefings, overview pages, follow-up drafts for rooms, and one
  switch for each thing that happens in another app. On a new install every part is on; a server upgraded from an older
  Vulpes starts with them off.
- **Who can read what it writes**: whether calls shared with nobody arrive, whether a company with no space gets one,
  whether overview pages show the deal's stage, and where calls with no company go.

The work is done by an agent identity, marked as AI, and undone from a page's history. While Vulpes is connected to
Admin, add an agent in Admin, give it access to Vulpes (see [Agent identities](/connect/agent-identities)) and choose it
on the same page. Nothing runs until one is chosen; calls heard meanwhile are kept and filed once there is one. While
Vulpes runs alone, it makes its own agent the first time it needs one.

The managers of a space can keep it out of Ask and search by meaning, under **AI** in **People and settings**.

## Troubleshooting

### "Nobody in your organisation has that address."

The person is not in Vulpes yet. Add them first (in Admin while connected, or under **Settings**, **People** while
Vulpes runs alone), then add them to the space.

### "This organisation has no space types yet."

Nobody can make a space until there is a type. Make one under **Settings**, **Space types**.

### Ask is on, but nobody sees the Ask box

AI is not ready: Vulpes is not connected to Admin, or no AI provider is set up in Admin. **Settings**, **AI** says
so at the top until it is. The switches are kept for when it is.

### "Nothing below runs yet"

Add an agent in Admin and give it access to Vulpes, then choose it under **Settings**, **AI**.

### "This is the only person who can manage this product."

Vulpes always keeps one person who can manage it. Give someone else that level first.
