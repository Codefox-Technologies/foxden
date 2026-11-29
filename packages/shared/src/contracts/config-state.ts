/**
 * What a product has configured, as the secret-free block its mirror answers beside its user count
 * (`contracts/mirror.ts`), and the plain words Admin's Setup page draws from it.
 *
 * A product reports *facts* (a capability is ready, missing or misconfigured, and whether the suite or the product's
 * own keys supplied it); it never reports words and never a value. Every sentence an operator reads, what a missing
 * capability turns off and the exact fix, lives once in {@link CAPABILITIES}, so six products cannot say it six ways.
 *
 * Web-standard only (no `node:*`, no zod, and nothing that imports zod: `env/predicates.ts`, not `env/index.ts`): it runs
 * under Next, Bun and Vite, and in the CLI, which compiles it with no `packages/shared/node_modules`.
 */

import { SUITE_APPS, originFor } from "../apps/registry.ts";
import type { AiUse } from "../ai/mode.ts";
import { allowedEmailDomains, entraConfigured, googleOAuthConfigured, inferEmailBackend } from "../env/predicates.ts";
import { canonicalSuiteFacts, suiteLink } from "../env/suite.ts";
import { PRODUCT_LINKS, type ProductLink } from "../env/links.ts";
import { providerStatus } from "../integrations/config.ts";
import type { AppId } from "./events.ts";

export const CAPABILITY_IDS = ["ai", "email", "calls", "signin", "links", "google", "microsoft", "people"] as const;
export type CapabilityId = (typeof CAPABILITY_IDS)[number];

export type ConfigStatus = "ready" | "missing" | "misconfigured";

/** Who supplied a ready capability: the suite (Admin's gateway, `suite.env`, the box key) or this product's own keys. */
export type ConfigSource = "suite" | "own";

export interface ConfigItem {
  id: CapabilityId;
  status: ConfigStatus;
  /** Present when ready. */
  via?: ConfigSource;
  /**
   * Secret-free specifics the page may show (names, never values): the links that are off, the provider the key
   * belongs to, the variable that is half set. Short; the page, not the product, decides the sentence around it.
   */
  detail?: string;
}

export interface ConfigState {
  items: ConfigItem[];
  /**
   * This product's end of each product-to-product link it takes part in (`PRODUCT_LINKS`, the rows to another product,
   * not to Admin or Pulse): only whether the end is there, never a value. Admin puts both ends together to say which
   * integrations between installed products work. Absent from a product built earlier.
   */
  links?: LinkEnd[];
}

/** One end of one link: the row's `id`, and whether this product holds what that end needs. */
/**
 * A step an integration needs that no key shows, reported as a link end by the one product that can see it (from its
 * own settings, not its env): Admin's Products page counts the step done when the end is ready. Each is a fixed id.
 */
export const STEP_FACTS = {
  /** Fennec has Corsac templates chosen for its deal agreements (`paper_templates`). */
  fennecPaperTemplates: "fennec:paper-templates",
} as const;

export interface LinkEnd {
  id: string;
  ready: boolean;
}

/** The words for one capability. `fix` is what the operator does; it names the console page and button that do it. */
export interface CapabilityWords {
  label: string;
  /** What is switched off while it is not ready, in the operator's terms. */
  turnsOff: string;
  /** The exact fix when it is missing. */
  fix: string;
  /** This capability's own words for ready and for missing, where "Set up" would not say it. */
  states?: { ready: string; missing: string };
  /**
   * The state and fix when it is misconfigured, where "Half set up" and the missing fix would not say it: AI is wired
   * to Admin but Admin's gateway serves none of the product's tiers. The state is a chip's few words; the reason, with `detail` in brackets, leads the fix.
   */
  misconfigured?: { state: string; reason: string; fix: string };
}

/**
 * Defined once. A fix names the place in Codefox Admin's console that does it (product owner: actions,
 * not commands to copy), by the words the console draws: Server › Connections (`server/connections/page.tsx`),
 * Server › Products and a product's page under it (`products/page.tsx`, `products/[app]/page.tsx`). A command is
 * named only for what the console cannot set.
 */
export const CAPABILITIES: Record<CapabilityId, CapabilityWords> = {
  ai: {
    label: "AI",
    turnsOff: "AI is off: summaries, drafts, suggestions and transcription do not run",
    fix: "Connect this product to Foxden Admin with Connect the products on Admin's Server › Products: AI runs only through Admin's gateway, whose vendor key is added once under AI providers on Admin's AI page",
    misconfigured: {
      state: "Not served",
      reason: "Connected, but Admin has no vendor key or model for this product's AI",
      fix: "Add a vendor key under AI providers on Admin's AI page, or route the tier named here to a model whose vendor has a key (AI, Limits and models). The product's AI controls come back by themselves once the gateway serves them",
    },
  },
  email: {
    label: "Email",
    turnsOff: "Email is off: invitations, signing requests, password resets, notifications and shared links are not emailed, so each link has to be passed on by hand",
    fix: "Set up Email on Foxden Admin's Server › Connections: one sender address and one Resend key for every product on the server, and the products that send mail restart when it is saved",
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
};

/**
 * The key through which each product hands its people to Admin, the
 * same rows the installer writes (`peopleKeyOf` in `tools/foxden`). A product with no row is never asked: Pulse and
 * Admin have no such mode, and Arctic paired with Admin already takes its membership from Admin's directory
 * (`MEMBERSHIP_ADMIN_URL`), refuses the key under Foxden Cloud, and has no row in its manifest to set.
 */
export const PEOPLE_KEYS: Partial<Record<AppId, "PEOPLE_MANAGED_BY" | "STAFF_MANAGED_BY">> = {
  fennec: "PEOPLE_MANAGED_BY",
  corsac: "PEOPLE_MANAGED_BY",
  pampas: "PEOPLE_MANAGED_BY",
  cape: "PEOPLE_MANAGED_BY",
  library: "PEOPLE_MANAGED_BY",
  communications: "STAFF_MANAGED_BY",
};

/**
 * The AI services each product uses, all through Admin's gateway (Admin's `APP_AI_TIERS` lists the tiers). Arctic's
 * transcription is its own speech-to-text, so only its chat is the gateway's.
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
};

/** Capabilities a product uses at all; a product is never told off for one it does not have. */
export function capabilitiesFor(app: AppId): CapabilityId[] {
  return [
    ...(AI_SERVICES[app] ? (["ai"] as const) : []),
    // Cape sends no mail: its invitations are shared as links (`EMAIL_BACKEND` is fixed to `none`).
    ...(app === "cape" ? [] : (["email"] as const)),
    ...(app === "cape" ? (["calls"] as const) : []),
    "signin",
    ...(GOOGLE_MICROSOFT_APPS.has(app) ? (["google", "microsoft"] as const) : []),
    "links",
    ...(PEOPLE_KEYS[app] ? (["people"] as const) : []),
  ];
}

/** Products that connect a person's Google or Microsoft calendar or mail (Admin's own rows are its directory). */
const GOOGLE_MICROSOFT_APPS: ReadonlySet<AppId> = new Set<AppId>(["recall", "fennec"]);

type Env = Record<string, string | undefined>;
const set = (env: Env, key: string): boolean => Boolean(env[key]?.trim());

/**
 * AI is Admin's gateway or nothing: ready through the suite when Admin is connected, missing otherwise. A product
 * cannot see Admin's vendor keys or routing, so "ready" here means wired; Admin's Setup page turns it into
 * `misconfigured` when its own gateway would not serve the product (`modules/setup/service.ts` in Admin).
 */
function aiItem(app: AppId, _env: Env, connected: boolean): ConfigItem | null {
  if (!AI_SERVICES[app]) return null;
  return connected ? { id: "ai", status: "ready", via: "suite" } : { id: "ai", status: "missing" };
}

/**
 * Culpeo reads its own pair (`COMMUNICATIONS_RESEND_API_KEY`, `COMMUNICATIONS_EMAIL_FROM`, the keys `foxden email set`
 * writes from its manifest) and sends only with both (`lib/email/transport.ts`).
 */
const CULPEO_EMAIL_KEYS = ["COMMUNICATIONS_RESEND_API_KEY", "COMMUNICATIONS_EMAIL_FROM"];

function emailItem(app: AppId, env: Env): ConfigItem {
  if (app === "communications") {
    const missing = CULPEO_EMAIL_KEYS.filter((k) => !set(env, k));
    if (missing.length === CULPEO_EMAIL_KEYS.length) return { id: "email", status: "missing" };
    if (missing.length) return { id: "email", status: "misconfigured", detail: missing.join(", ") };
    return { id: "email", status: "ready", via: "suite" };
  }
  const backend = inferEmailBackend(env);
  if (backend === "none") return { id: "email", status: "missing" };
  const needs = backend === "resend" ? "RESEND_API_KEY" : "SMTP_URL";
  if (!set(env, needs)) return { id: "email", status: "misconfigured", detail: needs };
  return { id: "email", status: "ready", via: set(env, "EMAIL_FROM") || set(env, "RESEND_API_KEY") ? "suite" : "own" };
}

/**
 * A Telnyx account is either the environment's or the one an admin saved in Cape's Settings › Provider, which only
 * Cape's database knows: Cape's mirror sets `CAPE_PROVIDER_ACCOUNT=saved` beside its environment for that one. The
 * CLI reads the `.env` alone, so for it an account saved on the page reads as not connected yet.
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

/** Google or Microsoft: the connect client, ready when both halves are set, misconfigured when one is. */
export function providerItem(id: "google" | "microsoft", env: Env): ConfigItem {
  const status = providerStatus(env)[id];
  const keys = id === "google" ? ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] : ["ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET"];
  if (status.configured) return { id, status: "ready", via: "own" };
  if (status.missing.length < keys.length) return { id, status: "misconfigured", detail: status.missing.join(", ") };
  return { id, status: "missing" };
}

/**
 * Who manages this product's people (product owner: Admin is the gate). Asked only of a product that is
 * connected to Admin and signs people in through it: one running alone manages its own people, and that is not a
 * gap. `detail` names the key, never a value.
 */
function peopleItem(app: AppId, env: Env, connected: boolean, sso: boolean): ConfigItem | null {
  const key = PEOPLE_KEYS[app];
  if (!key || !connected || !sso) return null;
  return env[key]?.trim() === "admin" ? { id: "people", status: "ready", via: "suite" } : { id: "people", status: "missing", detail: key };
}

/**
 * A product never sees the box key or the member list (they stay in the box file), so its end of the links is judged by
 * what it does hold: Admin's origin and its own feed secret, the pair every link to Admin runs on.
 */
function linksItem(adminOrigin: boolean, feedSecret: boolean): ConfigItem {
  if (adminOrigin && feedSecret) return { id: "links", status: "ready", via: "suite" };
  if (!adminOrigin && !feedSecret) return { id: "links", status: "missing" };
  return { id: "links", status: "misconfigured", detail: adminOrigin ? "CODEFOX_AUTH_FEED_SECRET" : "CODEFOX_AUTH_ORIGIN" };
}

/**
 * Whether this product holds its end of a link. A box-key-file row is ready when its key is set (and, for the sender,
 * where it posts: the URL key, or for a bare origin the peer's resolved origin); a codefox-box-key row when the
 * product's own resolution (`suiteLink`) finds a secret, written or derived from `CODEFOX_BOX_KEY`.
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

/** The ends this product reports: rows to another product where it reads a key. */
export function linkEnds(app: AppId, env: Env): LinkEnd[] {
  return PRODUCT_LINKS.filter(
    (link) => (link.from === app || link.to === app) && link.keys[app] && link.to !== "management" && link.to !== "pulse",
  ).map((link) => ({ id: link.id, ready: linkEndReady(link, app, env) }));
}

/**
 * The block a product's mirror route answers with. `connected` is the product's own gate for "Admin's gateway is
 * wired" (its Admin origin and feed secret); `sso` whether it signs people in through Admin. Nothing here reads a
 * value out: every field is a status, a source or a key *name*.
 */
export function buildConfigState(opts: { app: AppId; env: Env; connected: boolean; sso: boolean; adminOrigin?: boolean; feedSecret?: boolean }): ConfigState {
  const { app, connected, sso } = opts;
  // A product's own spelling of a suite fact (Arctic's AUTH_GOOGLE_ID) counts as the fact.
  const env = canonicalSuiteFacts(app, opts.env);
  const adminOrigin = opts.adminOrigin ?? connected;
  const feedSecret = opts.feedSecret ?? connected;
  const items: ConfigItem[] = [];
  for (const id of capabilitiesFor(app)) {
    const item =
      id === "ai" ? aiItem(app, env, connected)
      : id === "email" ? emailItem(app, env)
      : id === "calls" ? callsItem(env)
      : id === "signin" ? signinItem(env, sso)
      : id === "google" || id === "microsoft" ? providerItem(id, env)
      : id === "people" ? peopleItem(app, env, connected, sso)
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

/** Whether Admin can reach an installed product's origin at all, for a row with no mirror to read. */
export function installedOrigin(app: AppId, env: Env): string | null {
  return SUITE_APPS.some((a) => a.id === app) ? originFor(app, env) : null;
}

/**
 * The route-side call: a product's mirror passes `process.env` and the feed secret it already verifies with. Admin is
 * "connected" when its origin resolves (`CODEFOX_AUTH_ORIGIN`, the issuer, or the apex) and the feed secret exists,
 * the same two facts the product's own AI gate reads.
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

/** The state an optional integration that nobody connected says, in Admin's Setup page and the CLI alike. */
export const OPTIONAL_STATE = "Not connected (optional)";

/**
 * Whether a missing item is an integration nobody has asked for (Google, Microsoft not connected). It is shown with
 * what it turns off, but it is not a thing to finish. Said once, so the console's Optional list and the CLI's cannot
 * be two different sets.
 */
export function isOptionalItem(item: Pick<ConfigItem, "id" | "status">): boolean {
  return item.status === "missing" && (item.id === "google" || item.id === "microsoft");
}

/** One capability of one product, as a person reads it. */
export interface ConfigLine {
  label: string;
  /** ready: nothing to do. attention: something is off or half set. optional: see {@link isOptionalItem}. */
  tone: "ready" | "attention" | "optional";
  state: string;
  turnsOff: string | null;
  fix: string | null;
}

/**
 * The people line for one product, with its own name, id and key in place of the catalogue's `<id>`: the operator
 * pastes these. Culpeo's key is `STAFF_MANAGED_BY` and carries the role alone, so it needs no enforcement.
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
 * One item of one product as the grouping reads it. Admin's Setup page and `foxden services` both build their lines
 * here, so a product's people line carries its own id and key (never the catalogue's `<id>`) on either surface.
 * `override` is for lines only one surface draws (Admin's own rows).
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

/** One thing to do, said once: the same missing key in four products is one task naming the four. */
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
 * Turn the per-product report into the order a person acts in. Two lines are the same task when they say the same
 * thing and ask for the same fix; a fix that names its product stays one task a product. Admin's Setup page and
 * `foxden services` both group through this, lines built by `configLine`. Admin's own rows and its AI honesty check
 * are console-only, so the CLI's count covers the products.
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
