---
title: Draft with the studio
type: task
order: 45
who: Can use
mode: both
needs: AI in Foxden Admin
keywords: ai writing, brand voice, routine, generate, copywriting, newsletter draft, picture
---

# Draft with the studio

This page lets you have the studio write a first draft of an email, a post, a page or a blog post in your company's
voice, from a brief and from what your team and your customers said. It is under **Studio** in the rail.

A draft is yours alone until you use it, and the studio never sends anything.

## Before you start

- The studio's AI runs through Foxden Admin, where the Owner chooses the models. With AI off, you write by hand.
- A person who can manage Swift sets the brand voice and what the studio may read, under **Settings** › **Writing**.
  **Take it from your website** reads up to five public pages of your site and proposes a voice; nothing is saved until
  they save it.
- To read calls, meetings and pages, Swift must be connected to Admin, with Cape, Arctic or Vulpes on the same server.
  You are offered only what you can open in that app.

## Write a draft

1. Open **Studio**. Under **Write with the studio**, choose **Email**, **Post**, **Page** or **Blog post**.
2. Say what it should say, in up to 4,000 characters (2,000 for a page or a blog post).
3. Add what it should write from: up to five pieces of material, a past email or a template to start from, or a
   customer to quote. Only words you may quote are offered.
4. Select **Draft it**, and read the result. A fact the studio was not given comes back in [square brackets]
   for you to fill in.
5. Use it: make it an email, a template, a post, a page or a blog post. It becomes an ordinary draft in that place, and
   goes out by that place's rules.

**Draft again** writes another. A draft you discard is kept for 90 days, and can be restored until then. A person can
make 30 drafts an hour.

## Choose what it writes from

- **Material** lists the calls, meetings and pages you can open, from the last two weeks.
- **Ideas from what people said** holds the messages someone chose with **Make it an idea** in the inbox. An email can
  quote one, with a link; a post is never drafted from one.
- **Your brand voice** is what every draft follows: the tone, the words you use and avoid, a sign-off, hashtags and
  example lines. **Check**, on an email, points out a word you avoid.

## Set a routine

A routine drafts for you at its time, tells you, and sends nothing.

1. On **Studio**, select **New routine**. Give it a **Name** and choose **What it makes**: an email, a post or a page.
2. Say **What to write**.
3. Choose when it runs: monthly on a day from 1 to 28, weekly, or after a meeting whose title has the words you give, up
   to 10 drafts a day. Set its time and time zone.
4. Choose what it reads: calls or meetings since the last run, and up to five pages.
5. Select **Save the routine**.

A post routine can fill a series: it drafts for the weeks that have no post. Opened from Studio, a routine lists its runs, and
**Run now** starts one. Only its owner changes what it reads and writes, or runs it; a person who can manage Swift can
switch it off or remove it.

To read calls and meetings while you are away, a routine needs your permission: on your profile in Foxden Admin, open
**Your assistant connections** and, under **While you are away**, turn on **Read as me while I am away** for Swift.

## Find the studio where you write

- An email: **Draft with AI**, and suggested subject lines, two of which you can test against each other.
- A journey: a draft for every email of it that is still empty.
- A post: **Draft with the studio**, a shorter version for one network, and drafts for a series' empty weeks.
- A page or a blog post: words for one block, and suggested titles and descriptions.
- A picture: **Make a picture** from a description, in the shape you choose. It is marked **Made with AI**, and its
  description becomes its alt text.

## With an agent

The `growth-studio` toolset drafts (`create_studio_draft`, `create_studio_post_draft`, `create_studio_page_draft`,
`create_studio_blog_post_draft`), lists material (`list_studio_material`), uses a draft (`use_studio_draft`) and makes
routines (`create_studio_routine`). What it makes is a draft, and sending it follows [the hold](/apps/swift/the-hold).

## Troubleshooting

### Studio says it cannot read as me

Your sign-in to Foxden Admin ended in this browser. Sign in to Admin again, then reload the page.

### A call or a meeting is not offered

The app it is in decides. Cape offers a call only when its own rules let the call go to AI and its transcript is
redacted; Arctic offers a meeting only to a person who may open it; Vulpes offers a page only from a space whose
managers let AI read it, and never one marked internal or confidential.

### A routine drafts nothing

Its runs say why: its permission to read as you is missing, AI is off, none of its accounts is still connected, or the
series already has its posts.
