import { SOCIAL_OPTIONS, SOCIAL_PACE, REVIEW_OPTION, REVIEW_PACE } from "@/lib/listening/sources/data-options";
import { WEB_OPTIONS } from "@/lib/listening/sources/web-options";
import { CAPABILITIES, type ServiceCapability } from "@codefox/shared/contracts/config-state.ts";
import { HEAD } from "@/lib/brand/head";
import { ZERNIO_COPY } from "@/lib/paid/words";
import { NETWORKS } from "@/lib/social/networks";
import { reachWords, SERVICE_IDS, SERVICES } from "@/lib/social/services";

export type ServiceId = ServiceCapability | "email" | "posting" | "ads" | "ai" | "signin" | "links";
export interface Choice {
  name: string;
  site?: string;
  covers: string;
  cost: string;
  setup: string;
}
export interface Requirement {
  group: string;
  href: string;
  manager: boolean;
  without: string;
  check: string;
  choices: Choice[];
}

const mail = "Email";
const posts = "Social accounts and ads";
const outreach = "Outreach";
const listening = "Listening";
const web = "Websites and forms";
const suite = "Workspace services";
const plan = "Price unverified. Check your provider’s plan.";
const included = "Uses your existing installation.";
const option = (name: string, covers: string, setup: string, cost = included, site?: string): Choice =>
  ({ name, covers, setup, cost, ...(site ? { site } : {}) });

const service = (group: string, href: string, without: string, check: string, choices: Choice[], manager = true): Requirement =>
  ({ group, href, without, check, choices, manager });

const source = (choice: Choice) => service(listening, "/listening",
  "Your other sources keep running.", "Choose this source on an active watch item. Use Read now and look for the last read time.", [choice], false);
const pair = (name: string, covers: string, setup: string) =>
  option(name, covers, `Ask the Owner to link ${name} using Connect the apps in Admin under Server, Connections. ${setup}`);

// Reuse the comparison people see when choosing a posting service. Keep price dates attached to the figures.
const postingOptions = SERVICE_IDS.map((id) => {
  const provider = SERVICES[id];
  const reach = reachWords(id, (n) => NETWORKS[n].label);
  const coverage = [reach.posts + ".", reach.cannot && reach.cannot + ".", provider.ownApp].filter(Boolean).join(" ");
  return option(provider.name, coverage.replaceAll("; ", ". "),
    `Connect company accounts at ${provider.name}. Copy an API key to Settings, Connections, save and check it. Select the accounts in Social accounts.`,
    `${provider.price.replace(/; (\w)/g, (_, first: string) => ". " + first.toUpperCase())} (6 December 2026)`, provider.site);
});

/** The installation page, get_start_steps and the operator guide use the same instructions. */
export const REQUIREMENTS: Record<ServiceId, Requirement> = {
  email: service(mail, "/settings/sending#services", "Write drafts and prepare lists. Emails, tests and emailed reports need delivery.",
    "Choose a main service and optionally a fallback. Check the connection. Send me a test sends a real message to you.", [
      option("Resend", "Shared delivery for the suite.", "Verify a sending domain at Resend. Copy an API key and From address into Email in Admin’s Server connections. Select Foxden’s mail service here.", "Free up to 3,000 emails a month and 100 a day (20 December 2026).", "https://resend.com/pricing"),
      option("Amazon SES", "Bulk delivery in an AWS region.", "Verify your identity in SES. Add the region, access key ID and secret under Add a mail service. Check sending access for your recipients.", "Essentials starts at 0.16 USD per 1,000 outgoing emails. Data charges can apply (20 December 2026).", "https://aws.amazon.com/ses/pricing/"),
      option("Postmark", "Delivery through a Postmark server.", "Verify the sender at Postmark. Copy the server API token into a new Postmark service and choose the broadcast stream.", "Basic is 15 USD a month for 10,000 emails (20 December 2026).", "https://postmarkapp.com/pricing"),
      option("SMTP", "Your own relay, shared through the suite or specific to this workspace.", "Get the host, port, security mode and sign-in from your mail host. Choose Another mail server here. The operator can also configure a shared SMTP relay on the server.", plan),
    ]),
  sender: service(mail, "/settings/sending", "A draft needs no verified domain. Small sends have a separate limit.",
    "Check the domain records, then send yourself a test from the default address.", [
      option("Sending domain", "The From address for confirmations and guide delivery.", "Add the domain and copy the displayed DNS records to your DNS host. Add a sender on that domain and make it the default.", "Your domain and mail plan."),
    ], false),
  bounceMailbox: service(mail, "/settings/sending#services", "Use provider delivery reports if your service supplies them.",
    "Check the mailbox or look for a matched report under What came back.", [
      option("IMAP", "Bounces for a server without signed reports.", "Create a dedicated mailbox with your mail host. Add its address, IMAP server, port, sign-in and folder under Bounce mailbox.", plan),
      option("Provider reports", "Bounces and complaints from supported mail services.", "Open the mail service and copy its report address to the provider’s webhook settings. Set the required signing credentials.", plan),
    ]),
  posting: service(posts, "/settings/connections#posting", "Draft posts or add a manual account and publish by hand.",
    "Check the account in Social accounts. A saved key alone cannot publish.", [
      ...postingOptions,
      option("Bluesky", "Direct posts and company replies.", "Create an app password in Bluesky. Enter it with the handle in Social accounts.", "No posting service needed.", "https://bsky.app"),
      option("Mastodon", "Direct posts on your server.", "Add the server in Social accounts. Sign in there and approve access.", "No posting service needed.", "https://joinmastodon.org"),
      option("LinkedIn", "Direct posting to profiles or pages with the corresponding app permissions.", "Register an app for the account type. Copy its ID and secret to the matching slot on Settings, Connections, register the displayed callback and sign in from Social accounts.", plan, "https://www.linkedin.com/developers/"),
      option("Meta", "Direct Facebook and Instagram posting with the relevant permissions.", "Create a Meta app, register the callback shown on Settings, Connections and paste its ID and secret there. Authorize the company accounts.", plan, "https://developers.facebook.com/"),
    ]),
  ads: service(posts, "/settings/connections#ads", "You can plan audiences without sending customer data.",
    "Check the key, then select and check each account under Ad accounts. Confirm eligibility and choose its permitted uses.", [
      option(SERVICES.zernio.name, "Google Ads, Meta, LinkedIn and Microsoft Advertising.", `Link the accounts at ${SERVICES.zernio.name}. Paste the API key here or copy the posting key using the option shown. Later changes are separate.`,
        `${ZERNIO_COPY.meter} (Recorded 20 December 2026)`, SERVICES.zernio.site),
    ]),
  outreach: service(outreach, "/settings/outreach", "Prepare sequences. Bulk email does not replace an outreach mailbox.",
    "Check a separate outreach domain first. Connecting tests access and sends a message to the owner. Check the mailbox from Home.", [
      option("Google", "Send mail and read replies through Gmail.", "Have the Owner set the Google client ID and secret in Admin’s Connections. Choose Google under Connect a mailbox and grant send and read access.", "US Workspace Starter is 7 USD per user a month with an annual commitment (20 December 2026).", "https://workspace.google.com/pricing.html"),
      option("Microsoft", "Send mail and read replies through Microsoft 365.", "Have the Owner set the Entra client ID and secret in Admin’s Connections. Choose Microsoft under Connect a mailbox and grant send and read access.", "US Business Basic without Teams is 5.40 USD per user a month paid annually (20 December 2026).", "https://www.microsoft.com/en-us/microsoft-365/business/microsoft-365-plans-and-pricing"),
      option("SMTP and IMAP", "Other mailboxes with both sending and reading.", "Ask the mail host for both servers, ports and sign-in. Enter them under Connect a mailbox on another mail service.", plan),
    ], false),
  outreachCalls: service(outreach, "/settings/connections#fennec", "Leave call steps out of the sequence.", "Check the link and Cape’s calling setup. There is no test dial here.", [
    pair("Cape", "Put people on a call list. Calling charges depend on the phone service.", "Set up calling and a number in Cape."),
  ]),
  whatsapp: service(outreach, "/settings/connections#fennec", "Use other outreach steps.", "Check templates from Home before choosing one for a sequence.", [
    pair("Culpeo", "Send approved WhatsApp templates. Messaging fees depend on your account.", "Connect your business number there and obtain approval for the template."),
  ]),
  booking: service(outreach, "/settings/connections#fennec", "Messages use the fallback wording.", "Each mailbox owner can check their default link from Home.", [
    pair("Arctic", "Personal booking links and booking events.", "Have each mailbox owner choose a default booking link there."),
  ]),
  ukRegister: service(outreach, "/settings/connections#companies-house", "Review company evidence by hand.", "Look up a UK company number with the GB rule enabled.", [
    option("Companies House", "UK company type and status.", "Create a REST API key with Companies House. Save it in Settings, Connections, and turn on the United Kingdom rule in Settings, Outreach.", plan, "https://developer.company-information.service.gov.uk/"),
  ]),
  bluesky: source(option("Bluesky", "Public posts. Anonymous search can be unavailable.", "Turn on Bluesky. Connect the company account in Social accounts for signed-in searches.", "No key required for public search.", "https://bsky.app")),
  social_search: service(listening, "/listening", "Other sources work independently. This service collects public posts on your behalf.",
    "Set up Social search. Confirm the provider and platform terms, save the key and turn on reading. Check the last read time. Only links and matches are kept.",
    Object.values(SOCIAL_OPTIONS).map(p => option(p.name, "Reddit posts and comments, LinkedIn, X and TikTok. " + SOCIAL_PACE, p.setup, p.cost, p.terms))),
  external_reviews: service(listening, "/listening", "Reviews on your own connected accounts still work without this service.",
    "Set up External reviews. Confirm the provider and platform terms, save the key and turn on reading. Check the last read time. Only links and matches are kept.",
    [option(REVIEW_OPTION.name, "Google, Trustpilot, G2, Google Play and the App Store. " + REVIEW_PACE, REVIEW_OPTION.setup, REVIEW_OPTION.cost, REVIEW_OPTION.terms)]),
  web_search: service(listening, "/listening", "Other sources keep running.", "Choose Web search, Set up. Save a key, confirm storage rights and turn on reading. Only recent result links and local matches are kept. Check the last read time.",
    Object.values(WEB_OPTIONS).map(p => option(p.name, "Hourly search for public pages. Up to 240 requests each UTC day.", p.setup, p.cost, p.terms))),
  github: source(option("GitHub", "Public issues and discussions, links only.", "Create a read-only personal token for public repositories. Open GitHub, Set up, paste the token and turn on reading.", "Use public repository access only. No private repository access is needed.")),
  stack_exchange: source(option("Stack Overflow", "New questions whose title matches, links only.", "Turn on Stack Overflow. Watch terms go to the Stack Exchange API.", "No key required. The daily quota is shared by the server address.")),
  hacker_news: source(option("Hacker News", "Public stories and comments.", "Turn on Hacker News in Sources.", "No key required.")),
  mastodon: source(option("Mastodon", "Hashtags on selected servers. Full text depends on server permissions.", "Choose Set up and add the server address. For search connect the company account too.", "No posting service needed.")),
  news: source(option("GDELT", "News headlines. Requests may be rate limited.", "Turn on News and allow time for the next read.", "No key required.", "https://www.gdeltproject.org/")),
  feeds: source(option("RSS and Atom", "Items from feeds that allow reuse.", "Choose Set up. Paste an HTTPS feed or Discourse forum address, or pick DEV, Lobsters or Show HN. Check permission for matching, retention and AI reading first. Adding the first valid feed turns reading on.", "No key required.")),
  reddit: source(option("Reddit", "Public posts only. Requires your own approved app.", "If Reddit has approved your app, use Set up to enter the client ID, secret and registered username. Confirm approval. Without approval leave Reddit off.", "Check your access agreement.", "https://www.reddit.com/prefs/apps")),
  posting_x: source(option(`X through ${SERVICES.zernio.name}`, "Searches recent public posts. Links only, no AI analysis.", `Connect a company X account through ${SERVICES.zernio.name} with reading permission. Check your allowance and turn on X search in Sources.`, "Searches count against the posting service allowance.", "https://docs.zernio.com/changelog")),
  posting_threads: source(option(`Threads through ${SERVICES.upload_post.name}`, "Keyword searches of recent public posts. Links only.", `Connect a company Threads account through ${SERVICES.upload_post.name}. Reconnect accounts added before 18 December 2026 for search permission and enable Threads search.`, "Subject to your account’s search allowance.", "https://docs.upload-post.com/api/threads-reads")),
  comments: service(listening, "/listening", "You can still monitor open sources.", "Check Your own channels for read permission and a last read time.", [
    option("Direct connection", "Company Bluesky, Mastodon, LinkedIn pages, Facebook and Instagram where permissions allow.", "Connect the company account under Social accounts and turn on reading in Sources.", "No posting service needed."),
    ...SERVICE_IDS.map(id => option(SERVICES[id].name,
      id === "zernio" ? "Company comments, mentions, tags, message alerts and reviews where supported. LinkedIn requires a company page."
        : id === "upload_post" ? "Comments on the latest 20 posts published here through this service, Threads mentions and supported message alerts." : "Replies to the latest 20 posts published here through this service and supported private message alerts.",
      `Choose ${SERVICES[id].name} on Settings, Connections, connect the company account and enable reading in Sources. Grant the listed permissions. Open private messages in the posting service.`,
      "Uses your existing posting key and the service's reading allowance. Check usage charges before enabling.", SERVICES[id].site)),
  ], false),
  incoming: service(listening, "/listening", "Open sources work independently.", "Check the provider’s last delivery and a matching watch item.", [
    option("Signed webhook", "Matches supplied by your own data provider.", "Under Bought data, add the provider and its terms. Give the receiving address and signing secret to the system that signs your deliveries.", plan),
  ], false),
  postFeeds: service(web, "/settings/studio#post-drafts", "Write posts by hand.", "Look for a new draft when the next item appears. Publishing is separate.", [
    option("Blog, RSS or Atom", "Social post drafts.", "Choose your blog or add a permitted feed in Listening, Sources. Choose the accounts and enable drafts.", "No feed key required."),
  ], false),
  addresses: service(web, "/settings/tracking#addresses", "Publish at the built-in address.", "Check the domain after the DNS change.", [
    option("DNS and web server", "Your own addresses for pages and short links.", "Ask the operator to enable custom addresses on the web server. Add a hostname and copy the displayed DNS record to your domain host.", "Your domain and hosting plan."),
  ]),
  tracking: service(web, "/settings/tracking", "Hosted pages and emails still work.", "Visit the site and look for a received visit.", [
    option("Site script", "Visits and events on a site you control.", "Add the site and paste the tracking snippet into the site template."),
  ], false),
  captcha: service(web, "/forms", "Forms accept submissions without this challenge.", "Check that the server starts with all three settings. Challenges appear after a burst of submissions.", [
    ...[["Turnstile", "https://dash.cloudflare.com/"], ["hCaptcha", "https://www.hcaptcha.com/"]].map(([name, site]) =>
      option(name!, "Optional protection for sign-up forms.", `Register the site with ${name}. Ask your operator to set the provider, site key and secret together.`, plan, site)),
  ], false),
  countries: service(web, "/settings/tracking", "Visits still count without a country.", "Look for countries in the visit report after the next update.", [
    option("DB-IP", "Country lookup using a local file.", "Allow the monthly country update, or ask the operator to install the country file in the geographic data folder.", "Free country file.", "https://db-ip.com"),
  ]),
  responses: service(web, "/forms", "There are no sign-up forms. Add contacts by hand or import a file.", "Check the destination in Pampas. Sign-ups also require mail and a default sender.", [
    pair("Pampas", "Form sign-ups.", "Connect the form here and choose it as the destination in Pampas."),
  ], false),
  contacts: service(suite, "/settings/connections#fennec", "Add contacts manually or import a file.", "Request a contact read and check the last response.", [
    pair("Fennec", "CRM contacts and deals.", "Check the link under Settings, Connections."),
  ]),
  ai: service(suite, "/settings/studio", "Write and edit by hand.", "Verify the text and image models separately in Admin. Usage limits still apply.", [
    option("Foxden Admin", "Text drafts, summaries and images using the models your Owner chooses.", "Have the Owner select providers and enter keys in Admin’s AI settings. Assign the models and enable access for this product.", "Depends on the chosen model and usage."),
  ], false),
  material: service(suite, "/settings/studio", "Write from a brief or an existing email.", "Check each source on Settings, Writing. Your access to the original still applies.", [
    option("Cape, Arctic and Library", "Calls, meetings and pages.", "Connect the source product to Admin. Enable the matching source on Settings, Writing and ask for access to the originals you need."),
  ], false),
  releases: service(suite, "/settings/studio", "Use a separate agreement where your rules allow.", "Check the template and its signature field before requesting a release.", [
    pair("Corsac", "Signed releases for customer quotes.", "Choose the release template and match the signer and fields on Settings, Writing."),
  ], false),
  destinations: service(suite, "/settings/connections", "In-app notifications still work.", "Adding a destination sends a real test. Check that the intended channel received it.", [
    option("Slack", "Channel notifications.", "Create an incoming webhook for the channel. Paste the webhook URL into a Slack destination.", plan, "https://api.slack.com/apps"),
    option("Teams", "Channel notifications.", "Create a webhook workflow for the channel. Paste its URL into a Teams destination.", plan, "https://teams.microsoft.com"),
    option("Signed webhook", "Events delivered to your own system.", "Add the receiver’s HTTPS address. Copy the signing secret to your receiver and verify deliveries."),
  ], false),
  signin: service(suite, "/settings/sending", "Use the local sign-in when running alone.", "Check your account and product access.", [
    option("Foxden Admin", "Suite sign-in and shared identity.", "Have the Owner connect the product and grant access on People. Sign in through the suite."),
  ], false),
  links: service(suite, "/settings/connections#fennec", "Local settings and storage are available when running alone.", "Check People on Home and the product links in Admin.", [
    option("Foxden Admin and Library", "Shared workspace, people and file storage.", `Connect ${HEAD.name} to Admin. Ask the Owner to link Library for files and confirm the product links on the server.`),
  ]),
};

export const serviceIds = Object.keys(REQUIREMENTS) as ServiceId[];
export const serviceLabel = (id: ServiceId) => CAPABILITIES[id].label;
