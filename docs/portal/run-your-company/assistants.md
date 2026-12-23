---
title: Manage assistants
type: task
order: 60
who: Owner
mode: connected
---

# Manage assistants

This page lets you, as an Owner, see what AI assistants connected to Foxden do in your apps, decide whether they ask
before acting, and stop an assistant, a connection or a tool that misbehaves.

## What the Assistants page covers

People connect their own AI assistant (Claude, Cursor, VS Code and others) to Foxden Admin, and through that one
connection it reaches every app they can use, with exactly their access. How each person connects is in
[Connect your AI assistant](/connect/ai-assistant).

**Workspace** › **Assistants** is where you watch and limit those connections for the whole company, on one page:

- **Held back**: what assistants may not use now, each with the button that gives it back. Owners see it when there is
  something in it.
- **Calls**: every call, who made it and how it ended.
- **Scheduled**: calls people asked their assistant to run later or on a repeat, when there are any.
- **Other systems told**: where events are sent, and **Add a system**. For Owners.
- **Asking before acting**: one switch for the whole company.

An agent (an assistant with its own name and access, which never signs in) is created on **People**, not here. See
[Give people access to the apps](/run-your-company/people) and, for its keys,
[Give an agent its own identity](/connect/agent-identities).

**Connect your assistant** at the top of the page opens your own connection page.

## Choose whether assistants ask before acting

1. Open **Workspace** › **Assistants**.
2. Under **Asking before acting**, switch **Let assistants run every tool without asking** on or off.
3. Select **Save**.

- **On** (the default): an assistant uses every tool its person has access to without stopping to ask, including
  tools that delete, send or cost money. Scheduled tasks run the same way.
- **Off**: the assistant asks the person before anything that deletes, sends or costs money. A scheduled task that
  would need that is refused.

How the asking works for the person is in [Choose whether assistants ask before acting](/connect/ask-before-acting).
Swift has a hold of its own: see [The hold: what waits for a person](/apps/swift/the-hold).

## See what assistants did

1. On **Assistants**, look at **Calls**, newest first.
2. Narrow the list with **Period** (24 hours, 7 days or 30 days), **Person**, **App**, **Kind of tool** or
   **Outcome**. Choose the failed ones under **Outcome** to see what went wrong, with the reason beside each.

Below the list, **By person** and **By tool** count the same calls, busiest first. Choose a name or a tool to see only
those calls.

## Stop something

An Owner stops something from one of its calls. Find the call, open its actions and choose:

| To stop | Choose | What happens |
|---|---|---|
| One connection | **Pause this connection** | Every call it makes in that app is refused until you resume it. The connection stays. |
| A person's assistants | **Pause this person's assistants** | Their assistants are refused in that app. They can still use the app themselves. |
| One tool for everyone | **Take this tool offline** | Nobody's assistant can run it until you bring it back. |
| One tool, past a number of calls | **Limit per day** | Each person's assistants can run it that many times in 24 hours. Setting it again replaces the limit. |

A call to one of the gateway's own tools is held back in every app. Each change reaches the apps within a minute and is
kept in the activity log. To undo one, find it under **Held back** and select **Resume**, **Bring back** or **Remove**.

To cut someone off completely, suspend them on [People](/run-your-company/people): their assistant loses access with
them. Each person can also disconnect their own assistant from their profile, under **Your assistant connections**.

## Scheduled calls

**Scheduled** lists every scheduled call that is active or paused, for an Owner (a person with **View only** sees only
their own).

- **Pause** stops a scheduled call from running. Only its owner resumes it, through their own connection.
- **Cancel** stops it for good. Its owner would have to schedule it again.

## Events

Admin can send a signed message to another system's address when something happens in an app, such as a deal
moving in Fennec or a document being completed in Corsac. Setting one up is covered in
[Subscribe to events](/connect/events).
