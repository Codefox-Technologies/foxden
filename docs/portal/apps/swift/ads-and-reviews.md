---
title: Run ads and ask for reviews
type: task
order: 70
who: Can use
mode: both
keywords: ad audiences, custom audiences, conversions api, testimonials, reviews, review link
---

# Run ads and ask for reviews

This page lets you keep ad audiences and conversions in step with your ad platforms, read what the ads spent, and ask
customers for reviews and testimonials. They are under **Ads** and **Reviews** in the rail.

## Before you start

For ads, a person who can manage Swift connects the ad platforms under **Settings** › **Connections**: one key from
Zernio reaches the company's ad accounts on Google Ads, Meta, LinkedIn and Microsoft Advertising, with no platform
approval of your own. The key is typed there and never shown again. **Choose ad accounts** then lists the accounts the
key reaches, and the ticked ones become the company's. An account that still needs the platform's terms accepted says
so.

## Ads

- **Audiences** are segments kept in step with your ad accounts, once a day. Each says who it follows, where it goes,
  whether it is in step, and how many of the segment's people are sent. An audience can also be of companies, on
  LinkedIn. When one grows to ten times its size, it waits until a person accepts the new size.
- **Conversions** tell sign-ups and won deals back to your ad platforms, so their ads learn what works. Each says what
  counts, where it is told, and this month's story; a conversion can carry a fixed value or its deal's, and past ones
  can be sent.

To make one, open **Ads** and select **New audience** or **New conversion**, choose what it follows and the accounts it
goes to, and save the draft. Starting it is a manager's; anyone else asks for it there. **Pause** is open to anyone who
can use Swift.

What each ad account spent is read from the platforms each morning, in its own currency, and counts in **Results**.
**Ad accounts**, on the Ads page, says when each was last read and stops one from being used for spend.

Who may be sent to an ad platform is your rule under **Settings** › **Privacy**: everyone who has not said no, by
default, and the settings that narrow it. A form's tick and the preferences page ask the ads question, and every yes
keeps the words it was given to. Starting an audience or a conversion, people joining a live audience, and new words for
the question wait for a person who can manage Swift. Microsoft Advertising takes only people who said yes.

## Reviews and testimonials

**Reviews** holds the places you ask for reviews (Google, Trustpilot, G2, another site, each with its review link, or
the company's own page) and your testimonials. Add a place with **Add a site**.

### Ask for reviews

Select **Ask for reviews**, tick up to three places, and select **Make the email**. It opens as an email with a button
for each place, which you send like any other. Everyone it goes to is asked the same way: a segment that reads survey
answers is refused, so you cannot ask only the happy customers.

### Keep testimonials

A **testimonial** is a customer's words, the name they chose and their agreement to their use. Feature the ones your
team uses; withdraw one when they ask. Their words never change once agreed. Testimonials can show on pages and on your
website as testimonial walls.

There are three ways to an agreement:

- The customer writes on your own page, or opens the link on the testimonial's page, and agrees there.
- A person in your team ticks **We may quote them** on the words. Who ticked it and when are kept.
- With Corsac linked, a release goes out for signature: Swift makes it from the template your company shares in Corsac,
  with the customer's words filled in and locked, sends it, and reads where it stands (waiting, signed or declined).

Under **Settings** › **Writing**, a person who can manage Swift can turn on **Customer quotes need a signed release**. A
teammate's tick is then not enough: the words need the customer's own agreement, on their link or signed in Corsac.

## Ask your customers questions

Questions and their answers are Pampas forms. Your assistant can join one to Swift (`connect_pampas_survey`): each response
then counts on the person's page, in segments and in scoring. A survey made in Swift before keeps asking where it was put, its answers
keep arriving, and a segment or a score that reads them gives the same people. **Reviews** lists the ones still open to
answers by their own link, and a site's page the ones it still shows; each can be turned off there.

## With an agent

The `growth-ads` toolset reaches ad accounts, audiences, conversions and spend; `growth-feedback` reaches guides,
testimonials, review sites and surveys. An agent can preview an audience (`preview_ad_audience`); starting an audience or a conversion waits for
a person while the hold is on.

## Troubleshooting

### An audience is not in step

Its page says why: most often an ad account needs the platform's terms accepted, or the key under **Settings** ›
**Connections** no longer reaches it.
