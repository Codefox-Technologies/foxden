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
2. Give it a **Title** and choose the **Inbox** it belongs to.
3. Choose the **Audience**:
   - **External**: may support replies to visitors.
   - **Internal**: for your team only, never used in a reply to a visitor.
4. Choose the **File**: a `.txt`, `.md` or text-based `.pdf`, up to 5 MiB. A PDF can have up to 50 pages.
5. Select **Save draft**. Culpeo extracts the text and saves the source as a draft.
6. Read the **Extracted text**. It is machine extracted, so check that nothing is missing.
7. Under **Publish this version**, set **Effective from**, and **Effective until** if the text expires.
8. Select **Publish version**.

To update a source:

1. Open the source and select **New version**.
2. Choose the new file and select **Save draft**.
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

## Open an inbox's AI settings

1. Open **Inbox**.
2. Filter **Channel** to one inbox (or skip this if you have only one).
3. Select **AI settings** at the top of the page. You can also open it from a conversation's details panel.

## Turn on drafts

1. In **AI settings**, set **Assistance mode** to **Drafts for human review**.
2. Select **Save AI settings**.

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
  replies. The dialog shows the evaluation on record, or says Auto is unavailable.
- The inbox has published **External** knowledge, or the agent hands every conversation to people.
- For replies to go out, the Owner has listed the model as evaluated for Culpeo in Admin, under **Workspace** › **AI**.
  A reply from a model not on that list is held back and the conversation goes to people.

Auto is suspended when the evaluation on record is older than that window. Conversations are then handed to people, and
the inbox shows **Auto suspended** on the **Channels** page.

## Turn on Auto

1. In **AI settings**, set **Assistance mode** to **Auto: the agent answers inside the evidence policy**.
2. Fill in the fields:
   - **Agent name**: the name visitors see on the agent's replies, always beside an **AI** mark (its word can be
     changed under Settings, Website widget, More words, Agent reply label).
   - **Handoff message**: what the agent says when it passes a visitor to your team.
   - **Auto daily limit**: how many replies the agent may send in this inbox per day (UTC), 1 to 200.
   - **Replies per conversation per day**: 1 to 50.
   - Optional: **Reply to greetings and small talk**; **Converse: answer warmly, ask follow-ups, hand off only when
     needed**; **Ask one clarifying question before handing off** (offered while Converse is off); **Keep answering
     while a person is on the way**; and a **Closing line**.
3. Tick **I have reviewed the evaluation and accept that the agent will reply to visitors in this inbox without review.**
4. Select **Save AI settings**.

Changing AI settings or knowledge makes any pending drafts out of date.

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
[Record an evaluation](/self-host/running-culpeo#record-an-evaluation). Until then, use **Drafts for human review**.
Once one is on record, **AI settings** shows the day it lapses.

### No approved source supports this reply.

Nothing published as **External** for this inbox covers the question. Add or publish knowledge, or write the reply
yourself.

### Admin has no model for Culpeo

Admin answers that it has no model it can use for Culpeo. Ask the Owner to choose one and add its provider key under
**Workspace** › **AI**.

### AI settings is missing

It shows only to people who can manage Culpeo, and only when one inbox is selected in **Inbox** or you have only one.
It is also in a conversation's details panel.
