---
title: Make pages, forms and a blog
type: task
order: 30
who: Can use
mode: both
keywords: landing page, signup form, lead magnet, blog, short link, qr code
---

# Make pages, forms and a blog

This page lets you build what visitors see: landing pages, sign-up forms, guides people get by email, a blog, short
links, and the forms and guides your own website shows. Everything here is under **Pages and forms** in the rail, and
anyone who can use Swift publishes it.

## Before you start

- To put pages on an address of your own (such as go.yourcompany.com), a person who can manage Swift adds it under
  **Settings** › **Websites**. Add it, make the one DNS record it shows, and Swift checks it now and every day.
- Forms need Swift linked to Pampas, which makes and shows every form. While it is not linked, **Forms** says so, with
  **Open Products in Admin**.
- Every sign-up is confirmed by email, so forms and guides need Swift's mail service and a sender.

## Make a landing page

**Pages** are landing pages of your own, in your company's look, with a sign-up form that makes subscribers.

1. Open **Pages** and select **New page**. Start from a starter (a sign-up page, an event, a webinar, a product, an
   offer, an announcement, a guide download, a thank you page, a list of links), from blank, or with a draft from
   [the studio](/apps/swift/studio).
2. In the page editor, add blocks from the list, write in place, and see the page as a visitor gets it on a desktop
   and a phone. Saving never changes the live page.
3. Select **Publish** when it is ready. A page keeps its versions, and the card it shows where its link is shared.

A page can run a **test** of variants: the test shows each variant's figures, and a person decides what to keep; the
test never declares a winner by itself. Pages on one address share a menu, set under **Menus** on **Pages**. Taking a page
down is open at once to anyone who can use Swift. A page can also carry translations, and its page counts its visits
and sign-ups.

## Collect sign-ups with a form

**Forms** are sign-up forms: each puts the people who fill it in on the topics you choose, once they confirm their
address by email.

1. Open **Forms** and select **New form**. Give it a **Name** and select **Make the form**. Swift makes the form in
   Pampas, and it takes sign-ups at once.
2. Select **Edit in Forms** to change what it asks, what it says and how it looks. That opens the form in Pampas.
3. On its page in Swift, set what a sign-up does: the topics it joins, or the topics people choose from, the tags it
   gives, and whether it asks about ads.
4. Show it. **Share it** gives its link, a QR code and **Make a short link to this form**. **On your website** gives the
   **Code to paste**: the form shows only on the **Allowed sites** you add, and any other page that tries to frame it
   gets nothing.

**Sign-ups**, on the form's page, lists who signed up and who confirmed. A sign-up keeps the exact words the person
agreed to. The pasted code can carry ad clicks into the sign-up, so the ads it came from are known. After a burst of
sign-ups a form asks for a captcha, when whoever runs the server set one up. A person who can manage Swift archives a
form.

To use a form you already have in Pampas, select **Connect a form**: see [A sign-up that becomes a
deal](/apps/across-the-apps/sign-up-to-deal).

## Offer a guide

**Guides** are a guide, a checklist or a price book people get by email when they give their address. The file is a PDF,
an EPUB, or a Word, Excel or PowerPoint file, up to 50 MB, and people get it exactly as you upload it.

1. Select **New guide**: its name (only your team sees it) and the title people read.
2. Give it its file and its words. It takes requests once it has a file.
3. Choose how people get it: by email, or by email and a download at once on the page. Choose how it asks about your
   newsletter: together with the guide, or apart, with an unticked box.
4. Show it on a page in a **Guide** block, select **Make a landing page**, or show it on your own website.

A guide's requests list who asked, where, whether their email went, how often they downloaded it, and whether they
also joined the newsletter. A download link works for 30 days, at most 50 times.

## Write the blog

**Blog** holds every post on your company's blog, its state and when it went out.

- **New post** starts a draft only your team sees. In the post editor, write the headline, the line under it and the
  post; add pictures and other blocks from the list; see it on a desktop and a phone.
- **Publish** puts the draft live now or at a time you choose, up to a year ahead. A scheduled post goes as it was
  scheduled, after its checks pass again then. **Unpublish** and **Take off the schedule** are always open.
- **Blog settings**: the blog's name, address, look, footer, what ends every post, its feed and search engines. The
  address is a manager's to choose. **Categories** there group posts, each with a page of its own; up to 8 can be in
  the blog's menu.

The studio can draft a post. Once one is published, **Share it** offers to draft a social post about it, and an email
can start from it. Under **Settings** › **Writing**, each new blog post can become a post draft by itself.

## Make short links

**Short links** are short addresses that count clicks and send people on, for a flyer, a post or a QR code. Each goes
to one of your pages or an https address.

- A link can have a password of 12 characters or more, an end date and **Campaign tags**. **QR code** on its page shows
  the code as an SVG, which stays sharp at any size (print it at least 2 cm wide), or a PNG.
- Clicks are counted by day, by where they came from, by device and by country, and as scanned or opened, with nothing
  kept about who clicked.
- Where a live link goes never changes: turn it off first.

## Put forms and guides on your own website

**On your site** connects a website of yours.

1. A person who can manage Swift selects **Add a site**, gives its name and addresses, selects **Add the site**, and
   pastes **The site's line** on its pages, once. **Count its visits**, ticked for you, makes the same line count which
   pages are opened and where visits come from. For a site added without it, the same button is on the site's page.
2. Choose the sign-up forms and guides it may draw, each where its placeholder is, and its one pop-up and when it
   opens.
3. Under **Addresses and privacy**, list the addresses your website answers on (a copy of the line anywhere else draws
   nothing) and the privacy notice visitors read when they give their address.

Nothing shows until a person who can manage Swift turns the site on; switching it off is open at once. Its page counts
how often each part was drawn or opened, and what came through it. A site can also show testimonial walls. Visits to
your site are read under [Read your results](/apps/swift/results).

## With an agent

The `growth-pages` toolset reaches sites, pages, page tests, web addresses, menus, forms, the blog and short links;
guides are in `growth-feedback`. A page's and a post's draft are files an agent edits in the gateway's shell,
`/swift/pages/<address>.yaml` and `/swift/blog/<address>.yaml`; saving one never changes what is live. It can ask to
publish one, and that ask waits on the page for a person while the hold is on.

## Troubleshooting

### A page's address is not ready

The web address under **Settings** › **Websites** waits for its DNS record. Make the record it shows; Swift
checks again every day, or now from the address's row.

### A form says sign-ups are closed

Swift has no mail service or no sender, so it cannot confirm anyone. Set both under **Settings** › **Sending**.

### The form shows nothing on my website

The form shows only on the sites listed with it, and a site's forms show only while the site is on and its addresses
include the one the visitor is on.
