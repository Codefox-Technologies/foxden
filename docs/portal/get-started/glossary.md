---
title: Glossary
type: reference
order: 40
who: Everyone
mode: both
---

# Glossary

This page explains the words you meet on Foxden's screens and in these docs, in the words the screens use.

## People and levels

**Owner**
: The person who runs Foxden for the company, in Foxden Admin. An Owner can change everything in Admin and can
  manage every app. A **Private** item stays private from the Owner too.

**View only**
: A level in Admin. The person can open and read every page of Admin's console, and change nothing.

**Level**
: What a person can do in one app. Each person has a level per app, given on Admin's **People** page.

**Can use**
: A level in an app: the person does their own work in it. They see what is shared with members, plus their own work.
  Shown in short as **Member**, or **Use** in the People table.

**Can manage**
: A level in an app: the person sets the app up for the team and sees the team's work. They see everything shared
  with managers, and change how the app is set up. Shown in short as **Manager**, or **Manage** in the People table.

**Team lead**
: A level in Fennec and in Cape for a person who leads a team there. Shown as **Lead** in the People table.

**Shared boards only**
: A level in Sechura for a person who reaches only the boards they are added to.

**No access**
: The person cannot open that app. Every app starts at **No access** on a new invitation.

**Agent**
: In Admin, an assistant that works in your apps under its own name and email address, with a person answerable for
  it. An agent never signs in with a password or a link, and can hold only **Can use** in an app. In Cape, an agent is
  also the person who answers calls.

**Invitation**
: A personal link that lets one person join, with the levels you chose for them. Admin shows it once, you send it
  yourself, and it expires after 7 days.

**Suspended**
: A person who can no longer sign in. Suspending someone takes away their access to every app and signs them out of
  Admin. Reinstating them does not give the access back.

## Your company and its settings

**Company**
: Your company's name and brand: logo, brand colour, paper size and support address. Set once in Admin, on
  **Workspace** › **Company**, and worn by every connected app. One server holds one company.

**Workspace**
: In Admin, the company's side of the console: **People**, **Company**, **Sign-in**, **AI**, **Assistants** and
  **Activity**. In an app's settings, the part that says how the app is set up for the team.

**Server**
: In Admin, the machine's side of the console: **Products**, **Connections**, **Backups** and **System**. In an
  app's settings, the part that belongs to the installation.

**You**
: The part of an app's settings that holds your own choices.

**Connected**
: An app that signs in through Foxden Admin. Its sign-in button reads **Continue with** and your company's name, and
  it takes its people, name and brand, AI and assistant connections from Admin.

**Running alone**
: An app with no Admin beside it. It keeps its own sign-in, people and settings, and has no AI and no assistant
  connection.

**Setup link**
: The link the installer prints at the end, which signs in the first Owner. It stops working once someone has signed
  in another way, for as long as that way stays set up.

**Connections**
: The page in Admin's **Server** group where you set what every app shares: the email sender, and the Google and
  Microsoft clients people sign in with. Its **AI providers** card leads to the **AI** page, where the AI keys are
  kept.

## Sharing

**Sharing level**
: Who can open an item, such as a meeting in Arctic or a document in Corsac. The three levels are below. People named
  on an item, such as invitees and recipients, can always open it, whichever level it has.

**Share with members**
: Everyone in your company who can use the app can open it. Shown in short as **Everyone**.

**Share with managers only**
: People who can manage the app, and anyone named on it, can open it. Other members cannot. Shown in short as
  **Managers**.

**Private**
: Only you and the people named on it. Not managers, and not the Owner.

**Link sharing**
: A link that lets anyone who has it view an item without signing in, until you revoke it.

**Can read, Can edit, Can manage** (Vulpes)
: A person's rights in a Vulpes space: read every page in it, also write pages and accept proposals, or also decide
  who is in the space and how it works.

## Meetings

**Imported meeting**
: A past meeting in Arctic made from a recording you already had, such as a file or a
  voice note, with no call and no notetaker. It has a transcript, notes and a summary like any other meeting, and one
  speaker, **Speaker**. Not the same as a meeting Arctic brings in from your calendar.

## AI and assistants

**AI provider**
: The AI company whose key you paste on Admin's **AI** page, such as Anthropic. One key serves every app.

**AI gateway**
: The part of Admin that every app's AI requests go through. It applies the limits you set and counts what each app
  spends. With no provider key, AI is off in every app.

**Assistant**
: An AI client, such as Claude, Cursor or VS Code, that a person connects to Foxden on **Connect your assistant**.

**Gateway** (for assistants)
: The one address in Admin an assistant connects to. Through it the assistant reaches every app its person can use,
  with exactly their access, and every call is recorded.

**Asking before acting**
: A switch on Admin's **Assistants** page: whether an assistant asks its person before it deletes, sends or spends.

**Events**
: Messages Admin sends to a web address you choose when something happens in an app, such as a lead created in
  Fennec or a document completed in Corsac. See [Events](/reference/events).

**Hold**
: In Swift, what an assistant asks to send, post or publish waits for a person's click. See [The hold: what waits for a person](/apps/swift/the-hold).

## The server

**Updates itself**
: A switch per app on Admin's **Products** page. When it is on, the app installs each new build by itself, takes a
  snapshot first and goes back to the previous build if the new one is unhealthy.

**Backups**
: Every app is backed up each night, encrypted, on the server. An **Off-site copy**, set on **Server** ›
  **Backups**, also copies each backup to storage you choose.

**Activity**
: Admin's **Activity** page: what happened in Admin and in every app, newest first.

**Operator**
: In these docs, the person who looks after the server: installs, updates and backs it up.
