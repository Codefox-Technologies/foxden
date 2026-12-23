/**
 * What a product has configured. It reports facts only (status, source, key names), never words and never a value:
 * every sentence is in {@link CAPABILITIES}.
 * No `node:*`, no zod, and nothing that imports zod (`env/predicates.ts`, not `env/index.ts`): the CLI compiles
 * this without `packages/shared/node_modules`.
 */

import { originFor } from "../apps/registry.ts";
import type { AiUse } from "../ai/mode.ts";
import { allowedEmailDomains, entraConfigured, googleOAuthConfigured, inferEmailBackend } from "../env/predicates.ts";
import { canonicalSuiteFacts, suiteLink } from "../env/suite.ts";
import { PRODUCT_LINKS, type ProductLink } from "../env/links.ts";
import { providerStatus } from "../integrations/config.ts";
import type { AppId } from "./events.ts";

/**
 * Only the product's mirror can report these. Older mirrors and the environment alone must stay silent about
 * unknown facts.
 */
function optionalService(label: string, turnsOff: string, fix: string) {
  return { label, turnsOff, fix, states: { ready: "Configured", missing: "Not configured" },
    misconfigured: { state: "Needs attention", reason: "Check the connection", fix } };
}

const listen = (name: string, setup: string) => optionalService(name, `No new matches from ${name}`,
  `${setup} in Listening, Sources and turn on a watch item for it`);

export const SERVICE_CAPABILITIES = {
  sender: optionalService("Default sender", "Confirmation and delivery emails need a sender", "Add a domain and choose a default sender in Settings, Sending"),
  bounceMailbox: optionalService("Bounce mailbox", "Mail servers without delivery reports cannot return bounces by mailbox", "Add and check an IMAP mailbox in Settings, Sending"),
  outreach: optionalService("Outreach email", "Sequences cannot send from a personal mailbox", "Verify a separate domain and connect a mailbox in Settings, Outreach"),
  outreachCalls: optionalService("Outreach calls", "Sequences cannot add people to a call list", "Link Cape using Connect the products in Server, Products"),
  whatsapp: optionalService("WhatsApp", "Sequences cannot send WhatsApp messages", "Link Culpeo using Connect the products in Server, Products and approve a template in Culpeo"),
  booking: optionalService("Booking links", "Booking fields use their fallback words", "Link Arctic using Connect the products in Server, Products and set a default booking link in Arctic"),
  ukRegister: optionalService("UK company checks", "The UK register cannot be checked", "Set the Companies House key in Settings, Outreach and enable the GB rule"),
  bluesky: listen("Bluesky", "Turn on Bluesky"),
  mastodon: listen("Mastodon", "Add a Mastodon server"),
  social_search: listen("Social search", "Choose a data provider and networks, confirm terms, save a key and turn on Social search"),
  external_reviews: listen("External reviews", "Add review listings and a provider key, confirm terms and turn on External reviews"),
  web_search: listen("Open web search", "Choose a search provider, confirm storage rights, add its key and turn on web search"),
  github: listen("GitHub issues and discussions", "Add a read-only token for public repositories and turn on GitHub"),
  stack_exchange: listen("Stack Overflow", "Turn on Stack Overflow"),
  hacker_news: listen("Hacker News", "Turn on Hacker News"),
  news: listen("News", "Turn on News"),
  feeds: listen("RSS and Atom feeds", "Add a feed"),
  reddit: listen("Reddit", "Connect an approved Reddit app"),
  posting_x: listen("X through Zernio", "Connect a company X account through Zernio and enable search"),
  posting_threads: listen("Threads through Upload-Post", "Connect a company Threads account through Upload-Post and enable search"),
  comments: optionalService("Company inbox", "Comments and mentions are not read", "Connect a readable company account in Social accounts and check Listening, Sources"),
  incoming: optionalService("Incoming mentions", "An outside provider cannot submit matches", "Set up signed delivery in Listening, Sources"),
  contacts: optionalService("CRM sync", "Contacts and deals are not read from the CRM", "Link Fennec using Connect the products in Server, Products and check the contact read in Settings, Connections"),
  material: optionalService("Studio material", "The studio cannot use calls, meetings or pages from other products", "Connect the source product and enable it in Settings, Writing"),
  releases: optionalService("Signed releases", "Customers cannot sign a release for a quote", "Link Corsac using Connect the products in Server, Products and choose a release template in Settings, Writing"),
  responses: optionalService("Form responses", "Responses cannot come in from Pampas", "Link Pampas using Connect the products in Server, Products and choose a response destination in Pampas"),
  destinations: optionalService("Slack, Teams and webhooks", "No notifications go to other services", "Add and test a destination in Settings, Connections"),
  addresses: optionalService("Custom web addresses", "Pages and short links use the built-in address", "Enable custom addresses on the server and verify DNS in Settings, Websites"),
  postFeeds: optionalService("Post drafts from feeds", "Feeds do not create new post drafts", "Choose a feed in Settings, Writing"),
  tracking: optionalService("Website visits", "There are no visits to report", "Add the tracking code to your website and check for a visit in Settings, Websites"),
  captcha: optionalService("Form challenges", "Forms cannot challenge bursts of submissions", "Set the captcha provider, site key and secret together on the server"),
  countries: optionalService("Visitor countries", "Visits are counted without countries", "Check the country file update or install the DB-IP country file on the server"),
};
export type ServiceCapability = keyof typeof SERVICE_CAPABILITIES;
const serviceIds = Object.keys(SERVICE_CAPABILITIES) as ServiceCapability[];

export const CAPABILITY_IDS = [
  "ai", "email", "mailbox", "calls", "signin", "links", "google", "microsoft", "people",
  "posting", "ads", ...serviceIds,
] as const;
export type CapabilityId = (typeof CAPABILITY_IDS)[number];

export type ConfigStatus = "ready" | "missing" | "misconfigured";

/** The suite (Admin's gateway, `suite.env`, the box key) or this product's own keys. */
export type ConfigSource = "suite" | "own";

export interface ConfigItem {
  id: CapabilityId;
  status: ConfigStatus;
  /** Present when ready. */
  via?: ConfigSource;
  /** Secret-free specifics the page may show: names, never values. */
  detail?: string;
}

export interface ConfigState {
  items: ConfigItem[];
  /**
   * Whether this product's end of each product-to-product link is there, never a value. Admin puts both ends
   * together. Absent from an older product.
   */
  links?: LinkEnd[];
}

/** The row's `id`, and whether this product holds what that end needs. */
/**
 * Steps an integration needs that no key shows, reported as a link end by the one product that can see them. The
 * ids are fixed.
 */
export const STEP_FACTS = {
  /** Cape sends every account's calls to Fennec, and has offered it the people it saved before the two were linked. */
  capeCallsToFennec: "cape:calls-to-fennec",
  /** Fennec has Corsac templates chosen for its deal agreements (`paper_templates`). */
  fennecPaperTemplates: "fennec:paper-templates",
  /** Culpeo's mail provider has handed it an email: support by email works, not only is set. */
  culpeoMailArrived: "communications:mail-arrived",
} as const;

export interface LinkEnd {
  id: string;
  ready: boolean;
}

/** `fix` names the console page and button that do it. */
export interface CapabilityWords {
  label: string;
  /** What is switched off while it is not ready, in the operator's terms. */
  turnsOff: string;
  /** The exact fix when it is missing. */
  fix: string;
  /** This capability's own words for ready and for missing, where "Set up" would not say it. */
  states?: { ready: string; missing: string };
  /**
   * For when "Half set up" and the missing fix would not say it. The state is a chip's few words; the reason, with
   * `detail` in brackets, leads the fix.
   */
  misconfigured?: { state: string; reason: string; fix: string };
}

/**
 * A fix names the place in Admin's console, in the words the console draws; a command only for what the console
 * cannot set.
 */
export const CAPABILITIES: Record<CapabilityId, CapabilityWords> = {
  ...SERVICE_CAPABILITIES,
  ai: {
    label: "AI",
    turnsOff: "AI is off: summaries, drafts, suggestions and transcription do not run",
    fix: "Connect this product to Foxden Admin with Connect the products on Admin's Server › Products: AI runs only through Admin's gateway, whose vendor key is added once on Admin's AI page",
    misconfigured: {
      state: "Not served",
      reason: "Connected, but Admin has no vendor key or model for this product's AI",
      fix: "Add a vendor key on Admin's AI page, or route the tier named here to a model whose vendor has a key (AI, then this product). The product's AI controls come back by themselves once the gateway serves them",
    },
  },
  email: {
    label: "Email",
    turnsOff: "Email is off: invitations, signing requests, password resets, notifications and shared links are not emailed, so each link has to be passed on by hand",
    fix: "Set up Email on Foxden Admin's Server › Connections: one sender address and one Resend key for every product on the server, and the products that send mail restart when it is saved",
  },
  mailbox: {
    label: "Support by email",
    turnsOff: "Email customers send to your support address does not arrive in Culpeo, so somebody has to answer it elsewhere",
    fix: "Set it up under Support by email on Foxden Admin's Server › Products › Culpeo: a domain for receiving it, and the signing key of the service that receives it",
  },
  calls: {
    label: "Calls",
    turnsOff: "Calls are off: nobody can place or take a call, and click-to-call in Fennec has nowhere to go",
    fix: "Connect the carrier from Cape's Settings › Provider, which lists what is missing. Twilio is six values set on Foxden Admin's Server › Products › Cape: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET, TWILIO_TWIML_APP_SID and TWILIO_PREFLIGHT_APP_SID, then Restart to apply. For Telnyx, set CAPE_VOICE_DRIVER to telnyx on that page and Restart to apply, then paste its keys on Cape's Settings › Provider",
  },
  signin: {
    label: "Sign-in",
    turnsOff: "Sign-in is limited: only the password door works, and nobody from a company domain can sign in",
    fix: "Set up Google or Microsoft on Foxden Admin's Server › Connections, whichever people sign in with: every product uses that one client and restarts when it is saved. A product that signs people in by itself also takes the company's email domains, which the console does not set yet: `foxden suite set ALLOWED_EMAIL_DOMAINS`, then `foxden suite sync`",
  },
  google: {
    label: "Google",
    turnsOff: "Google is not connected: people cannot link their Google calendar or mail, so meetings and mail from Google are not picked up",
    fix: "Create the Google OAuth client once for the whole suite, then paste its ID and secret under Google on Foxden Admin's Server › Connections",
  },
  microsoft: {
    label: "Microsoft",
    turnsOff: "Microsoft is not connected: people cannot link their Outlook calendar or mail, so meetings and mail from Microsoft 365 are not picked up",
    fix: "Register the Entra app once for the whole suite, then paste its ID and secret under Microsoft on Foxden Admin's Server › Connections",
  },
  links: {
    label: "Links to other products",
    turnsOff: "Links are off: this product cannot hand work to the others, and the app switcher shows fewer products",
    fix: "Press Connect the products on Foxden Admin's Server › Products: it wires every link from the box key and gives each product its Admin address and feed secret",
  },
  people: {
    label: "People",
    turnsOff:
      "People are managed in two places: this product's own People page still invites, sets levels and removes people, and a level set in Admin does not reach it",
    fix: "First check each person's level for this product on Admin's People page: Admin's level replaces the product's own at the next sign-in, and a person with no access in Admin is turned away. Then `foxden config set PEOPLE_MANAGED_BY admin --product <id>` and `foxden config set ACCESS_ENFORCEMENT enforce --product <id>` (Culpeo: `STAFF_MANAGED_BY admin` alone), then `foxden restart`",
    states: { ready: "Managed in Admin", missing: "Managed in this product" },
  },
  posting: {
    label: "Posting",
    misconfigured: { state: "Needs attention", reason: "The service refused the key", fix: "Check the posting key in Settings, Connections" },
    turnsOff: "Posting is not connected: posts are written and scheduled, but none is published to a social network",
    fix: "Connect the company's accounts on Swift's Social accounts page, through a posting service or a network's own sign-in",
  },
  ads: {
    label: "Ad platforms",
    misconfigured: { state: "Needs attention", reason: "The key needs replacing", fix: "Check the key in Settings, Connections" },
    turnsOff: "Ad platforms are not connected: audiences and conversions are not sent to an ad platform, and spend is not read back",
    fix: "Connect an ad platform on Swift's Ad accounts page",
  },
};

/**
 * The key through which a product hands its people to Admin. Must match the installer's rows (`peopleKeyOf` in
 * `tools/foxden`). A product with no row is never asked: Arctic takes its membership from Admin's directory
 * (`MEMBERSHIP_ADMIN_URL`).
 */
export const PEOPLE_KEYS: Partial<Record<AppId, "PEOPLE_MANAGED_BY" | "STAFF_MANAGED_BY">> = {
  fennec: "PEOPLE_MANAGED_BY",
  corsac: "PEOPLE_MANAGED_BY",
  pampas: "PEOPLE_MANAGED_BY",
  cape: "PEOPLE_MANAGED_BY",
  library: "PEOPLE_MANAGED_BY",
  communications: "STAFF_MANAGED_BY",
  growth: "PEOPLE_MANAGED_BY",
  sechura: "PEOPLE_MANAGED_BY",
};

/**
 * All through Admin's gateway. Arctic's transcription is its own speech-to-text, so only its chat is the
 * gateway's.
 */
const CHAT: AiUse = { service: "chat" };
const AI_SERVICES: Partial<Record<AppId, readonly AiUse[]>> = {
  recall: [CHAT],
  fennec: [CHAT, { service: "transcribe" }],
  communications: [CHAT],
  cape: [CHAT, { service: "transcribe" }, { service: "speak" }],
  library: [CHAT, { service: "embed" }],
  corsac: [CHAT],
  pampas: [CHAT],
  growth: [CHAT, { service: "image" }],
  sechura: [CHAT],
};

/** A product is never told off for a capability it does not have. */
export function capabilitiesFor(app: AppId): CapabilityId[] {
  return [
    ...(AI_SERVICES[app] ? (["ai"] as const) : []),
    // Cape sends no mail: its invitations are shared as links (`EMAIL_BACKEND` is fixed to `none`).
    ...(app === "cape" ? [] : (["email"] as const)),
    ...(app === "communications" ? (["mailbox"] as const) : []),
    ...(app === "cape" ? (["calls"] as const) : []),
    "signin",
    ...(GOOGLE_MICROSOFT_APPS.has(app) ? (["google", "microsoft"] as const) : []),
    "links",
    ...(PEOPLE_KEYS[app] ? (["people"] as const) : []),
    // Posts and ad platforms go through what a person connects on the product's own pages.
    ...(app === "growth" ? (["posting", "ads", ...serviceIds] as const) : []),
  ];
}

/** Products that connect a person's Google or Microsoft calendar or mail. */
const GOOGLE_MICROSOFT_APPS: ReadonlySet<AppId> = new Set<AppId>([
  "recall", "fennec",
  "growth",
]);

type Env = Record<string, string | undefined>;
const set = (env: Env, key: string): boolean => Boolean(env[key]?.trim());

/**
 * "Ready" means wired: a product cannot see Admin's vendor keys. Admin's `modules/setup/service.ts` turns it into
 * `misconfigured` when its gateway would not serve the product.
 */
function aiItem(app: AppId, _env: Env, connected: boolean): ConfigItem | null {
  if (!AI_SERVICES[app]) return null;
  return connected ? { id: "ai", status: "ready", via: "suite" } : { id: "ai", status: "missing" };
}

/** Culpeo reads its own pair and sends only with both. */
const CULPEO_EMAIL_KEYS = ["COMMUNICATIONS_RESEND_API_KEY", "COMMUNICATIONS_EMAIL_FROM"];

function emailItem(app: AppId, env: Env): ConfigItem {
  if (app === "communications") {
    const missing = CULPEO_EMAIL_KEYS.filter((k) => !set(env, k));
    if (missing.length === CULPEO_EMAIL_KEYS.length) return { id: "email", status: "missing" };
    if (missing.length) return { id: "email", status: "misconfigured", detail: missing.join(", ") };
    return { id: "email", status: "ready", via: "suite" };
  }
  // Swift sends through mail services of its own (Amazon SES, Postmark, a mail server), kept in its database: its
  // mirror sets `GROWTH_MAIL_SERVICE=saved` beside its environment when one of them is in use and can carry mail.
  if (app === "growth" && env.GROWTH_MAIL_SERVICE === "saved") return { id: "email", status: "ready", via: "own" };
  if (app === "growth" && env["service:email"] === "missing") return { id: "email", status: "missing" };
  const backend = inferEmailBackend(env);
  if (backend === "none") return { id: "email", status: "missing" };
  const needs = backend === "resend" ? "RESEND_API_KEY" : "SMTP_URL";
  if (!set(env, needs)) return { id: "email", status: "misconfigured", detail: needs };
  return { id: "email", status: "ready", via: set(env, "EMAIL_FROM") || set(env, "RESEND_API_KEY") ? "suite" : "own" };
}

/** Both, or receiving email is off. */
export const MAILBOX_KEYS = ["COMMUNICATIONS_INBOUND_EMAIL_DOMAIN", "COMMUNICATIONS_MAILGUN_SIGNING_KEY"] as const;

function mailboxItem(env: Env): ConfigItem {
  const missing = MAILBOX_KEYS.filter((k) => !set(env, k));
  if (missing.length === MAILBOX_KEYS.length) return { id: "mailbox", status: "missing" };
  if (missing.length) return { id: "mailbox", status: "misconfigured", detail: missing.join(", ") };
  return { id: "mailbox", status: "ready", via: "own" };
}

/**
 * A Telnyx account saved in Cape's settings is known only to its database, so its mirror sets
 * `CAPE_PROVIDER_ACCOUNT=saved`. The CLI reads the `.env` alone, so there it reads as not connected.
 */
function callsItem(env: Env): ConfigItem {
  if (env.CAPE_VOICE_DRIVER?.trim() === "telnyx") {
    if (set(env, "TELNYX_API_KEY") && set(env, "TELNYX_ACCOUNT_SID")) return { id: "calls", status: "ready", via: "own" };
    if (set(env, "TELNYX_API_KEY") || set(env, "TELNYX_ACCOUNT_SID")) {
      return { id: "calls", status: "misconfigured", detail: set(env, "TELNYX_API_KEY") ? "TELNYX_ACCOUNT_SID" : "TELNYX_API_KEY" };
    }
    return env.CAPE_PROVIDER_ACCOUNT === "saved" ? { id: "calls", status: "ready", via: "own" } : { id: "calls", status: "missing" };
  }
  // All six: the two TwiML Apps are what an agent's browser joins a call through and checks its headset with.
  const keys = ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_API_KEY_SID", "TWILIO_API_KEY_SECRET", "TWILIO_TWIML_APP_SID", "TWILIO_PREFLIGHT_APP_SID"];
  const missing = keys.filter((k) => !set(env, k));
  if (missing.length === keys.length) return { id: "calls", status: "missing" };
  if (missing.length) return { id: "calls", status: "misconfigured", detail: missing.join(", ") };
  return { id: "calls", status: "ready", via: "own" };
}

function signinItem(env: Env, sso: boolean): ConfigItem {
  // Under Codefox the direct Google/Microsoft doors go dark and Admin owns who may come in.
  if (sso) return { id: "signin", status: "ready", via: "suite" };
  const google = googleOAuthConfigured({ GOOGLE_CLIENT_ID: env.GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET: env.GOOGLE_CLIENT_SECRET });
  const halfGoogle = set(env, "GOOGLE_CLIENT_ID") !== set(env, "GOOGLE_CLIENT_SECRET");
  if (halfGoogle) return { id: "signin", status: "misconfigured", detail: set(env, "GOOGLE_CLIENT_ID") ? "GOOGLE_CLIENT_SECRET" : "GOOGLE_CLIENT_ID" };
  const halfEntra = set(env, "ENTRA_CLIENT_ID") !== set(env, "ENTRA_CLIENT_SECRET");
  if (halfEntra) return { id: "signin", status: "misconfigured", detail: set(env, "ENTRA_CLIENT_ID") ? "ENTRA_CLIENT_SECRET" : "ENTRA_CLIENT_ID" };
  const domains = allowedEmailDomains(env.ALLOWED_EMAIL_DOMAINS ?? "").length > 0;
  const microsoft = entraConfigured({
    ENTRA_CLIENT_ID: env.ENTRA_CLIENT_ID,
    ENTRA_CLIENT_SECRET: env.ENTRA_CLIENT_SECRET,
  });
  if (domains || google || microsoft) return { id: "signin", status: "ready", via: "own" };
  return { id: "signin", status: "missing" };
}

/**
 * These platforms live in the product's database, so its mirror reports each as a fact beside its environment. The
 * CLI reads the `.env` alone, so there they read as not connected.
 */
function savedItem(id: "posting" | "ads", env: Env): ConfigItem {
  const key = id === "posting" ? "GROWTH_POSTING" : "GROWTH_ADS";
  if (env[`service:${id}`] === "misconfigured") return { id, status: "misconfigured" };
  return env[key] === "saved" ? { id, status: "ready", via: "own" } : { id, status: "missing" };
}

/** Ready when both halves of the connect client are set, misconfigured when one is. */
export function providerItem(id: "google" | "microsoft", env: Env): ConfigItem {
  const status = providerStatus(env)[id];
  const keys = id === "google" ? ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] : ["ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET"];
  if (status.configured) return { id, status: "ready", via: "own" };
  if (status.missing.length < keys.length) return { id, status: "misconfigured", detail: status.missing.join(", ") };
  return { id, status: "missing" };
}

/**
 * Asked only of a product connected to Admin that signs people in through it: one running alone manages its own
 * people, and that is no gap. `detail` names the key, never a value.
 */
function peopleItem(app: AppId, env: Env, connected: boolean, sso: boolean): ConfigItem | null {
  const key = PEOPLE_KEYS[app];
  if (!key || !connected || !sso) return null;
  return env[key]?.trim() === "admin" ? { id: "people", status: "ready", via: "suite" } : { id: "people", status: "missing", detail: key };
}

/**
 * A product never sees the box key or the member list, so its end is judged by what it holds: Admin's origin and
 * its own feed secret.
 */
function linksItem(adminOrigin: boolean, feedSecret: boolean): ConfigItem {
  if (adminOrigin && feedSecret) return { id: "links", status: "ready", via: "suite" };
  if (!adminOrigin && !feedSecret) return { id: "links", status: "missing" };
  return { id: "links", status: "misconfigured", detail: adminOrigin ? "CODEFOX_AUTH_FEED_SECRET" : "CODEFOX_AUTH_ORIGIN" };
}

/**
 * A box-key-file row is ready when its key is set (and, for the sender, where it posts); a codefox-box-key row
 * when `suiteLink` finds a secret, written or derived.
 */
function linkEndReady(link: ProductLink, app: AppId, env: Env): boolean {
  const peer = link.from === app ? link.to : link.from;
  if (link.scheme === "codefox-box-key") {
    try {
      return suiteLink(link.purpose, app, env, peer) !== null;
    } catch {
      return false;
    }
  }
  const key = link.keys[app];
  if (!key || !set(env, key)) return false;
  if (link.url && link.from === app) return set(env, link.url.key) || (link.url.path === "" && originFor(link.to, env) !== null);
  return true;
}

/** Rows to another product where it reads a key. */
export function linkEnds(app: AppId, env: Env): LinkEnd[] {
  return PRODUCT_LINKS.filter(
    (link) => (link.from === app || link.to === app) && link.keys[app] && link.to !== "management" && link.to !== "pulse",
  ).map((link) => ({ id: link.id, ready: linkEndReady(link, app, env) }));
}

/**
 * `connected` is the product's own gate for Admin's gateway; `sso` whether it signs people in through Admin. Every
 * field is a status, a source or a key *name*, never a value.
 */
export function buildConfigState(opts: { app: AppId; env: Env; connected: boolean; sso: boolean; adminOrigin?: boolean; feedSecret?: boolean }): ConfigState {
  const { app, connected, sso } = opts;
  // A product's own spelling of a suite fact (Arctic's AUTH_GOOGLE_ID) counts as the fact.
  const env = canonicalSuiteFacts(app, opts.env);
  const adminOrigin = opts.adminOrigin ?? connected;
  const feedSecret = opts.feedSecret ?? connected;
  const items: ConfigItem[] = [];
  for (const id of capabilitiesFor(app)) {
    if (Object.hasOwn(SERVICE_CAPABILITIES, id)) {
      const status = env[`service:${id}`];
      if (status === "ready") items.push({ id, status, via: "own" });
      else if (status === "missing" || status === "misconfigured") items.push({ id, status });
      continue;
    }
    const item =
      id === "ai" ? aiItem(app, env, connected)
      : id === "email" ? emailItem(app, env)
      : id === "mailbox" ? mailboxItem(env)
      : id === "calls" ? callsItem(env)
      : id === "signin" ? signinItem(env, sso)
      : id === "google" || id === "microsoft" ? providerItem(id, env)
      : id === "people" ? peopleItem(app, env, connected, sso)
      : id === "posting" || id === "ads" ? savedItem(id, env)
      : linksItem(adminOrigin, feedSecret);
    if (item) items.push(item);
  }
  return { items, links: linkEnds(app, env) };
}

/** Admin's side: take whatever a product (maybe an older one) answered and keep only well-formed items. */
export function parseConfigState(value: unknown): ConfigState | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = (value as { items?: unknown }).items;
  if (!Array.isArray(raw)) return null;
  const items: ConfigItem[] = [];
  for (const row of raw) {
    if (typeof row !== "object" || row === null) continue;
    const r = row as Record<string, unknown>;
    if (!(CAPABILITY_IDS as readonly unknown[]).includes(r.id)) continue;
    if (r.status !== "ready" && r.status !== "missing" && r.status !== "misconfigured") continue;
    items.push({
      id: r.id as CapabilityId,
      status: r.status,
      ...(r.via === "suite" || r.via === "own" ? { via: r.via } : {}),
      ...(typeof r.detail === "string" ? { detail: r.detail.slice(0, 200) } : {}),
    });
  }
  const rawLinks = (value as { links?: unknown }).links;
  if (!Array.isArray(rawLinks)) return { items };
  const links: LinkEnd[] = [];
  for (const row of rawLinks.slice(0, 64)) {
    if (typeof row !== "object" || row === null) continue;
    const r = row as Record<string, unknown>;
    if (typeof r.id !== "string" || r.id.length > 80 || typeof r.ready !== "boolean") continue;
    links.push({ id: r.id, ready: r.ready });
  }
  return { items, links };
}

/** One plain sentence for an item, for the Setup page and the Admin MCP tool alike. */
export function describeConfigItem(item: ConfigItem): { label: string; state: string; off: string | null; fix: string | null } {
  const words = CAPABILITIES[item.id];
  if (item.status === "ready") {
    return { label: words.label, state: words.states?.ready ?? (item.via === "suite" ? "Set up through the suite" : "Set up on this product's own keys"), off: null, fix: null };
  }
  if (item.status === "misconfigured") {
    if (words.misconfigured) {
      const which = item.detail ? ` (${item.detail})` : "";
      return { label: words.label, state: words.misconfigured.state, off: words.turnsOff, fix: `${words.misconfigured.reason}${which}. ${words.misconfigured.fix}` };
    }
    const half = item.detail ? ` (${item.detail} is the one to check)` : "";
    return { label: words.label, state: `Half set up${half}`, off: words.turnsOff, fix: words.fix };
  }
  return { label: words.label, state: words.states?.missing ?? "Not set up", off: words.turnsOff, fix: words.fix };
}

/**
 * For a product's mirror: pass `process.env` and the feed secret. "Connected" is Admin's origin resolving and the
 * secret existing, as in the product's own AI gate.
 */
export function configStateFromEnv(app: AppId, env: Env, feedSecret: string | null | undefined): ConfigState {
  const adminOrigin = originFor("management", env) ?? (env.ADMIN_ORIGIN?.trim() || env.CODEFOX_AUTH_ISSUER?.trim() || null);
  return buildConfigState({
    app,
    env,
    connected: Boolean(adminOrigin && feedSecret),
    adminOrigin: Boolean(adminOrigin),
    feedSecret: Boolean(feedSecret),
    sso: Boolean(env.CODEFOX_AUTH_ISSUER?.trim()) || suiteSso(app, env),
  });
}

function suiteSso(app: AppId, env: Env): boolean {
  return (env.CODEFOX_SSO ?? "").split(",").map((s) => s.trim()).includes(app);
}

/** What an optional integration nobody connected says. */
export const OPTIONAL_STATE = "Not connected (optional)";

/** An integration nobody has asked for: shown with what it turns off, but not a thing to finish. */
export function isOptionalItem(item: Pick<ConfigItem, "id" | "status">): boolean {
  if (item.status !== "missing") return false;
  if (item.id === "posting" || item.id === "ads" || Object.hasOwn(SERVICE_CAPABILITIES, item.id)) return true;
  return item.id === "google" || item.id === "microsoft" || item.id === "mailbox";
}

export interface ConfigLine {
  label: string;
  /** ready: nothing to do. attention: something is off or half set. optional: see {@link isOptionalItem}. */
  tone: "ready" | "attention" | "optional";
  state: string;
  turnsOff: string | null;
  fix: string | null;
}

/**
 * The people line with the product's own id and key in place of `<id>`: operators paste these. Culpeo's key is
 * `STAFF_MANAGED_BY` and needs no enforcement.
 */
function peopleHandover(app: AppId, name: string): { turnsOff: string; fix: string } {
  const key = PEOPLE_KEYS[app] ?? "PEOPLE_MANAGED_BY";
  const enforce = key === "PEOPLE_MANAGED_BY" ? ` and \`foxden config set ACCESS_ENFORCEMENT enforce --product ${app}\`` : "";
  return {
    turnsOff: `People are managed in two places: ${name}'s own People page still invites, sets roles and removes people, and a role set here does not reach it`,
    fix: `First check each person's ${name} role on the People page here: it replaces the one in ${name} at their next sign-in, and a person with no access here is turned away. Then run \`foxden config set ${key} admin --product ${app}\`${enforce}, then \`foxden restart --product ${app}\``,
  };
}

/**
 * Build every line here, so a people line carries the product's own id and key. `override` is for lines only one
 * surface draws.
 */
export function configLine(item: ConfigItem, product: { app: AppId; name: string }, override?: { fix?: string; turnsOff?: string }): ConfigLine {
  const d = describeConfigItem(item);
  const ready = item.status === "ready";
  const optional = isOptionalItem(item);
  const own = !override && item.id === "people" && !ready ? peopleHandover(product.app, product.name) : override;
  return {
    label: d.label,
    tone: ready ? "ready" : optional ? "optional" : "attention",
    state: optional ? OPTIONAL_STATE : d.state,
    turnsOff: ready ? null : (own?.turnsOff ?? d.off),
    fix: ready ? null : (own?.fix ?? d.fix),
  };
}

/** The same missing key in four products is one task naming the four. */
export interface ConfigTask<P extends string = string> {
  key: string;
  label: string;
  state: string;
  turnsOff: string | null;
  fix: string | null;
  /** The products it holds back, in the order they are installed. */
  products: string[];
  /** The same products by id, for a button that acts on one of them. */
  apps: P[];
}

export interface ConfigGroups<P extends string = string> {
  /** Missing or half set, and products whose setup cannot be read. */
  todo: ConfigTask<P>[];
  /** Integrations nobody has asked for. */
  optional: ConfigTask<P>[];
  /** Per product, what is already set up. A product with nothing ready is left out. */
  working: { app: P; name: string; lines: { label: string; state: string }[] }[];
}

/**
 * Two lines are one task when they say the same thing and ask for the same fix; a fix that names its product stays
 * one task a product.
 */
export function groupConfigState<P extends string>(
  products: readonly { app: P; name: string; unavailable?: string | null; lines: readonly ConfigLine[] }[],
): ConfigGroups<P> {
  const todo = new Map<string, ConfigTask<P>>();
  const optional = new Map<string, ConfigTask<P>>();
  const working: ConfigGroups<P>["working"] = [];
  const add = (into: Map<string, ConfigTask<P>>, task: Omit<ConfigTask<P>, "key" | "products" | "apps">, product: { app: P; name: string }) => {
    const key = [task.label, task.state, task.turnsOff, task.fix].join("\u0000");
    const seen = into.get(key);
    if (seen) {
      seen.products.push(product.name);
      seen.apps.push(product.app);
    } else into.set(key, { ...task, key, products: [product.name], apps: [product.app] });
  };
  for (const product of products) {
    if (product.unavailable) {
      add(todo, { label: product.name, state: "Cannot read its setup", turnsOff: product.unavailable.replace(/\.$/, ""), fix: null }, product);
      continue;
    }
    const ready: { label: string; state: string }[] = [];
    for (const line of product.lines) {
      if (line.tone === "ready") ready.push({ label: line.label, state: line.state });
      else add(line.tone === "optional" ? optional : todo, { label: line.label, state: line.state, turnsOff: line.turnsOff, fix: line.fix }, product);
    }
    if (ready.length > 0) working.push({ app: product.app, name: product.name, lines: ready });
  }
  return { todo: [...todo.values()], optional: [...optional.values()], working };
}
