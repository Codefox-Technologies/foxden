---
title: Turn on AI and watch what it costs
type: task
order: 50
who: Owner
mode: connected
needs: an API key from an AI provider
---

# Turn on AI and watch what it costs

This page lets you, as an Owner, turn on AI for every app with one provider key in Foxden Admin, set what each app
may spend, choose its models, and see where the money goes.

## How AI reaches the apps

Every app's AI goes through Admin. No app holds a provider key, picks a model or calls a provider itself. Admin holds
the keys, decides which model answers each request, counts every call and its cost, and refuses a call that is over
an app's limits.

So:

- With no provider key in Admin, AI is off in every app.
- An app running alone, without Admin, has no AI.

An app asks for a kind of request, called a tier, and Admin's routing decides which model answers it.

| Tier | What it is for |
|---|---|
| `fast` | Quick, cheap chat completions. |
| `best` | The strongest chat model, for work that justifies the cost. |
| `realtime` | Live, in-call assistance where latency matters. |
| `transcribe` | Speech to text, for call and meeting audio. |
| `speak` | Text to speech, for spoken prompts. |
| `embed` | Text to vectors, for hybrid search. |
| `image` | Pictures, for Swift's emails, posts and pages. |

What each app uses them for:

| App | Uses AI for |
|---|---|
| Arctic | Meeting notes; speaker naming, titles, recaps and Ask; answers in the call's chat; glossary suggestions |
| Fennec | Call signals, team narrative and deal predictions; the purpose and scope line of NDAs and SOWs; call transcripts |
| Corsac | Matching the fields found on a document to its signers |
| Pampas | Grammar suggestions; generating forms, response briefs and summaries |
| Culpeo | Replies to website visitors and drafts for staff; rewriting search questions; conversation summaries |
| Cape | Call summaries, call transcripts and AI voice prompts |
| Vulpes | Ask's answers, follow-up questions and drafts; the brain's briefs and pages; hybrid search (optional) |
| Swift | Studio drafts of emails, posts and pages; subject lines and page titles; fitting a post to a network; pictures (optional) |
| Sechura | AI columns; AI steps in automations; drafts of templates |

## Add a provider key

1. Open **Workspace** › **AI**.
2. Under **Set up**, open **Add a key**. It is open already while no key exists.
3. Paste the key under **Key**.
4. Leave **Provider** at **Recognise it from the key**. For a DeepSeek or Moonshot key, choose the provider: those
   keys look like OpenAI's. A bare OpenAI key is read as OpenAI's, and a Voyage AI key is chosen by name.
5. Select **Save key**. Admin asks the provider whether it accepts the key before saving it. A refused key is not
   saved. Voyage AI offers no check that needs only a key, so its key is saved without one, and Admin says so.

The key is stored encrypted and never shown again. The activity log records which provider's key was added, never the
key. A key pasted here is used before one set on the server.

You can paste a key for Anthropic (Claude), Groq, xAI (Grok), Google (Gemini), DeepSeek, OpenRouter or Moonshot
(Kimi). Groq also serves transcription. An OpenAI or Voyage AI key can be pasted here too, and serves search by
meaning only (the `embed` tier, for example Vulpes' hybrid search), never a chat tier. A key set on the server
(`OPENAI_API_KEY`, `VOYAGE_API_KEY`) still works when none is pasted.

To take a key away, open its row's actions under **Set up** and select **Remove**. From the next request,
anything that runs on that provider's models is refused until a key is added again, or the key set on the server is
used if there is one.

## Check that each app can use AI

Once a key is added, **Set up** also has **Products**: whether each app's AI would work now. The **Products ready**
tile at the top of the page leads to it.

- An app with a problem shows **Blocked** (its AI calls fail now) or **Attention** (something optional is missing, for
  example Vulpes' hybrid search without an embeddings key), with what is wrong and the change to make. **Add a key**
  leads to the key form.
- The apps that are ready are listed after **Ready**: AI is on for each, it is within its limits, and every provider
  its models come from has a key.
- The apps that make no AI calls are listed after **Does not use AI**.

Select an app's name to open its own AI page.

## Set an app's limits

Every app has a daily call limit and a spend cap. An app nobody has set limits for runs on the defaults: 500 calls a
day and $100 per 30 days. No app is uncapped.

1. Open **Workspace** › **AI**, then select an app's name to open its page. It shows the app's limits and how
   close it is to them.
2. Under **Ceilings**, set:
   - **AI**: **Off** refuses every AI request from this app and stops its spend at once. No other app is touched.
   - **Calls per day**: blank uses the default of 500.
   - **Spend cap, 30 days (USD)**: blank uses the default of $100.
3. Select **Save ceilings**.

**Limits** on the AI page itself holds what applies across every app: calls and spend per person, and the whole
server's spend.

## Choose the model for a tier

Each app's page has a **Routing** section with one row per tier the app uses. A tier nobody has chosen a model for
uses the built-in one, so AI works with nothing set here.

1. On the app's page, find the tier under **Routing**.
2. Choose a **Model**. Models from a provider with no key are shown greyed out, marked **(key not set)**, and cannot
   be chosen.
3. Set **Max output tokens** if you want a lower ceiling on each answer.
4. Select **Save**.

To go back to the built-in model, select **Reset to built-in** on that tier.

Culpeo's `fast` tier writes the replies to website visitors. Before you route it to a model nobody has marked as
evaluated, Admin asks you to tick **Route anyway**. With such a model, Culpeo withholds every visitor reply and hands
the conversation to people. **Evaluated models** on Culpeo's page lists the models an Owner has vouched for, per tier.

## Read what AI costs

**Workspace** › **AI** shows spend over the last 7, 30 or 90 days (30 by default):

- **Spend**, **Calls** and **Products ready** at the top.
- **Daily spend**: whether the bill is steady or climbing.
- **By product** and **By model** (with each model's provider): where the money goes.

Two warnings appear when they apply:

- **calls have no price**: they ran on a model Admin has no price for, so the spend shown is lower than the real
  bill.
- **calls are not tied to a person**: the spend is counted, but not against anyone's own limit.

Each person sees their own AI calls and cost on their profile. See [Edit your profile](/run-your-company/your-profile).

## What people see when AI is off

When AI is off for an app, its summaries, drafts, suggestions and transcription do not run. That happens when Admin
has no provider key, when no model for the tier comes from a provider with a key, or when you set the app's
**AI** to **Off**. Add the key or change the routing, and the app's AI controls come back by themselves
once Admin serves them.

An app that is over its daily calls or its 30-day spend cap is refused until the window moves on or you raise the
limit.

## Troubleshooting

### "did not accept this key"

The provider refused the key. Check that you copied all of it and that it is active in the provider's console, then
paste it again. Nothing was saved. If the message is about an OpenAI key that starts with `sk-`, it may be a DeepSeek or
Moonshot key: choose that provider and paste it again.

### An app shows Blocked under Products

Read the change to make under its name. Most often a tier routes to a provider with no key: add that provider's key,
or choose a model from a provider that has one.

### Spend looks too low

Look for the **calls have no price** warning. Those calls are counted without a cost.
