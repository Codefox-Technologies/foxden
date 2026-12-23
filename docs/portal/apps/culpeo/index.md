---
title: Culpeo, the support chat
type: concept
order: 50
who: Everyone
mode: both
---

# Culpeo, the support chat

Culpeo is a support chat your customers use from your website, and a shared inbox your team answers it from. An AI agent
can draft replies for your team, or answer visitors itself, using only the information you approved.

## Who uses it

- **Visitors** write to you from a chat page or from a chat widget on your website. They see your company's name, and
  your colour and logo where you set them.
- **People who can use Culpeo** answer the conversations in the inboxes they were given, write internal notes, and ask
  the agent for drafts and summaries.
- **People who can manage Culpeo** see every inbox, add inboxes, put the chat on your website, give people their inboxes,
  approve the knowledge the agent may use, and decide how the agent works in each inbox. See
  [Set up Culpeo for your team](/apps/culpeo/set-up-for-your-team).

## The main ideas

**An inbox** is one line of support with its own public address, such as `/chat/support` on your Culpeo server. The
**Channels** page calls each inbox a channel; the two words mean the same thing. Every conversation started at an inbox's
address, or in its website widget, lands in that inbox. An inbox can be closed: its address then takes no new
conversations, and the ones already in it carry on.

**A conversation** is one visitor's thread in one inbox. It is **Open**, **Waiting** or **Resolved**, and it can be
assigned to one person. A visitor's new message reopens a resolved conversation. Your team can add **internal notes**,
which the visitor never sees, and tags.

**Inbox access.** People who can use Culpeo see only the inboxes they were given. People who can manage Culpeo see all of
them. This stays in Culpeo even when Foxden Admin manages who can sign in.

**Knowledge** is the information the agent may use: text, Markdown or PDF files a manager imports, reviews and
publishes for one inbox. Only knowledge marked **External** can support a reply to a visitor; **Internal** knowledge is
for your team only.

**The agent** works in one of three modes, set per inbox:

| Mode | What happens |
|---|---|
| **Off** | People write every reply. |
| **Drafts replies for people** | People can ask the agent for a suggested reply or a summary. A person reviews and sends every reply. |
| **Answers visitors** (Auto) | The agent answers visitors itself, citing approved knowledge, and hands the conversation to people when it cannot. |

An answer the agent writes cites the knowledge it rests on. When nothing it may use supports an answer, it does not
guess: in Drafts it says why, and in Auto it hands the conversation to your team. **Talk between answers**, off by
default, lets it also write a few words without a citation, and offer to pass a question it cannot answer to your team. See
[Let the agent answer](/apps/culpeo/let-the-agent-answer).

## What needs Foxden Admin

AI in Culpeo goes through Admin: without Admin connected, the agent is off and drafts are not offered. Sign-in through
Admin and the AI assistant connection also need Admin. Answering conversations, inboxes, the widget and knowledge all
work without it.

With Swift linked, an outreach sequence can send approved WhatsApp templates from Culpeo's number, and a mention in Swift's inbox can be handed to your team as a conversation.

## Limits

- **Auto** needs a passing evaluation recorded on your server in the last 30 days (a window whoever runs the server can
  set from 1 to 365 days), and Admin must list the AI model as evaluated for Culpeo. Without the evaluation you cannot save Auto; without the listed model, the agent's replies are
  held back and the conversation goes to people. See
  [Let the agent answer](/apps/culpeo/let-the-agent-answer#what-auto-needs).
- Visitors are told about replies by email only when email is set up on your server; without it, the chat never offers
  email updates.
- Deleting is for a whole visitor: someone who can manage Culpeo opens a conversation's **Context** and selects
  **Delete this visitor's data**. Their contact details and every conversation they had, in every inbox, are deleted
  and cannot be brought back. Emails already sent and Slack threads already posted are not reached.
- An inbox's address cannot be changed after it is created.
- A reply is due within 1 hour of a visitor's unanswered message, and past 4 hours it is a breach. These times are
  fixed.

## Pages in this section

- [Answer your first conversation](/apps/culpeo/get-started): add an inbox, write to it as a visitor, answer.
- [Answer conversations](/apps/culpeo/answer-conversations): the queue, replies, notes, drafts and handoffs.
- [Put the chat on your website](/apps/culpeo/add-the-chat-to-your-website): inboxes, the widget and its look.
- [Let the agent answer](/apps/culpeo/let-the-agent-answer): knowledge, Drafts and Auto.
- [Set up Culpeo for your team](/apps/culpeo/set-up-for-your-team): people, inbox access, Slack and notifications.

Running the server is in [Running Culpeo](/self-host/running-culpeo), and every setting is listed in
[Culpeo settings](/reference/settings/culpeo).
