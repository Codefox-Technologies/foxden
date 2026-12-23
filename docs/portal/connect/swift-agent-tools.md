---
title: Swift's agent tools
type: reference
order: 25
who: Developer
mode: connected
---

# Swift's agent tools

Swift offers 561 tools to AI agents, and its pages, blog posts, emails, templates and sign-up forms as files in the gateway's shell
(`/swift/pages`, `/swift/blog`, `/swift/emails`, `/swift/templates`, `/swift/forms`, each with a `README.md`). An agent reaches them
through the Foxden gateway like every app's ([The AI gateway](/connect/gateway)), under the prefix `growth_`: Swift's
`list_campaigns` is `growth_list_campaigns`. This page lists the eleven job-sized toolsets that split them, what an agent
reads first, and what always waits for a person.

## Start here

1. `growth_whoami`: who the agent is in Swift (a member can use it; a manager can manage it).
2. `growth_get_audience_summary`: the audience at a glance.
3. `foxden_status` carries Swift's own guide, one line per area. `growth_get_growth_guide` gives one area's whole guide
   before the agent uses that area's tools.

Each area's `list_*` tool gives the ids its other tools take.

## The eleven toolsets

A connection can be narrowed to one or more sets with `?toolset=` on its address. Each of Swift's tools is in exactly
one set, and each set, with the gateway's own tools, stays within the 128 tools some clients stop at.

| Toolset | Tools | What it is for |
|---|---|---|
| `growth-email` | 100 | Campaigns, journeys, templates, senders, mail services, whether mail arrives, languages and who is not mailed. |
| `growth-posts` | 95 | Social accounts, posts, the queue and calendar, videos, listening and replies. |
| `growth-pages` | 77 | Sites, pages, page tests, web addresses, menus, forms, the blog, short links and QR codes. |
| `growth-results` | 59 | Goals, website and campaign results, revenue, won deals, costs, tracking and reports. |
| `growth-outreach` | 64 | Sequences, prospects, outreach mailboxes and domains, replies, rules and tasks. |
| `growth-feedback` | 24 | Guides, testimonials, review sites and surveys. |
| `growth-people` | 51 | Contacts, imports, segments, topics, scoring and the Fennec link. |
| `growth-settings` | 28 | Members, the company, the hold, destinations and events, and a person's data. |
| `growth-ads` | 32 | Ad accounts, audiences, conversions and spend. |
| `growth-post-library` | 3 | Links that show a post to someone outside, beside `growth-posts`. |
| `growth-studio` | 28 | Drafts for every channel, the brand voice, pictures, routines and customers' own words. |

`foxden toolsets`, in `foxden_shell`, describes each set too.

The bell, reporting a bug and updates are not Swift's: Foxden Admin's tools do them for every app, such as
`admin_list_my_notifications`, `admin_report_bug` and `admin_update_product` (see
[Foxden Admin's tools](/reference/agent-tools/admin)).

## What waits for a person

While Swift's hold is on (`growth_get_agent_hold`), anything a tool asks to send, post, publish, reply or make public
waits for a person: the call answers that it waits, `growth_list_waiting` lists it, and a person releases it or sends
it back with a reason the agent can read. This holds on any connection, a person's own assistant included. No tool can
turn the hold off. Stopping (pausing a send, taking a page down, turning a link off, stopping a sequence) is never held.
See [The hold: what waits for a person](/apps/swift/the-hold).

A tool that sends or destroys takes `confirm`: repeat its id. A send takes the fingerprint its `get_*` tool gave, so
it sends what was read.

## Tools that wait on a model

`growth_make_image`, `growth_suggest_reply` and every `growth_create_studio_*draft` tool wait on a model before they
answer, for up to two minutes. Give each a call or a script of its own. A scheduled call to a tool that
returns another product's content or a person's own words (the studio's material and drafts, what listening heard, a
contact's details) keeps its outcome and no text.

## Events

Swift sends its own catalogue of 23 events to the destinations under **Settings** › **Connections**:
contacts added, subscribed, unsubscribed, put on the do-not-mail list or erased; sign-ups, imports and guide requests;
campaigns sent, bounces, complaints and clicks; journeys entered and finished; posts, pages and blog posts published;
survey answers, and testimonials agreed; and outreach enrolled, sent, replied and stopped. Four of them
are also suite events, routed by Foxden Admin's events page: `growth.form.signed_up`, `growth.campaign.sent`,
`growth.post.published` and `growth.outreach.replied` (see [Events](/reference/events)).

Swift has no REST API: an agent works through the gateway, and another system hears from Swift through these events.
