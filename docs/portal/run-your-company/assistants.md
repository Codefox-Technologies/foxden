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

**Workspace** › **Assistants** is where you watch and limit those connections for the whole company:

- **Calls**, **Failures**, **Rules**, **Scheduled** and **Events**: each a page of its own that leads back here.
  Calls and failures show their count for the last 24 hours, and scheduled actions how many are active or paused.
  **Rules** and **Events** are shown to Owners only.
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

## See what assistants did

1. On **Assistants**, select **Calls**. **Assistant calls** opens.
2. Narrow the list with **Period** (24 hours, 7 days or 30 days), **Person**, **App**, **Kind of tool** or
   **Outcome**.
3. Select a call's tool to see what happened around that call.

Below the list, **People** lists each person once; choose one to see only their calls. **Kinds of tools** and **Tools**
list the busiest first.

## Learn from failures

**Failures** groups failed and refused calls by kind, newest first. Each kind is **To look at**, **Fixed** or
**Expected**:

1. Open a kind to see what happened around it.
2. Under **What we learned**, choose **Where it stands**: **Fixed** when a change shipped, **Expected** when it is the
   system working as it should (such as a limit someone set).
3. Write the cause and the fix under **Note**.
4. Select **Save note**.

A kind marked **Fixed** that fails again moves back to **To look at**.

## Stop something

Open **Assistants** › **Rules**. Each change reaches the apps within a minute and can be undone on the same page.
**In force now** lists every rule still applied, and **Recent changes** everything set there, newest first.

| To stop | Use | What happens |
|---|---|---|
| One connection | **One connection** › **Pause a connection**, with the **Key id** shown beside its calls on **Assistant calls** | Every call it makes is refused until you resume it. The connection stays. |
| A person's assistant in one app | **One person's assistant** › **Pause a person's assistant**, with **Person's id in the product** | Their assistant is refused in that app. They can still use the app themselves. |
| One tool for everyone | **One tool** › **Take a tool offline**, with the **Tool name** as it appears in the tool list | Nobody's assistant can run it until you bring it back. |
| A tool that runs too often | **A tool's daily limit** › **Cap a tool** | The tool may run that many times a day. Blank takes the cap off. |

Each pause and each tool taken offline takes a **Reason**, kept in the activity log. The assistant is not told.

To undo one, find it under **In force now** and select **Resume connection**, **Resume person's assistant**,
**Bring tool back** or **Remove the cap**.

To cut someone off completely, suspend them on [People](/run-your-company/people): their assistant loses access with
them. Each person can also disconnect their own assistant on their profile's **Connections** tab.

## Scheduled actions

People can ask their assistant to run a call later, or on a repeat. **Scheduled** lists every scheduled call for an
Owner (a person with **View only** sees only their own), active and paused first.

- **Pause** stops a scheduled call from running. Only its owner resumes it, through their own connection.
- **Cancel** stops it for good. Its owner would have to schedule it again.

## Events

**Events** sends a signed message to another system's address when something happens in an app, such as a deal
moving in Fennec or a document being completed in Corsac. Setting one up is covered in
[Subscribe to events](/connect/events).
