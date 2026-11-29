---
title: Set up Vulpes for your team
type: task
order: 60
who: Can manage
mode: both
---

# Set up Vulpes for your team

This page lets someone who can manage Vulpes bring their team in and shape Vulpes for the company: its kinds of
space, its spaces and who is in them, templates, room types, the brand on PDFs and rooms, and search and Ask.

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
2. Open a type to change it, or select **New space type**.
3. On **Names and look**, type a name for **One space** and for **Several**, the way your company says it.
4. On **Its spaces**, under **What a space stands for**, choose whether its spaces may hold **Rooms**, and whether
   their managers may allow **Sharing outside**.
5. On the same tab, under **Who can open a new one**, choose where a new space of this kind starts.
6. On **AI**, under **What AI may do**, choose **Save at once**, **Suggest** or **Only read**. With **Suggest**, an
   AI's change waits for a person to accept it.
7. Select **Save**, or **Add the type** for a new one.

To set the order of the types in the sidebar, drag the rows on **Space types**.

## Make the first spaces and add people to them

1. Select **New space** on **Home** or in the sidebar.
2. Type a **Name**.
3. Choose the **Kind of space**. This is asked only when there is more than one.
4. Under **Who can open it**, choose **Everyone**, **Managers** or **Private**.
5. Select **Create space**. You manage the space.
6. Open the space's **More** menu, then **People and settings**.
7. On **People**, under **Add someone**, type their email address.
8. Choose what they can do: **Can read**, **Can edit** or **Can manage**.
9. Select **Add to space**.

The other tabs set the rest of the space: **Who can open it** (with **Sharing outside** and **Comments and
suggestions**), **Name and look**, **How it works** (AI edits, Ask and search, and the space's upload limit) and
**Archive or delete**.

## Offer templates

1. Open any page that should be a template.
2. Select **More actions**.
3. Select **Make a template for this space**, or **Make a template for the organisation** to offer it in every
   space.

**Settings**, **Templates** lists your company's templates. **Add the starter templates** brings back the starters
(Person, Company, Project, Meeting, Decision, Overview and Instructions for agents) if they were removed.

## Set room types and the brand

- **Settings**, **Room types**: what a new room starts with. Vulpes offers **Deal room**, **Diligence room**,
  **Investor or board room** and **Room**, and you can add your own.
- **Settings**, **Brand**: the **Name on PDFs**, your colour, the **Paper** size and the logo. PDFs wear it and rooms
  start from it. While Vulpes is connected to Admin, the company logo and colour set in Admin fill in until you set
  your own here.
- **Settings**, **Company**: the **Company name** emails, rooms and PDFs use. While connected, it is set once in Admin
  and shown here without an edit button.

## Check search by meaning and Ask

These need Vulpes connected to Admin with AI set up there. See [AI in Foxden Admin](/run-your-company/ai).

1. Open **Settings**, then **Search and Ask**. On a new install both are on; a server upgraded from an older Vulpes
   starts with search by meaning off.
2. Under **Search**, **Search by meaning as well as by words** finds a page that says the same thing in other words.
   While it is on, the text of each page, and each search, is sent through Admin to the AI service it uses. Switching
   it on asks you to confirm with **Switch on**. If the card shows **Not ready yet**, the database lacks the part
   search by meaning needs (pgvector); whoever runs the server adds it.
3. Under **Ask**, **People can ask questions** gives people answers written from the pages they can open.
4. Turn either off here.

The managers of a space can keep it out of Ask and out of search by meaning, from its **How it works** tab.

## Let the brain work

The brain is the work Vulpes does on its own: **Call notes** from Arctic, **Follow-up drafts** for rooms,
**Briefings**, the **Gardener** that suggests fixes to stale or duplicate pages, **Overview pages** and **Moments**.
It acts as an agent identity, and every change it makes is marked as AI and can be undone.

1. While Vulpes is connected to Admin, add an agent in Admin and give it access to Vulpes. See
   [Agent identities](/connect/agent-identities). While Vulpes runs alone, it makes its own agent the first time the
   brain needs one.
2. Open **Settings**, then **Brain**.
3. Under **Who it acts as**, choose the agent, then select **Save**.
4. Under **What it does**, every part is on in a new install. Switch off any part you do not want; each says what it
   does and who then reads what. A server upgraded from an older Vulpes starts with the parts off.

While Vulpes is connected to Admin, none of it runs until an agent is chosen under **Who it acts as**; calls heard
meanwhile are kept and filed once there is one.

In a new install, **Call notes** take every call Fennec matches to a company, and make a space for a company that has
none; **Overview pages** show the deal's stage; and every moment is on.

## Troubleshooting

### "Nobody in your organisation has that address."

The person is not in Vulpes yet. Add them first (in Admin while connected, or under **Settings**, **People** while
Vulpes runs alone), then add them to the space.

### "This organisation has no space types yet."

Nobody can make a space until there is a type. Make one under **Settings**, **Space types**.

### Ask is on, but nobody sees the Ask box

AI is not ready: Vulpes is not connected to Admin, or no AI provider is set up in Admin. **Settings** says **Ask
waits for AI** until it is, and on **Search and Ask** search by meaning says **Waiting for AI**. The switches are kept
for when it is.

### "No agent is named, so the brain does nothing"

Add an agent in Admin and give it access to Vulpes, then choose it under **Settings**, **Brain**, **Who it acts
as**.

### "This is the only person who can manage this product."

Vulpes always keeps one person who can manage it. Give someone else that level first.
