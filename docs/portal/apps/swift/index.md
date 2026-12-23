---
title: Swift, the marketing app
type: concept
order: 70
who: Everyone
mode: both
---

# Swift, the marketing app

This page explains what Swift is, who works in it, and the ideas every other Swift guide builds on.

Swift (Swift Growth) is the marketing app in Foxden: campaigns, emails and journeys, pages, forms and a blog, short
links, posts on sixteen social networks, listening, outreach with calls and WhatsApp, a studio that drafts in your brand
voice, ads, reviews, and the results of all of it. It is for the people who market a company, and for the agents that
work beside them: anything an agent asks Swift to send, post or publish waits for a person's click.

## The names on the screen

The screens name the job, not the app. On them Swift is **Marketing**, Fennec is **Customers**, Pampas is **Forms**,
Culpeo is **Support**, Arctic is **Meetings**, Cape is **Phone**, Vulpes is **Documents** and Corsac is **Signatures**.
These guides keep the apps' own names, and quote a screen's words as they are printed.

A **campaign** is a goal with everything that works for it: its emails, posts, pages and more. One email sent to many
people is an **email**.

## Who uses it

Swift has two levels. The people Swift mails are **contacts**; the people who sign in are its members.

| Level | What they do in Swift |
|---|---|
| **Can use** | Plans campaigns, writes emails, journeys, pages, posts and sequences, publishes pages and blog posts, drafts in the studio, works the inbox, builds segments and reports, and releases the held things their level allows (a form's change, a page, a blog post, a short link, their own post or outreach reply). |
| **Can manage** | Everything above, plus what reaches many people or the company's name: sending or cancelling an email, starting a journey or a sequence, picking a test's winner, who a topic reaches, lifting a do-not-mail entry, erasing and exporting a person's data, members, the company's details, web addresses, senders, the daily limit, the activity log and updates. |

The **Owner** of your company manages every connected app, Swift included. When Foxden Admin manages people, the level
each person holds there is their level in Swift.

## The rail

Swift's rail has a top group, two named groups and Settings at its foot. Each row holds tabs, its list pages.

| Row | What it holds |
|---|---|
| **Home** | Your current campaign, the one thing to do next, the past seven days, what goes out next, and everything that waits. |
| **Campaigns** | Each campaign with its goal, its days and everything in it. |
| **Inbox** | **Inbox** and **Listening**: what people wrote, and what Swift listens for. |
| **Calendar** | **Calendar** and **Posts**: everything that goes out, by day. |
| **Results** | **Results**, **Website** and **Reports**. |
| **Emails** (Make) | **Emails** and **Templates**. |
| **Journeys** (Make) | Emails that go by themselves, one contact at a time, when something happens. |
| **Outreach** (Make) | Your sequences, and what they ask you to do by hand. |
| **Pages and forms** (Make) | **Pages**, **Blog**, **Forms**, **Guides**, **Short links** and **On your site**. |
| **Studio** (Make) | Drafts in your brand voice, the material they are written from, and routines that draft by themselves. |
| **People** (Audience) | **Contacts**, **Segments**, **Topics**, **Scores** and **Do not mail**. |
| **Ads** (Audience) | Audiences and conversions, kept in step with your ad accounts. |
| **Reviews** (Audience) | Where you ask customers for reviews, and the testimonials they agreed to. |
| **Settings** | You, Workspace and Server, and the company's social accounts. |

**Help** on each page says what the page is for, in the words these guides quote.

## The one hold

Mail, posts and published pages cannot be called back. So while the hold is on, which it is on a new install, anything
an agent asks Swift to send, post or publish, and anything any tool call asks for (a person's own assistant included),
waits for a person's click on the thing's own page. Stopping is never held. See
[The hold: what waits for a person](/apps/swift/the-hold).

## Swift and the other apps

Each link is made by the Owner with **Connect the apps** on Admin's **Server** › **Connections**, or on the server
with `foxden link set`. Without a link, Swift works on its own and that part is off.

- **Fennec**: Swift mails the people in Fennec. Its contacts, companies and deals reach Swift; what Swift did reaches
  each person's timeline (emails sent, clicked and answered, visits, sign-ups, downloads, a marketing score, outreach).
  Unsubscribing from everything, a bounce or a complaint stops mail in both. A mention in the inbox can become a lead
  or a note in Fennec.
- **Pampas**: every sign-up form is made and shown by Pampas, and the people who agree on it join Swift's topics.
  Without Pampas, Swift has no form for people to fill in.
- **Cape**: an outreach sequence's call step puts the person on a call list in Cape, and Cape asks Swift before each
  call whether the person is still in. A journey can start when a call is wrapped up.
- **Culpeo**: an outreach sequence's WhatsApp step sends an approved template from Culpeo's WhatsApp number, and what
  comes back reaches Swift. A message in the inbox can be handed to support.
- **Arctic**: outreach mail can carry the sender's own Arctic booking link, and a booking through it stops the
  person's sequence. A journey can start when someone books a meeting, and the studio can read a meeting as the person
  asking may see it.
- **Corsac**: a release for a customer's words can go out for signature in Corsac, on the company's own template.
- **Vulpes**: Swift keeps its files in Vulpes when the two are linked, and the studio can draft from Vulpes pages.
- **Foxden Admin**: sign-in, people, AI, and the connection your AI assistant uses.

The paths across the apps are in [A sign-up that becomes a deal](/apps/across-the-apps/sign-up-to-deal) and
[Outreach across the apps](/apps/across-the-apps/outreach-across-the-apps).

## Limits

- Swift sends no marketing email until it has a mail service: one of its own (Amazon SES, Postmark, another mail server)
  or the suite's. See [Set up Swift for your team](/apps/swift/set-up-for-your-team).
- Posts are written and scheduled without a connected account, but none is published until one is connected.
- AI (the studio's drafts, subject lines, pictures, the reading of moods and answers) runs through Admin. A Swift that
  is not connected to Admin has no AI.
- Swift has no REST API. Agents work through the Foxden gateway; other systems get signed webhooks out.
- The screens are in English. What Swift writes for readers (emails, pages, posts, the blog) can be in the languages
  you turn on.

## In this section

- [Send your first email](/apps/swift/get-started): the shortest path to an email that goes out.
- [Run a campaign](/apps/swift/campaigns): a goal, its days, everything in it, and how it went.
- [Write emails and journeys](/apps/swift/emails-and-journeys): emails, tests, templates, the archive and journeys.
- [Draft with the studio](/apps/swift/studio): drafts in your brand voice, material and routines.
- [Make pages, forms and a blog](/apps/swift/pages-forms-and-blog): pages, forms, guides, the blog, short links and
  your own website.
- [Post and listen](/apps/swift/posts-and-listening): social accounts, posts, the calendar, the inbox and listening.
- [Run outreach](/apps/swift/outreach): sequences with mail, calls, WhatsApp and LinkedIn tasks.
- [Keep your audience](/apps/swift/people-and-scores): contacts, imports, segments, topics and scores.
- [Run ads and ask for reviews](/apps/swift/ads-and-reviews): audiences, conversions, spend, reviews and
  testimonials.
- [Read your results](/apps/swift/results): revenue, costs, the website, reports and shared links.
- [The hold: what waits for a person](/apps/swift/the-hold): what is held, and who releases it.
- [Set up Swift for your team](/apps/swift/set-up-for-your-team): mail, sending, social networks, ads, compliance and
  people.

Running the server is in [Running Swift](/self-host/running-swift), and what an agent can do is in
[Swift's agent tools](/connect/swift-agent-tools).
