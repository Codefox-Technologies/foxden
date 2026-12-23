---
title: Fennec, the CRM
type: concept
order: 10
who: Everyone
mode: both
---

# Fennec, the CRM

This page explains what Fennec is, who works in it, and the ideas every other Fennec guide builds on.

Fennec is the sales CRM in Foxden. It holds the people, companies and opportunities your sales team works, and
carries each one from a first enquiry to a signed agreement. Every call, email, meeting and stage change lands on the
record's timeline, so anyone opening a record sees what happened and what is due next.

## Leads, contacts and opportunities

Fennec keeps a person in one of two places, and that split is the idea to learn first.

| Record | What it is | Where you find it |
|---|---|---|
| Lead | A person who is not on an opportunity yet: an enquiry, an import, a referral | **Leads** |
| Opportunity | A sale you are working: one pipeline, one stage, a value, an owner and a close date | **Opportunities** |
| Contact | A person on an opportunity | **Contacts** |
| Company | The organisation a lead or contact works for | **Companies** |

A lead moves through lead stages. A new install has **New**, **Attempted**, **Contacted**, **Meeting booked** and
**Meeting held**, plus **Converted** for leads that became an opportunity, **Nurture** for leads parked to revisit
later and **Disqualified** for leads taken out of the work.

When a lead is worth pursuing, you **convert** it: Fennec opens an opportunity on a pipeline, and the person becomes a
contact on it. As the Contacts page puts it: "People become Contacts once their lead is converted into an Opportunity.
Until then they live in the Leads bucket." A lead converts only from a stage set to allow it. On a new install those
are **Attempted**, **Contacted**, **Meeting booked** and **Meeting held**. If the person's company already has an open
opportunity, Fennec offers to add them to it instead of opening a second one.

Companies are made for you: when a person arrives with a company name, Fennec files them under that company and
creates it when it is new. The person's name, email and phone follow them everywhere; the company, location and
qualification fields belong to the lead.

Fennec's screens say "opportunity". Agent tools and exports say "deal" for the same record. A person who can manage
Fennec can also rename leads, opportunities and partners for your team, so your screens may say "Enquiry" or "Project"
instead. These guides use the default words.

## Pipelines and stages

An opportunity sits on one pipeline, at one stage. A new install has one pipeline, **Sales**, with the stages
**Qualified** (weight 30), **Proposal** (60), **Negotiation** (80), **Won** and **Lost**. A stage's weight is the share
of an opportunity's value that counts in the weighted pipeline. An opportunity that sits in a stage longer than that
stage's **Days before stuck** is marked stuck on the board; a stage with that left blank, as on a new install, uses 30
days.

Each pipeline belongs to a brand: a name your team sells under, with its own email templates, sender and the person
who signs its agreements. Most teams have one brand.

## Who sees what

Every record in Fennec is visible to everyone who can use Fennec. There is no per-record sharing.

What differs is whose numbers you see and what you can change:

| Level | What they do in Fennec |
|---|---|
| **Can use** | Works leads, opportunities, contacts and tasks. The Overview and Reports show their own numbers. Sees a few setup pages, such as **Pipelines**, **Templates** and **Automation**, without changing them; the rest of the setup is hidden. |
| **Team lead** | Everything above, and "Sees the team's numbers and records. Cannot change the setup." Picks one person or the whole team on the Overview and Reports. |
| **Can manage** | Sets Fennec up for the team: people, pipelines, rules, fields, options, targets. Sees the team's work. |

The **Owner** of your company manages every connected app, Fennec included. A few things carry their own sharing:
reports and dashboards are shared with **Only you**, **You and the managers** or **Everyone**; a saved view of a list
is yours alone or the whole team's; and a document marked confidential is kept from everyone but the managers unless a person who can manage Fennec
changes **Who sees confidential documents** to everyone.

## Fennec and the other apps

- **Corsac**: an opportunity's agreements are drafted, sent and signed in Corsac, and Fennec shows when they are opened
  and signed.
- **Pampas**: each response to a form can arrive in Fennec as a lead. The tutorial
  [Turn a website enquiry into a signed agreement](/apps/across-the-apps/enquiry-to-signed-agreement) follows that path
  end to end.
- **Culpeo**: a support conversation shows who the visitor is in Fennec, by the email they gave, and **Add as a lead**
  opens a lead from the conversation. A support person who also uses Fennec sees their last meeting and last call
  there. A contact's and a company's page show their open and recent support conversations in a **Support** card, each
  with its status and who has it, to a person who may open those conversations in Culpeo.
- **Arctic** and **Cape**: finished meetings and calls land on the timelines. A meeting that is deleted in Arctic or
  made Private leaves the timelines again. When someone phones, Cape names the caller from Fennec, with the lead,
  opportunity or contact it opens, its stage and its owner, or says the number is not in Fennec.
- **Vulpes**: client documents and deal rooms live in Vulpes when the two are linked.
- **Swift**: a person's, a company's and an opportunity's page show a **Marketing** card with what Swift sent them and what they did.
- **Sechura**: a company's and an opportunity's page show a **Work** card with the client's open work: each record's stage, who has it and when it is due. It shows only what you may see in Sechura.
- **Foxden Admin**: sign-in, people, AI and the connection your AI assistant uses.

## Limits

- AI in Fennec (call notes, drafted agreement lines) runs through Admin. A Fennec that is
  not connected to Admin has no AI, and no AI assistant can reach it.
- Fennec sends email (automation emails, partner portal invitations) only when email is set up on the
  server. See [Set up email](/self-host/email).
- Gmail, Google Calendar and Outlook reach the timelines only when the server has Google or Microsoft set up and each
  person connects their own account.
- **Download PDF** on a quote appears only when the server runs the PDF renderer. **Print / save as PDF** always works.
- The screens are in English.

## In this section

- [Add your first lead and open an opportunity](/apps/fennec/get-started): the shortest path to a working pipeline.
- [Work your leads](/apps/fennec/work-your-leads): add and import leads, work them through the stages, convert them.
- [Move opportunities through the pipeline](/apps/fennec/manage-opportunities): the board, quotes, agreements, won and
  lost.
- [Keep contacts and companies](/apps/fennec/contacts-and-companies): people, companies, duplicates, mail and calendar.
- [Read your sales numbers](/apps/fennec/read-your-numbers): the Overview, reports and targets.
- [Set up Fennec for your team](/apps/fennec/set-up-for-your-team): the business clock, pipelines, routing, agreements
  and people.
- [Use the partner portal](/apps/fennec/partner-portal): for partners who refer business to your company.
