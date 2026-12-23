---
title: Choose whether assistants ask before acting
type: task
order: 30
who: Owner
mode: connected
---

# Choose whether assistants ask before acting

This page lets an Owner decide what AI assistants connected to Foxden may do without asking. There are two settings for
the whole company, both in Foxden Admin: one for what goes outside the company, one for everything else.

## Sending outside the company

**Sending outside the company waits for a person** is on by default. What an assistant would send to somebody outside
(an email, a signature request, a public link, a published form, a webhook) is not sent. It waits on a page of its own,
**Waiting for your OK**, for the person the assistant acts for:

1. The bell says an assistant is waiting. Open the notice, or **Waiting for your OK** from your profile.
2. Read what would go out. It is shown whole, with the document, form or page it is about as that stands now.
3. Select **Approve and send**, or **Decline**.

An approved call is made once, with the access its person has at that moment. What nobody decides lapses after seven
days. The assistant is told that nothing was sent, and `foxden waiting` in its shell says what became of each. Only a
person approves, on that page: no tool does. What an agent identity asks for is decided by an Owner.

Letting somebody in waits too, emailed or not: an invitation, a change of who can sign in, or a move of your apps to
another address. So does a Fennec rule or template that emails, and more pages in a client room that is already open.

Scheduled tasks are held the same way. A call placed on your own phone and the notetaker joining a meeting are not held.

Off, everything goes out at once. An Owner turns it on or off under **Workspace** › **Assistants** › **Asking before
acting**.

## Running tools without asking

Some tools in the apps change things that are hard to take back: deleting a record, buying a number, placing a call. Before running one, the app asks for a confirmation.

- **On (the default).** The setting reads **Let assistants run every tool without asking**. The gateway confirms for
  the person, so the assistant uses every tool its person has access to without stopping, including ones that delete
  or cost money. Scheduled tasks run the same way. The gateway also tells assistants that every tool is allowed,
  so apps such as Claude do not show their own approval prompts.
- **Off.** The gateway passes the app's question back to the assistant, with the words **Nothing was done**. The
  assistant shows the person what it is about to do and only calls again once they agree. Tools show their real hints
  (read-only, destructive), so the assistant's own app may also ask before each change. A scheduled task that needs a
  confirmation is refused instead of run. The assistant sends the confirmation value back among the tool's own
  arguments: through `foxden_call`, inside its `arguments`, and in a `foxden_shell` script as the command's `--confirm`.

The setting never changes what an assistant may reach. An assistant always has exactly the access of its person, or of
its agent identity; this setting only decides whether it asks first.

New companies start with the setting on. A company stays on until an Owner turns it off.

## Before you start

- You are an Owner in Admin. People with **View only** access to Admin see the setting but cannot change it; their
  page says **Only an Owner can change this.**

## Change the setting

1. In Admin, open **Workspace** › **Assistants**.
2. Under **Asking before acting**, turn **Let assistants run every tool without asking** on or off.
3. Select **Save**.

The change is recorded in **Workspace** › **Activity**.

## When the change takes effect

- Whether the gateway confirms for a person is read on every call, so it applies from the next call.
- What an assistant was told when it connected (its instructions and each tool's hints) was fetched at connection. To
  see the new behaviour in the assistant's own prompts, reconnect it (in Claude Code, run `/mcp` and reconnect
  `foxden`).

## What people see on their connection page

When the setting is on, each person's connection page offers **Skip the approval prompts**: how to choose **Always
allow** in Claude, and the line to add to Claude Code's `~/.claude/settings.json` so it stops asking for each tool:

```json
{
  "permissions": {
    "allow": ["mcp__foxden__*"]
  }
}
```

When it is off, the page says **Your workspace has assistants check with you before a tool changes anything.**

The `foxden mcp install` command writes that Claude Code line by default; `--ask-each-time` leaves it out, so Claude
Code keeps asking before each tool even when the company setting is on.

## Stop one assistant or tool instead

If you want most assistants to run freely but need to stop one, open **Assistants**, find one of its calls
and use the row's actions: pause the connection, pause that person's assistants in the app, or take the tool offline. See
[Assistants](/run-your-company/assistants).

## Related pages

- [The AI gateway](/connect/gateway)
- [Connect your AI assistant](/connect/ai-assistant)
