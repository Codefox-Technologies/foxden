---
title: Answer conversations
type: task
order: 20
who: Can use
mode: both
---

# Answer conversations

This page lets you work Culpeo's queue: find the conversations that need you, reply to visitors, keep notes for your
team, use the agent's drafts, and take over from the agent or give a conversation back.

## Before you start

- You can use Culpeo and have been given at least one inbox. Someone with no inbox sees an empty queue.

## Find what needs you

1. Open **Inbox**.
2. Choose **Needs me** to see conversations that are not resolved and are assigned to you, hold a draft you asked for,
   or were handed to people by the agent and not yet picked up. Choose **All** to see everything in your inboxes.
3. Narrow the list with **Filters**: **Assignee**, **Status**, **Handled by** (**The agent** or **People**), **Channel**
   (the inbox, shown when you have more than one), **Tag** (shown once a conversation has a tag), **Visitor waiting**
   (**Over 1h**, **Over 4h**, **Over 24h**) and **Last updated**. **Group by** is in the same menu.
4. Use **Sort** to order the list, or search names, emails and message text.

A reply is due within an hour of a visitor's unanswered message, and past four hours it is a breach.

## Take a conversation and reply

1. Open the conversation.
2. Select the owner button at the top of the conversation. It shows who holds it, or **Unassigned**.
3. Choose **Assign to me**, or pick a teammate who can see the inbox.
4. Under **Reply**, write your answer. You can attach up to 3 images (PNG, JPEG, GIF or WebP, 4 MB each).
5. Select **Send reply**. The visitor sees it in the chat. If they left an email address and do not read the reply
   within a minute, they get it by email too, when email is set up on your server and they did not turn email updates
   off. Emails about one conversation are at least five minutes apart, so quick replies arrive together.

Replying, adding a note or assigning a conversation also takes it from the agent, if the agent was handling it.

## Keep a note for your team

1. Switch the composer to **Internal note**.
2. Write the note. Type `@` and a teammate's name to mention them. Only teammates who can see the inbox are offered, and each is notified.
3. Select **Add note**. The visitor never sees notes.

## Change its status

- **Resolve** closes the conversation. A new message from the visitor opens it again.
- **Set waiting** marks an open conversation as waiting on the visitor.
- **Resolved**, on a resolved conversation, opens it again.

Each change shows a message with **Undo** for a few seconds. To group conversations, type in **Add a tag** and press
Enter. A conversation holds up to 10 tags.

## Work with the agent's drafts

In an inbox where the agent writes drafts, or in an Auto inbox on a conversation people are handling:

1. Select **Draft reply**. The agent writes a **Suggested reply** and lists its **Supporting sources**.
2. Select **Use draft**. The draft goes into the composer.
3. Edit the draft and select **Send reply**.

Select **Dismiss** to drop a draft, or **Regenerate** to ask again. Select **Summarize conversation** for a summary of a
long thread; summaries are for your team only.

If the agent cannot support a reply with approved knowledge, the draft reads **Human review needed** with the reason and
what to do, such as adding or publishing knowledge, or writing the reply yourself.

## Take over from the agent, or give it back

In an inbox where the agent answers on its own, new conversations start with the agent. When the agent cannot answer, it
tells the visitor it is passing them to the team, sets the conversation to waiting and notifies you under **Handoffs from
the agent**.

While the agent holds a conversation, its owner button reads **Agent**.

- To take over, assign the conversation, reply, add a note or change its status. The owner button then reads **You**,
  and its menu says "You're handling this; the agent is paused."
- To give it back, choose **Return to agent** in the owner menu.

## Delete a visitor's data

When a visitor asks for their data to be deleted, someone who can manage Culpeo can do it from the conversation.

1. Open any conversation with that visitor and open its **Context** panel.
2. Select **Delete this visitor's data**, and confirm with **Delete their data**.

Culpeo deletes the visitor's contact details and every conversation they had, in every inbox, with each message, image,
note and tag. This cannot be undone. Emails already sent and Slack threads already posted are not reached. Culpeo keeps
one line in its activity history saying who did it and how many conversations went, with nothing about the visitor.

## Work faster with the keyboard

| Key | Does |
|---|---|
| j or ↓ | Next conversation |
| k or ↑ | Previous conversation |
| Enter | Open the focused conversation |
| e | Resolve |
| r | Write a reply |
| n | Write an internal note |

Ctrl K (⌘K on a Mac) opens the command menu.

## Choose your notifications

The bell has five topics: **New conversations**, **Assigned to you**, **Handoffs from the agent**, **Replies on yours**
and **Mentions in notes**. For each, choose whether it shows in the bell and whether it is emailed to you. Email is offered
only when your server can send it.

## Troubleshooting

### The conversation changed. Refresh and try again.

The conversation changed while you had it open: a teammate acted on it, the visitor wrote again or the agent replied.
Refresh to see what changed.

### Take over this conversation before replying.

It is assigned to someone else. Assign it to yourself first, or leave it to them.

### The agent is handling this conversation.

Reply, assign it or change its status to take it over first.

### There is no Draft reply button

Drafts are off for this inbox, so **Draft reply** and **Summarize conversation** are not shown. Ask someone who can
manage Culpeo to choose **Drafts for human review** in its AI settings. An assistant or the API asking for a draft in
that inbox gets "A manager must switch on draft assistance for this inbox." **Draft reply** is also hidden while the
conversation is assigned to someone else.

### Waiting for the assistance worker…

This shows for a moment on every draft. If it stays, the part of Culpeo that writes drafts, and sends visitors their
reply emails, is not running. Ask whoever runs the server; see [Running Culpeo](/self-host/running-culpeo).
