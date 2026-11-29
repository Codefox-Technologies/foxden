---
title: Read the activity log
type: task
order: 70
who: Owner
mode: connected
---

# Read the activity log

This page lets you, as an Owner, see what happened across your company in one list: every change made in Foxden
Admin, and every entry of each app's own activity log.

## What the log holds

Open **Workspace** › **Activity**. The log lists what happened in Admin and in every app, newest first, twenty
entries to a page.

Each entry has:

| Column | What it says |
|---|---|
| **What happened** | The action, in words. For a change made in Admin, a line under it says what changed. |
| **Where** | Admin or the app it happened in. |
| **By** | The person who did it. When it was not a person Admin can name, it says so: **The product itself**, **An API key**, **Somebody outside the workspace**, **An agent** or **Somebody in the product**. **Foxden itself** marks a change in Admin that no person made, such as someone joining by their email domain or accepting an invitation. |
| **When** | The time it happened. |

Hover over an entry to see the stored action name and what it was about, for whoever is tracing it.

An app's entry says who, what and when, never what a record said. A meeting's notes or a document's text stay in the
app; open the app's own activity log for the detail.

Admin reads each app's log about once a minute, so an app's latest entries can take a minute to appear. Arctic,
Fennec, Corsac, Pampas, Culpeo, Cape and Vulpes all keep a log Admin reads.

## Filter the log

1. Open **Workspace** › **Activity**.
2. Under **Person**, choose someone to see their changes in Admin and what they did in each app they use. **Everyone**
   shows all.
3. Under **Where**, choose Admin or one app installed on this server. **Everywhere** shows all.

The list starts again from the newest entry each time you change a filter. Use the pager at the bottom to go to older
or newer entries.

With a person chosen, **Their assistant calls** opens the calls their AI assistant made. See
[Manage assistants](/run-your-company/assistants).

## What each person sees

Every person can see the part of the log about their own account (access given or taken away, and the changes they
made in Admin) on their profile's **Activity** tab. See [Edit your profile](/run-your-company/your-profile).

## Troubleshooting

### "Nothing has been read from" an app

Admin has not read that app's log yet. Check on **Server** › **Products** that the app is running and connected to
Admin. A first read of a long log catches up over a few minutes.

### Someone's actions in an app show as "Somebody in the product"

Admin names a person in an app's entry only when it knows who that person is in the app, which happens once they have
signed in to the app through Admin.
