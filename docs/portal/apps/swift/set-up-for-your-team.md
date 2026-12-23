---
title: Set up Swift for your team
type: task
order: 100
who: Can manage
mode: both
keywords: mail service, ses, postmark, smtp, dkim, sending domain, compliance, gdpr, webhook
---

# Set up Swift for your team

This page lets a person who can manage Swift set it up: how mail leaves, who it comes from, the social networks and
ad platforms, web addresses, privacy, the hold, webhooks, and the people who use it.

The [service guide](#service-guide) below lists the providers each feature can use and how to check them. An assistant
can read the same, and what your company has connected, with `get_start_steps` and `include_services` set to `true`.

## Before you start

**Settings** opens on **Sending**. Its parts are Workspace and Server, and You while Foxden Admin is connected. A
person who can use Swift sees the pages they may read; the pages marked here as a manager's are drawn only for a person
who can manage Swift. While Foxden Admin is connected, **People** and **Company** lead to Admin, shown to those who can
open it.

## Choose how mail leaves

Swift alone in the suite has mail services of its own, because it sends bulk mail. Under
**Settings** › **Sending**, at its foot:

1. Select **Add a mail service**: Amazon SES, Postmark, another mail server, or Foxden's mail service (the suite's own
   sender, set in Admin).
2. Make one the **Main** and, if you like, another the **Fallback**: when the main one fails, mail goes through the
   fallback. **Stop using it** takes one out of use.
3. **Check now** asks the provider and sends nothing; **Send me a test** sends one message to you through it.

Point the service's delivery reports at the address its page names. A mail server with no reports of its own
can use a **Bounce mailbox**, one per install, read by IMAP. A report with nothing signed behind it never puts an
address on the do-not-mail list by itself.

Until a mail service is in use, no marketing, test or confirmation email leaves.

## Set who mail comes from

Under **Settings** › **Sending** (Workspace):

- **Add a sender**: a From address, its name and where replies go. One is the default.
- **Add a sending domain**: the domain mail is sent from, with the DNS records it shows (SPF, DKIM with its selector,
  DMARC). Swift checks them. A new domain starts slowly, with more mail each day, until you turn its slow start off.
- **Postal address**: the address printed under every marketing email. While Foxden Admin is connected it is set there,
  on **Company**. Swift can refuse to send without one.
- **Daily limit** and **Email pace**: messages a day and a second.
- **Bounces and complaints**: the shares of hard bounces and spam complaints past which an email pauses itself, and
  how many soft bounces in a row put an address on the do-not-mail list.
- **How often one person hears from you**: the frequency cap, on marketing emails.
- Whether emails count opens and clicks.

## Connect the social networks

Under **Settings** › **Connections** (Server, a manager's): the posting service (Upload-Post, Outstand or Zernio,
one at a time) and its key, and, optionally, your own LinkedIn or Meta apps. Each secret is typed once and never shown
again. Then connect the company's accounts under **Settings** › **Social accounts**; see
[Post and listen](/apps/swift/posts-and-listening#connect-the-company-s-accounts).

## Connect the ad platforms

Under **Settings** › **Connections**: the one Zernio key that reaches the company's ad accounts on every platform. Then
choose the accounts on the **Ads** page, under **Ad accounts**. Under **Settings** › **Privacy**: who may be sent to an
ad platform (everyone who has not said no, by default), and the question your forms ask.

## Set the brand voice and languages

Under **Settings** › **Writing**: the brand voice every draft follows, what the studio may read, whether customer quotes
need a signed release, the languages you write in, the words under every email, and post drafts from your blog and
feeds. See [Draft with the studio](/apps/swift/studio).

## Add web addresses

Under **Settings** › **Websites** (a manager's): addresses of your own for pages and short links, such as
go.yourcompany.com. Add one, make the one DNS record it shows, and Swift checks it now and every day.

## A person's data, and what you keep

**Settings** › **Privacy**:

- **A person's data**: find a person by their address, then export what Swift holds about them, stop them on every
  channel, or erase them. Each lists what goes. An erasure waits for a person who can manage Swift.
- **How long it is kept**: visits, opens, and what listening heard.

The record of what changed, by whom and when, is the **Activity log**: choose **Privacy** there to read only that part,
and **Export** to keep a copy.

What a person always has, whatever is switched (an unsubscribe, a stop on the preferences page, a No where the company
shows a consent card, Global Privacy Control where it is on), cannot be turned off.

## Decide what waits for a person

**Settings** › **Privacy** holds the hold: **Anything an assistant asks to send or publish waits for a person**, on
by default. See [The hold: what waits for a person](/apps/swift/the-hold).

## Send events to other systems

**Settings** › **Connections** sends Swift's events to a Slack or Teams channel or a webhook of yours. Anyone sees it; a
person who can manage Swift adds, turns on and removes. Adding one sends it a test post, and it is added only if the
post arrives. A webhook gets a signing secret, shown once. A destination's own page chooses the events it takes and
shows its recent posts. A journey's **Webhook** step posts to one of these too. Swift has no REST API: other systems
hear from it this way.

Foxden Admin's own events page routes the suite's events, Swift's among them.

## The rest of Settings

| Page | Part | What it holds |
|---|---|---|
| **Account** | You | Your name and photo, in Admin (only while Swift is connected). |
| **People** | Workspace | Who can sign in, and what they can do (a manager's; in Admin while Admin manages people). An invitation is a link you send yourself: it works once, for a week. |
| **Company** | Workspace | Your company's name and address, in Admin (only while Swift is connected; alone, both are on **Sending**). |
| **Sending** | Workspace | Mail services, sending domains, senders, the company's name and postal address while Swift runs alone, and how much goes out. |
| **Writing** | Workspace | The brand voice, what the studio may read, customer quotes and releases, languages, and post drafts from your blog and feeds. |
| **Listening** | Workspace | The watch list's limits, what listening keeps and for how long, who may answer as the company, and the AI's reading of moods with its monthly limit. |
| **Outreach** | Workspace | Mailboxes, outreach domains, limits and pace, and the rules by country. |
| **Websites** | Workspace | What is counted on your sites (you add one in **On your site**), who is asked before their visit counts, what visitors read, your own web addresses, and how a won deal is credited. |
| **Privacy** | Workspace | The hold, one person's data, how long it is kept, and who may be sent to an ad platform. |
| **Connections** | Server | Slack, Teams and webhooks, the posting service, your own LinkedIn or Meta apps, the ad platforms, the Companies House key, and whether Swift is linked to Fennec. |
| **Updates** | Server | The version running, and moving to a newer one (only while Swift runs alone; connected, Admin updates it). |
| **Activity log** | Server | What changed in Swift, who changed it, and when (a manager's). |

**Settings** › **Social accounts** holds the company's social accounts and your own.

## Troubleshooting

### No mail service is in use

Add one under **Settings** › **Sending**, or, while Admin is connected and its sender is set, choose Foxden's mail
service.

### A sending domain will not check

Its row names the record it could not find. DNS changes can take a while to be seen; check again later.

## Service guide

Find the feature you need below. Check the connection before relying on it. Practice accounts never deliver to real recipients.
Prices are snapshots. Where a price is unavailable, check your provider’s current plan before signing up.

### Email

#### Email

Write drafts and prepare lists. Emails, tests and emailed reports need delivery.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [Resend](https://resend.com/pricing) | Shared delivery for the suite. Free up to 3,000 emails a month and 100 a day (20 December 2026). | Verify a sending domain at Resend. Copy an API key and From address into Email in Admin’s Server connections. Select Foxden’s mail service here. |
| [Amazon SES](https://aws.amazon.com/ses/pricing/) | Bulk delivery in an AWS region. Essentials starts at 0.16 USD per 1,000 outgoing emails. Data charges can apply (20 December 2026). | Verify your identity in SES. Add the region, access key ID and secret under Add a mail service. Check sending access for your recipients. |
| [Postmark](https://postmarkapp.com/pricing) | Delivery through a Postmark server. Basic is 15 USD a month for 10,000 emails (20 December 2026). | Verify the sender at Postmark. Copy the server API token into a new Postmark service and choose the broadcast stream. |
| SMTP | Your own relay, shared through the suite or specific to this workspace. Price unverified. Check your provider’s plan. | Get the host, port, security mode and sign-in from your mail host. Choose Another mail server here. The operator can also configure a shared SMTP relay on the server. |

**How to check**  Choose a main service and optionally a fallback. Check the connection. Send me a test sends a real message to you.

#### Default sender

A draft needs no verified domain. Small sends have a separate limit.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Sending domain | The From address for confirmations and guide delivery. Your domain and mail plan. | Add the domain and copy the displayed DNS records to your DNS host. Add a sender on that domain and make it the default. |

**How to check**  Check the domain records, then send yourself a test from the default address.

#### Bounce mailbox

Use provider delivery reports if your service supplies them.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| IMAP | Bounces for a server without signed reports. Price unverified. Check your provider’s plan. | Create a dedicated mailbox with your mail host. Add its address, IMAP server, port, sign-in and folder under Bounce mailbox. |
| Provider reports | Bounces and complaints from supported mail services. Price unverified. Check your provider’s plan. | Open the mail service and copy its report address to the provider’s webhook settings. Set the required signing credentials. |

**How to check**  Check the mailbox or look for a matched report under What came back.

### Social accounts and ads

#### Posting

Draft posts or add a manual account and publish by hand.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [Upload-Post](https://www.upload-post.com) | LinkedIn, Facebook, Instagram, Threads, X, TikTok, YouTube, Pinterest, Google Business Profile, Telegram, Discord and Slack. Reddit: not at the moment. Free for 2 profiles and 10 posts a month. Basic is 24 USD a month (16 paid yearly) for 5 profiles and unlimited posts. (6 December 2026) | Connect company accounts at Upload-Post. Copy an API key to Settings, Connections, save and check it. Select the accounts in Social accounts. |
| [Outstand](https://www.outstand.so) | LinkedIn, Facebook, Instagram, Threads, X, TikTok, YouTube, Pinterest, Google Business Profile and Reddit. X, Google Business Profile and Reddit need the company's own app at Outstand. Upload-Post and Zernio reach X and Google Business Profile without one. 19 USD a month with 3,000 posts, then 0.007 USD a post. Accounts are unlimited. (6 December 2026) | Connect company accounts at Outstand. Copy an API key to Settings, Connections, save and check it. Select the accounts in Social accounts. |
| [Zernio](https://zernio.com) | LinkedIn, Facebook, Instagram, Threads, X, TikTok, YouTube, Pinterest, Google Business Profile, Telegram, Discord and Slack. Reddit: not at the moment. 2 accounts free, then 6 USD an account a month (the 3rd to the 10th) and 3 USD up to the 100th. (6 December 2026) | Connect company accounts at Zernio. Copy an API key to Settings, Connections, save and check it. Select the accounts in Social accounts. |
| [Bluesky](https://bsky.app) | Direct posts and company replies. No posting service needed. | Create an app password in Bluesky. Enter it with the handle in Social accounts. |
| [Mastodon](https://joinmastodon.org) | Direct posts on your server. No posting service needed. | Add the server in Social accounts. Sign in there and approve access. |
| [LinkedIn](https://www.linkedin.com/developers/) | Direct posting to profiles or pages with the corresponding app permissions. Price unverified. Check your provider’s plan. | Register an app for the account type. Copy its ID and secret to the matching slot on Settings, Connections, register the displayed callback and sign in from Social accounts. |
| [Meta](https://developers.facebook.com/) | Direct Facebook and Instagram posting with the relevant permissions. Price unverified. Check your provider’s plan. | Create a Meta app, register the callback shown on Settings, Connections and paste its ID and secret there. Authorize the company accounts. |

**How to check**  Check the account in Social accounts. A saved key alone cannot publish.

#### Ad platforms

You can plan audiences without sending customer data.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [Zernio](https://zernio.com) | Google Ads, Meta, LinkedIn and Microsoft Advertising. Zernio bills ads at 0.01 USD per active ad a month after the first 500, and an ads connection counts as one connected account there, however many ad accounts it reaches. Audiences and conversions carry no charge of their own. (Recorded 20 December 2026) | Link the accounts at Zernio. Paste the API key here or copy the posting key using the option shown. Later changes are separate. |

**How to check**  Check the key, then select and check each account under Ad accounts. Confirm eligibility and choose its permitted uses.

### Outreach

#### Outreach email

Prepare sequences. Bulk email does not replace an outreach mailbox.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [Google](https://workspace.google.com/pricing.html) | Send mail and read replies through Gmail. US Workspace Starter is 7 USD per user a month with an annual commitment (20 December 2026). | Have the Owner set the Google client ID and secret in Admin’s Connections. Choose Google under Connect a mailbox and grant send and read access. |
| [Microsoft](https://www.microsoft.com/en-us/microsoft-365/business/microsoft-365-plans-and-pricing) | Send mail and read replies through Microsoft 365. US Business Basic without Teams is 5.40 USD per user a month paid annually (20 December 2026). | Have the Owner set the Entra client ID and secret in Admin’s Connections. Choose Microsoft under Connect a mailbox and grant send and read access. |
| SMTP and IMAP | Other mailboxes with both sending and reading. Price unverified. Check your provider’s plan. | Ask the mail host for both servers, ports and sign-in. Enter them under Connect a mailbox on another mail service. |

**How to check**  Check a separate outreach domain first. Connecting tests access and sends a message to the owner. Check the mailbox from Home.

#### Outreach calls

Leave call steps out of the sequence.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Cape | Put people on a call list. Calling charges depend on the phone service. Uses your existing installation. | Ask the Owner to link Cape using Connect the apps in Admin under Server, Connections. Set up calling and a number in Cape. |

**How to check**  Check the link and Cape’s calling setup. There is no test dial here.

#### WhatsApp

Use other outreach steps.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Culpeo | Send approved WhatsApp templates. Messaging fees depend on your account. Uses your existing installation. | Ask the Owner to link Culpeo using Connect the apps in Admin under Server, Connections. Connect your business number there and obtain approval for the template. |

**How to check**  Check templates from Home before choosing one for a sequence.

#### Booking links

Messages use the fallback wording.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Arctic | Personal booking links and booking events. Uses your existing installation. | Ask the Owner to link Arctic using Connect the apps in Admin under Server, Connections. Have each mailbox owner choose a default booking link there. |

**How to check**  Each mailbox owner can check their default link from Home.

#### UK company checks

Review company evidence by hand.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [Companies House](https://developer.company-information.service.gov.uk/) | UK company type and status. Price unverified. Check your provider’s plan. | Create a REST API key with Companies House. Save it in Settings, Connections, and turn on the United Kingdom rule in Settings, Outreach. |

**How to check**  Look up a UK company number with the GB rule enabled.

### Listening

#### Bluesky

Your other sources keep running.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [Bluesky](https://bsky.app) | Public posts. Anonymous search can be unavailable. No key required for public search. | Turn on Bluesky. Connect the company account in Social accounts for signed-in searches. |

**How to check**  Choose this source on an active watch item. Use Read now and look for the last read time.

#### Social search

Other sources work independently. This service collects public posts on your behalf.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [SocialCrawl](https://www.socialcrawl.dev/legal/terms-and-conditions) | Reddit posts and comments, LinkedIn, X and TikTok. Hourly, one request per term and selected search, up to 120 requests per UTC day. Watch terms go to the provider. One credit per search, five for LinkedIn. A pack of 20,000 credits costs £49. Checked 21 December 2026. | Create a key in the SocialCrawl dashboard. Select the searches to run for each watch term. Reddit comments count as a separate search. |
| [ScrapeCreators](https://scrapecreators.com/terms) | Reddit posts and comments, LinkedIn, X and TikTok. Hourly, one request per term and selected search, up to 120 requests per UTC day. Watch terms go to the provider. One credit per search. A pack of 25,000 credits costs US$47. Checked 21 December 2026. | Create an API key in the ScrapeCreators dashboard. Select the searches to run for each watch term. LinkedIn and X results depend on search indexing. |

**How to check**  Set up Social search. Confirm the provider and platform terms, save the key and turn on reading. Check the last read time. Only links and matches are kept.

#### External reviews

Reviews on your own connected accounts still work without this service.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [SocialCrawl](https://www.socialcrawl.dev/legal/terms-and-conditions) | Google, Trustpilot, G2, Google Play and the App Store. Every six hours, one request per listing, up to 40 requests per UTC day. Only listing IDs go to the provider. Three credits per Google listing, five per other listing per read. A pack of 20,000 credits costs £49. Checked 21 December 2026. | Create a SocialCrawl key. Add up to ten listings, one per line. Use trustpilot and a domain, g2 and a product slug, google and a place ID, play and an Android package name, or apple and a numeric app ID. App stores use the provider’s default region. |

**How to check**  Set up External reviews. Confirm the provider and platform terms, save the key and turn on reading. Check the last read time. Only links and matches are kept.

#### Open web search

Other sources keep running.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [Perplexity](https://www.perplexity.ai/en-GB/hub/legal/perplexity-api-terms-of-service-search) | Hourly search for public pages. Up to 240 requests each UTC day. US$5 per 1,000 individual searches. A successful scheduled search costs US$0.001 at the provider. Checked 21 December 2026. | Create a Search API key. To use an existing standing query, enter its Search monitor ID beside the exact watch term. Other terms use individual searches. The provider can retain queries. Leave private terms out. |
| [Brave Search](https://api-dashboard.search.brave.com/documentation/resources/terms-of-service) | Hourly search for public pages. Up to 240 requests each UTC day. Custom agreement for storage. Confirm your price with Brave. Checked 21 December 2026. | Get a Web Search API key on a plan that explicitly permits storing results. Standard search access alone is insufficient. |

**How to check**  Choose Web search, Set up. Save a key, confirm storage rights and turn on reading. Only recent result links and local matches are kept. Check the last read time.

#### GitHub issues and discussions

Your other sources keep running.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| GitHub | Public issues and discussions, links only. Use public repository access only. No private repository access is needed. | Create a read-only personal token for public repositories. Open GitHub, Set up, paste the token and turn on reading. |

**How to check**  Choose this source on an active watch item. Use Read now and look for the last read time.

#### Stack Overflow

Your other sources keep running.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Stack Overflow | New questions whose title matches, links only. No key required. The daily quota is shared by the server address. | Turn on Stack Overflow. Watch terms go to the Stack Exchange API. |

**How to check**  Choose this source on an active watch item. Use Read now and look for the last read time.

#### Hacker News

Your other sources keep running.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Hacker News | Public stories and comments. No key required. | Turn on Hacker News in Sources. |

**How to check**  Choose this source on an active watch item. Use Read now and look for the last read time.

#### Mastodon

Your other sources keep running.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Mastodon | Hashtags on selected servers. Full text depends on server permissions. No posting service needed. | Choose Set up and add the server address. For search connect the company account too. |

**How to check**  Choose this source on an active watch item. Use Read now and look for the last read time.

#### News

Your other sources keep running.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [GDELT](https://www.gdeltproject.org/) | News headlines. Requests may be rate limited. No key required. | Turn on News and allow time for the next read. |

**How to check**  Choose this source on an active watch item. Use Read now and look for the last read time.

#### RSS and Atom feeds

Your other sources keep running.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| RSS and Atom | Items from feeds that allow reuse. No key required. | Choose Set up. Paste an HTTPS feed or Discourse forum address, or pick DEV, Lobsters or Show HN. Check permission for matching, retention and AI reading first. Adding the first valid feed turns reading on. |

**How to check**  Choose this source on an active watch item. Use Read now and look for the last read time.

#### Reddit

Your other sources keep running.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [Reddit](https://www.reddit.com/prefs/apps) | Public posts only. Requires your own approved app. Check your access agreement. | If Reddit has approved your app, use Set up to enter the client ID, secret and registered username. Confirm approval. Without approval leave Reddit off. |

**How to check**  Choose this source on an active watch item. Use Read now and look for the last read time.

#### X through Zernio

Your other sources keep running.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [X through Zernio](https://docs.zernio.com/changelog) | Searches recent public posts. Links only, no AI analysis. Searches count against the posting service allowance. | Connect a company X account through Zernio with reading permission. Check your allowance and turn on X search in Sources. |

**How to check**  Choose this source on an active watch item. Use Read now and look for the last read time.

#### Threads through Upload-Post

Your other sources keep running.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [Threads through Upload-Post](https://docs.upload-post.com/api/threads-reads) | Keyword searches of recent public posts. Links only. Subject to your account’s search allowance. | Connect a company Threads account through Upload-Post. Reconnect accounts added before 18 December 2026 for search permission and enable Threads search. |

**How to check**  Choose this source on an active watch item. Use Read now and look for the last read time.

#### Company inbox

You can still monitor open sources.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Direct connection | Company Bluesky, Mastodon, LinkedIn pages, Facebook and Instagram where permissions allow. No posting service needed. | Connect the company account under Social accounts and turn on reading in Sources. |
| [Upload-Post](https://www.upload-post.com) | Comments on the latest 20 posts published here through this service, Threads mentions and supported message alerts. Uses your existing posting key and the service's reading allowance. Check usage charges before enabling. | Choose Upload-Post on Settings, Connections, connect the company account and enable reading in Sources. Grant the listed permissions. Open private messages in the posting service. |
| [Outstand](https://www.outstand.so) | Replies to the latest 20 posts published here through this service and supported private message alerts. Uses your existing posting key and the service's reading allowance. Check usage charges before enabling. | Choose Outstand on Settings, Connections, connect the company account and enable reading in Sources. Grant the listed permissions. Open private messages in the posting service. |
| [Zernio](https://zernio.com) | Company comments, mentions, tags, message alerts and reviews where supported. LinkedIn requires a company page. Uses your existing posting key and the service's reading allowance. Check usage charges before enabling. | Choose Zernio on Settings, Connections, connect the company account and enable reading in Sources. Grant the listed permissions. Open private messages in the posting service. |

**How to check**  Check Your own channels for read permission and a last read time.

#### Incoming mentions

Open sources work independently.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Signed webhook | Matches supplied by your own data provider. Price unverified. Check your provider’s plan. | Under Bought data, add the provider and its terms. Give the receiving address and signing secret to the system that signs your deliveries. |

**How to check**  Check the provider’s last delivery and a matching watch item.

### Websites and forms

#### Post drafts from feeds

Write posts by hand.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Blog, RSS or Atom | Social post drafts. No feed key required. | Choose your blog or add a permitted feed in Listening, Sources. Choose the accounts and enable drafts. |

**How to check**  Look for a new draft when the next item appears. Publishing is separate.

#### Custom web addresses

Publish at the built-in address.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| DNS and web server | Your own addresses for pages and short links. Your domain and hosting plan. | Ask the operator to enable custom addresses on the web server. Add a hostname and copy the displayed DNS record to your domain host. |

**How to check**  Check the domain after the DNS change.

#### Website visits

Hosted pages and emails still work.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Site script | Visits and events on a site you control. Uses your existing installation. | Add the site and paste the tracking snippet into the site template. |

**How to check**  Visit the site and look for a received visit.

#### Form challenges

Forms accept submissions without this challenge.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [Turnstile](https://dash.cloudflare.com/) | Optional protection for sign-up forms. Price unverified. Check your provider’s plan. | Register the site with Turnstile. Ask your operator to set the provider, site key and secret together. |
| [hCaptcha](https://www.hcaptcha.com/) | Optional protection for sign-up forms. Price unverified. Check your provider’s plan. | Register the site with hCaptcha. Ask your operator to set the provider, site key and secret together. |

**How to check**  Check that the server starts with all three settings. Challenges appear after a burst of submissions.

#### Visitor countries

Visits still count without a country.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [DB-IP](https://db-ip.com) | Country lookup using a local file. Free country file. | Allow the monthly country update, or ask the operator to install the country file in the geographic data folder. |

**How to check**  Look for countries in the visit report after the next update.

#### Form responses

There are no sign-up forms. Add contacts by hand or import a file.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Pampas | Form sign-ups. Uses your existing installation. | Ask the Owner to link Pampas using Connect the apps in Admin under Server, Connections. Connect the form here and choose it as the destination in Pampas. |

**How to check**  Check the destination in Pampas. Sign-ups also require mail and a default sender.

### Workspace services

#### CRM sync

Add contacts manually or import a file.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Fennec | CRM contacts and deals. Uses your existing installation. | Ask the Owner to link Fennec using Connect the apps in Admin under Server, Connections. Check the link under Settings, Connections. |

**How to check**  Request a contact read and check the last response.

#### AI

Write and edit by hand.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Foxden Admin | Text drafts, summaries and images using the models your Owner chooses. Depends on the chosen model and usage. | Have the Owner select providers and enter keys in Admin’s AI settings. Assign the models and enable access for this product. |

**How to check**  Verify the text and image models separately in Admin. Usage limits still apply.

#### Studio material

Write from a brief or an existing email.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Cape, Arctic and Library | Calls, meetings and pages. Uses your existing installation. | Connect the source product to Admin. Enable the matching source on Settings, Writing and ask for access to the originals you need. |

**How to check**  Check each source on Settings, Writing. Your access to the original still applies.

#### Signed releases

Use a separate agreement where your rules allow.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Corsac | Signed releases for customer quotes. Uses your existing installation. | Ask the Owner to link Corsac using Connect the apps in Admin under Server, Connections. Choose the release template and match the signer and fields on Settings, Writing. |

**How to check**  Check the template and its signature field before requesting a release.

#### Slack, Teams and webhooks

In-app notifications still work.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| [Slack](https://api.slack.com/apps) | Channel notifications. Price unverified. Check your provider’s plan. | Create an incoming webhook for the channel. Paste the webhook URL into a Slack destination. |
| [Teams](https://teams.microsoft.com) | Channel notifications. Price unverified. Check your provider’s plan. | Create a webhook workflow for the channel. Paste its URL into a Teams destination. |
| Signed webhook | Events delivered to your own system. Uses your existing installation. | Add the receiver’s HTTPS address. Copy the signing secret to your receiver and verify deliveries. |

**How to check**  Adding a destination sends a real test. Check that the intended channel received it.

#### Sign-in

Use the local sign-in when running alone.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Foxden Admin | Suite sign-in and shared identity. Uses your existing installation. | Have the Owner connect the product and grant access on People. Sign in through the suite. |

**How to check**  Check your account and product access.

#### Links to other products

Local settings and storage are available when running alone.

| Provider | Coverage and cost | How to connect |
| --- | --- | --- |
| Foxden Admin and Library | Shared workspace, people and file storage. Uses your existing installation. | Connect Swift to Admin. Ask the Owner to link Library for files and confirm the product links on the server. |

**How to check**  Check People on Home and the product links in Admin.
