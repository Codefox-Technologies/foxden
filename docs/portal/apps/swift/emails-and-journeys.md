---
title: Write emails and journeys
type: task
order: 20
who: Can use
mode: both
keywords: newsletter, bulk email, journey, automation, template, a/b test, archive
---

# Write emails and journeys

This page lets you write an email to many people, and set up journeys: emails that go by themselves, one contact at a
time, when something happens. Anyone who can use Swift writes them; a person who can manage Swift sends an email and
starts a journey.

## Before you start

- Swift has a mail service and a sender ([Send your first email](/apps/swift/get-started) walks through both).
- Your contacts are on the topics they agreed to ([Keep your audience](/apps/swift/people-and-scores)).

## Write an email

Open **Emails** and select **New email**. Start from a template, a design, blank, a blog post, or like a past email.

In the editor, an email is a list of blocks, previewed on a desktop, on a phone and in the dark. **Import** brings in
Markdown or HTML. A block can show only to some readers; that is decided when the email goes, and every preview says
which version it shows. A merge field needs a fallback.

**Next: who gets it** opens the email's page, where the rest is decided:

- **Who gets it**: a topic, narrowed by a segment if you need one. **Who will and will not** counts them now.
- **Who it comes from**: the sender.
- What stops it going is said at the top of the page, and advice is under **Worth a look**.
- **Send it**: now, or at a day and time. It can also go across the hours your readers open their mail.

**Duplicate** copies an email, **Save as a template** keeps it under **Emails** › **Templates**, and a social post can
be drafted about it. While it goes, anyone who can use Swift can pause it; resuming or cancelling it is a manager's.
Until its sending domain is checked, an email goes to at most 100 people.

Once it has gone, its page says who clicked, who opened and who left. **Make a segment of these** turns one of those
groups into a segment, and **Export**, a manager's, saves it as a file.

## Test versions

Under **Test versions**, on the email's page, try two or three versions of the subject, of the email itself or of the
sender on 10 to 50% of the audience first. After the wait you set, from one hour to two days, Swift sends the version
more people clicked to everyone else (**Picked for you**), or a person picks the winner (**Let me choose**). Picking a
winner and sending it to the rest is held like a send.

## The archive and the browser copy

- **Public archives**, opened from **Emails**, are the public pages of past emails, one for each topic you turn on. An
  email shows there by its topic's choice, and you can take one out. Making an email public is held like a send.
- An email can carry a link to its web copy, **View this email in your browser**.

## Languages

Under **Settings** › **Writing**, turn on the languages you write in, up to eight with your default. An email, a
journey's email, a page or a post can then carry a translation, written by hand or drafted by AI. Only a person marks
one ready. A contact gets their own language when a translation is ready, and everyone else the default. The words under
every email are set per language.

## Build a journey

1. Open **Journeys** and select **New journey**. Start from a shape (a welcome series, a follow-up after a tag, a
   guide download or a visit to your price page, a word to quiet readers, a deal that reaches a stage, someone who
   becomes sales-ready, an anniversary) or from blank.
2. Choose what starts it. A journey starts when someone **Joins a topic**, **Signs up through a form**, **Comes to
   match rules or a segment**, **Goes quiet**, when **A date comes round**, when **A deal reaches a stage** (in
   Fennec), when **Someone does something** (opens or clicks an email, signs up, asks for a guide, views a page of your
   website, replies to outreach), or when **A score crosses a threshold**. With the apps linked, one can also start when
   someone **Books a meeting in Arctic**, when **A call with them is wrapped up in Cape**, or when someone **Signs a
   release in Corsac**.
3. Add steps on its path:

   | Step | What it does |
   |---|---|
   | **Email** | One email, in the same editor. It goes to each person as they reach it. |
   | **Wait** and **Wait until** | Wait a time, or until the person does something or crosses a score, with a lane for each outcome. |
   | **If / else** and **Split** | Two paths by a condition, or by shares to compare them. |
   | **Tag**, **Put on a topic**, **Take off a topic**, **Set a field** | Change the contact. |
   | **Tell a member** | A note on the bell of up to five members. |
   | **Task in Fennec** | A task on the person in Fennec, for the deal's owner or a member you choose. |
   | **Webhook** | A post of the contact as they are then to one of your webhooks. |
   | **Add to outreach** | Puts the person on an outreach sequence. |
   | **End** | The path ends. |

4. Read **Before it starts** and fix what it names. **Save** keeps the draft.
5. A person who can manage Swift starts it. A change to a live journey is a draft until it is published, and starting
   or publishing is what lets its mail go.

A journey's page shows who is where on its path, how each step does, and what waits for a person. **The frequency cap**
limits how many marketing emails one person gets; a journey email waits for a person at the cap unless it is set to go
even then. Changing a live journey asks what happens to the people in it: **Move people to the new path**, or **Keep
everyone on the version they started**.

A journey lets in a set number of people a day. Those past it wait on its people list until a manager selects **Let them
in**; anyone who can use Swift can select **Leave them out**. Anyone can pause a journey, and a manager resumes it.

## With an agent

An agent reaches emails, journeys, templates, the archive, languages and mail services through the `growth-email`
toolset (see [Swift's agent tools](/connect/swift-agent-tools)). An email and a template are files it edits in the
gateway's shell, `/swift/emails/<name>.yaml` and `/swift/templates/<name>.yaml`; saving one never sends. Its tools call
an email a campaign: it can check one (`check_campaign`) and ask to send it (`send_campaign`, with the fingerprint
`get_campaign` gives). While the hold is on, its send, a journey's start and any change it publishes wait for a person.

## Troubleshooting

### The email cannot go yet

Its page names each thing that stops it: most often the mail service, a sender whose domain is not checked yet, or a
merge field with no fallback. Fix each, then look again.

### An email paused by itself

Swift pauses a send when the share of hard bounces or spam complaints passes the limits under **Settings** ›
**Sending**. The email's page says which, with its figures. Look at the list before resuming it.
