---
title: Read your results
type: task
order: 80
who: Can use
mode: both
keywords: analytics, attribution, revenue, website analytics, report, followers, social accounts
---

# Read your results

This page lets you read what marketing did: revenue credited to it, the deals it touched, what it cost, what your emails
and posts did, your website's visits, and reports of your own. Everything here is under **Results** in the rail.

## Before you start

- Revenue and won deals need Swift linked to Fennec: Fennec's deals, open, won and lost, reach Swift, and Swift credits
  each won deal to the touches of its people.
- What each channel cost needs no Fennec: ad spend read from your ad accounts, and the costs you add by hand.
- Website figures need your website added on **On your site** with **Count its visits** on, and its one line pasted on
  its pages. What is counted, and its **Privacy choices** link, are under **Settings** › **Websites**.

## Revenue, costs and won deals

**Results** opens on the revenue credited to marketing in the period you choose, in Fennec's time zone. Under it:

- **By channel**: what each channel brought and what was spent on it. The **Credit model** switch changes how a won deal
  is shared among the touches of its people: **First touch**, **Last touch** or **Linear**. Credit is a model, not a
  fact.
- **Costs you entered**: what you spent outside your ad accounts, such as an event or a designer. A person who can
  manage Swift selects **Add a cost**. Spend read from ads is changed in Ads.
- **Won deals**: every deal won in the period with the path that led to it, and whether marketing brought it, helped it,
  or had no touch. Each opens in Fennec.
- **The pieces that brought customers**: the emails, pages, posts and links behind those deals.

With no won deal to show, **By channel** still says what was spent.

The rest of the page is your sends, your audience and your posts: **Latest sends**, **Audience growth** and **Social
posts**.

## Choose how deals are credited

A person who can manage Swift sets it under **Settings** › **Websites**, **Credit for won deals**: how far back a touch
counts, the model shown first, and who sees revenue, managers or everyone.

## Your website

**Website** shows your tracked sites' visits by day: where they came from, the pages, devices and places, and who is on
the site right now. Choose today, 7, 30 or 90 days, or 12 months, and compare it with the period before.

**Actions** are what visitors did, such as a button press or a form. **Add a goal** makes an action, a page viewed or a
sign-up count as a conversion, with what it is worth if you like; the conversion rate is converting visitors over
visitors.

The figures can be exported and shared, and the bell says when visits jump well past the usual for the hour.

A remembered browser that is joined to a person carries its visits to that person's touches, and with Fennec linked, a
known person's visits reach their timeline in Fennec, one entry a day.

## Emails

**Latest sends** on **Results** lists your emails, each with who clicked and who opened. An email's own page tells its
story. Clicks lead. Opens are counted "at least", since some mail apps open every email, and clicks a mail scanner
likely made are counted apart.

## Followers of your social accounts

Swift reads each connected account's followers once a day, as its network counts them, and keeps one count a day. On
**Settings** › **Social accounts**, each account says its latest count; open it for **Followers**: the count, the change
over 7, 30 and 90 days, and a line of the last 90 days. Where its network counts them, it also says how many accounts it
follows and how many posts it has.

- A day with no count is a gap, never a zero: shaded on the line and named under it. A read that failed says why, and
  is tried again the same day.
- Counts are never added across networks: a follower on Bluesky and a follower of a LinkedIn page are different things.
- You see the followers of the accounts you see there: the company's, your own, and, if you can manage Swift,
  other people's own.
- A disconnected account keeps no counts. LinkedIn's are kept for a year, as LinkedIn's terms ask.

Which accounts have a count:

| Account | Followers | Also |
|---|---|---|
| Bluesky | Yes | Following, posts |
| Mastodon | Yes | Following, posts |
| A LinkedIn company page | Yes | |
| A LinkedIn member's own profile | No: LinkedIn gives it only with a permission Swift does not ask for | |
| A Facebook Page | Yes | |
| An Instagram professional account | Yes | Following, posts |
| Through Zernio | Yes, on a plan with analytics | |
| Through Outstand | Yes, except X (every X read is paid from the company's X allowance) | Following, posts |
| Through Upload-Post | Yes, for a Facebook Page or a LinkedIn company page, not a personal profile | Following and posts on Bluesky and Mastodon |
| Posted by hand | No | |

Swift starts counting the day an account is connected: the networks and services keep no earlier history it reads.

## Reports, links and emails

**Reports** holds three things:

- **Reports**: **New report** makes one from the data Swift keeps (people, sends, journeys, posts, pages and forms,
  mentions and more), as a table or a chart, and saves it. Revenue and ads are for people who can manage Swift. A report
  can be exported as CSV.
- **Links**: **New link** makes a read-only page of results, or of up to 10 saved reports, that anyone with the link
  opens without signing in, in your brand. It can have a password of 12 characters or more and an end date, and you can
  end it at any time.
- **Emails**: **New email** sends the figures every week or every month, to people here, to a channel, or to up to 10
  addresses outside. **Send me a preview** sends one to you first.

A link or an email that shows revenue, or an email to an outside address, waits for a person who can manage Swift.

## With an agent

The `growth-results` toolset reaches goals, website and email results, revenue, won deals, costs, tracking and reports.
An agent can read revenue (`get_revenue`) or an email's results (`get_campaign_results`), and make a report; sharing one
outside waits for a person while the hold is on. An account's followers, day by day with its changes, come with
`get_social_account` (the `growth-posts` toolset).

## Troubleshooting

### Revenue is empty

Swift reads won deals from Fennec: check that the two are linked (**Settings** › **Connections**), and that the period
holds won deals.

### An account has no follower count

Its **Followers** page says why: the account is posted by hand, its network gives no count for it, the posting
service's plan leaves follower figures out, or the last read failed (it is tried again within six hours). A count shows
the day after the account is connected at the latest.

### A site sends no visits

Its page on **On your site** says whether it is heard from. The line must be on the site's pages, and the address the
visitor is on must be one of the site's addresses.
