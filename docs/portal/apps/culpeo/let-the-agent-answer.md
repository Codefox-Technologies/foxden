---
title: Let the agent answer
type: task
order: 40
who: Can manage
mode: connected
needs: AI in Foxden Admin
---

# Let the agent answer

This page lets you give Culpeo's agent the information it may use, and choose per inbox whether it writes drafts for
your team or answers visitors on its own.

## Before you start

- You can manage Culpeo.
- Culpeo is connected to Foxden Admin, and the Owner has chosen an AI model for Culpeo under **Workspace** › **AI**. See
  [AI for your company](/run-your-company/ai). Without this, the agent's modes cannot be chosen.

## Add knowledge

The agent answers only from knowledge you published for that inbox. It never uses anything else.

1. Open **Knowledge** and select **Add source**.
2. Where Documents (Vulpes) is connected, choose **A page in Documents** and find the page by its title. You see only
   pages you can open there, and none marked internal or confidential. For **A file**, give it a **Title** and choose the
   **File**: a `.txt`, `.md` or text-based `.pdf`, up to 5 MiB. A PDF can have up to 50 pages.
3. Choose the **Inbox** it belongs to and the **Audience**:
   - **External**: may support replies to visitors.
   - **Internal**: for your team only, never used in a reply to a visitor. A page starts here, because many pages are
     about one client.
4. Select **Save draft**. Culpeo reads the text and saves the source as a draft.
5. Read the **Extracted text**. It is machine extracted, so check that nothing is missing.
6. Under **Publish this version**, set **Effective from**, and **Effective until** if the text expires.
7. Select **Publish version**.

When a page in Documents changes, everyone who can manage Culpeo is notified and the source says so. Replies keep using
the published text until somebody publishes the new one.

To update a source:

1. Open the source. For a page, select **Read it again**. For a file, select **New version**, choose the new file and
   select **Save draft**.
2. Read the new text.
3. Tick **Supersede version** *n* **immediately**, where *n* is the published version's number.
4. Select **Publish and supersede**. The old version stops at once, and the new one applies from its **Effective
   from**: a later start leaves the source with no active version until then.

To take a version out of use, select **Withdraw version** under **Withdraw this version**. Its text stays in the
history.

## Check what the agent can answer

1. In **Knowledge**, type a visitor's question into **Search or ask a question**.
2. Read the answer:
   - Sources that match show under the box.
   - "No source text mentions this. A visitor asking it is handed to your team." means nothing covers the question.
   - "Only drafts or staff-only text match. The assistant cannot answer this yet." means the matching text is not
     published, or is internal.

## Turn on drafts

1. Open **Channels** and select the inbox's name. (From **Inbox**, **Agent settings** at the top opens the same page.)
2. On **Agent**, set **The agent** to **Drafts replies for people**.
3. Select **Save agent**.

People in that inbox can now ask for a suggested reply or a summary. The conversation and the inbox's approved knowledge go
to the model Admin chose; a person reviews and sends every reply. A new Culpeo connected to Admin starts the inboxes it
has when the first person arrives in this mode. An inbox added later starts **Off**.

## What Auto needs

Auto lets the agent reply to visitors without a person reviewing each reply. For it to answer anyone, all of this must
be true:

- AI works for drafts in this inbox (see above).
- A passing evaluation is on record for the last 30 days (whoever runs the server can set this window from 1 to 365
  days with `COMMUNICATIONS_AI_EVALUATION_WINDOW_DAYS`). Without one, Culpeo refuses to save Auto. The evaluation is a fixed set of test conversations the agent
  must all pass; whoever runs your server records it. It checks the model, not your own knowledge or the quality of
  replies. The **Agent** card shows the evaluation on record, or says Auto is unavailable.
- The inbox has published **External** knowledge, or the agent hands every conversation to people.
- For replies to go out, the Owner has listed the model as evaluated for Culpeo in Admin, under **Workspace** › **AI**.
  A reply from a model not on that list is held back and the conversation goes to people.

Auto is suspended when the evaluation on record is older than that window. Conversations are then handed to people, and
the inbox shows **Suspended** on the **Channels** page.

## Turn on Auto

1. On the inbox's **Agent** card, set **The agent** to **Answers visitors**.
2. Fill in the fields:
   - **Its name**: the name visitors see on the agent's replies, always beside an **AI** mark (its word can be changed on
     the same page, under **All the words**, **Agent reply label**).
   - **Talk between answers**: warm replies and follow-up questions in its own words. Facts still come only from
     published knowledge.
   - **When it hands over**: what the agent says when it passes a visitor to your team.
   - **Replies a day, at most**: how many replies the agent may send in this inbox per day (UTC), 1 to 200.
3. Tick **The agent may reply to visitors here without a person reading it first.**
4. Select **Save agent**.

Changing these settings or the knowledge makes any pending drafts out of date.

An AI assistant connected to Culpeo can also set the finer rules with `culpeo_set_ai_policy`: one clarifying question
before handing over, answering while a person is on the way, a reply to small talk, a closing line, and the replies
allowed per conversation.

## How a handoff works

When the agent cannot answer from approved knowledge, the visitor asks for a person, a limit is reached or Auto is
suspended, the agent:

1. Sends the inbox's handoff message to the visitor, once.
2. Sets the conversation to waiting.
3. Notifies your team under **Handoffs from the agent**. The reason shows in the conversation, as **Handed to
   people:** and the reason, and on the Slack card when the inbox has one.

A person then takes it over, or gives it back with **Return to agent**. See
[Answer conversations](/apps/culpeo/answer-conversations#take-over-from-the-agent-or-give-it-back).

## Troubleshooting

### Auto is unavailable: no passing live evaluation is on record

No evaluation has been recorded on your server within the evaluation window, 30 days unless whoever runs the server
changed it. Ask whoever runs the server to record one: the steps are in
[Record an evaluation](/self-host/running-culpeo#record-an-evaluation). Until then, use **Drafts replies for
people**. Once one is on record, the **Agent** card shows the day it lapses.

### No approved source supports this reply.

Nothing published as **External** for this inbox covers the question. Add or publish knowledge, or write the reply
yourself. After you reply, **Write it up** makes your answer a page in your own space in Documents, where it is connected.
Finish the page there; then **Answer from it**, on the conversation, adds it to Knowledge.

### Admin has no model for Culpeo

Admin answers that it has no model it can use for Culpeo. Ask the Owner to choose one and add its provider key under
**Workspace** › **AI**.
