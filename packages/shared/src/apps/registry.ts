/** Dependency-free (no zod, next-auth, `node:*`, JSX): three bundlers import it. */

import type { AppId } from "../contracts/events.ts";

export interface SuiteApp {
  id: AppId;
  name: string;
  tagline: string;
  /** Env var naming this product's origin; wins over `CODEFOX_APEX` + `subdomain`. */
  originEnvVar: string;
  /** Host label under `CODEFOX_APEX` (`crm` in `crm.codefox.ai`). */
  subdomain: string;
  /**
   * `false` for a product that joined the suite after `CODEFOX_APEX`: an upgrade must not make a box without it link
   * to, sign in at or post to `<subdomain>.<apex>`. Its origin is `originEnvVar` (which `foxden init` writes where it
   * installs it) or nothing.
   */
  fromApex?: false;
  mark: string;
  color: string;
}

/** Ordered as the products are used. A tile is navigation, not a grant (see `APP_ROLE_VOCABULARY`). */
/* hues @generated-from @codefox/brand -- do not edit hues by hand: edit tokens/products.json, then `npm run sync-registry` in packages/brand */
export const SUITE_APPS: readonly SuiteApp[] = [
  {
    id: "recall",
    name: "Arctic",
    tagline: "Meetings and notes",
    originEnvVar: "RECALL_ORIGIN",
    subdomain: "meet",
    mark: "Ar",
    color: "#3E7A99",
  },
  {
    id: "fennec",
    name: "Fennec",
    tagline: "CRM and deals",
    originEnvVar: "FENNEC_ORIGIN",
    subdomain: "crm",
    mark: "Fe",
    color: "#524CE3",
  },
  {
    id: "corsac",
    name: "Corsac",
    tagline: "Sign documents",
    originEnvVar: "CORSAC_ORIGIN",
    subdomain: "sign",
    mark: "Co",
    color: "#948C82",
  },
  {
    id: "pampas",
    name: "Pampas",
    tagline: "Forms and responses",
    originEnvVar: "PAMPAS_ORIGIN",
    subdomain: "forms",
    mark: "Pa",
    color: "#A4604E",
  },
  {
    // Machine-family: no species accent, so `npm run sync-registry` skips this entry.
    id: "pulse",
    name: "Pulse",
    tagline: "Delivery and clients",
    originEnvVar: "PULSE_ORIGIN",
    subdomain: "pulse",
    mark: "Pu",
    color: "#E9843A",
  },
  {
    // Id stays `management` (grant vocabulary, feed cursors). Maintained by hand: `npm run sync-registry` skips it.
    id: "management",
    name: "Admin",
    tagline: "People and access",
    originEnvVar: "CODEFOX_AUTH_ORIGIN",
    subdomain: "admin",
    mark: "Ad",
    color: "#E9843A",
  },
  {
    // Dormant in packages/brand/tokens/products.json, so `npm run sync-registry` skips it: this color must match
    // `accent.light` there by hand. `agent` is the default host under CODEFOX_APEX; COMMUNICATIONS_ORIGIN names
    // another and wins.
    id: "communications",
    name: "Culpeo",
    tagline: "Support and knowledge",
    originEnvVar: "COMMUNICATIONS_ORIGIN",
    subdomain: "agent",
    mark: "Cu",
    color: "#8F6295",
  },
  {
    // Dormant in packages/brand/tokens/products.json, so this color is set by hand. It is Sage's `fill`, not its
    // `light`: the switcher's letter mark must hold den ink or white at 4.5:1, and the light cut holds neither.
    id: "cape",
    name: "Cape",
    tagline: "Calls and contact centre",
    originEnvVar: "CAPE_ORIGIN",
    subdomain: "calls",
    mark: "Ca",
    color: "#647D43",
  },
  {
    // The id stays `library`. An apex places it like every other product, without LIBRARY_ORIGIN.
    id: "library",
    name: "Vulpes",
    tagline: "Docs and rooms",
    originEnvVar: "LIBRARY_ORIGIN",
    subdomain: "library",
    mark: "Vu",
    color: "#2F7A6C",
  },
  {
    // `fromApex: false` (Swift and Sechura joined after the apex): an apex names no growth.<apex>, so no sign-in
    // client, grant, MCP connection or request exists for it without GROWTH_ORIGIN.
    id: "growth",
    name: "Swift",
    tagline: "Campaigns and audiences",
    originEnvVar: "GROWTH_ORIGIN",
    subdomain: "growth",
    fromApex: false,
    mark: "Sw",
    color: "#067555",
  },
  {
    id: "sechura",
    name: "Sechura",
    tagline: "Boards and automations",
    originEnvVar: "SECHURA_ORIGIN",
    subdomain: "work",
    fromApex: false,
    mark: "Se",
    color: "#7839A5",
  },
];

/**
 * `originEnvVar` first, then `CODEFOX_APEX` + `subdomain` (never with `fromApex: false`). Null rather than a
 * guess, and never non-http(s): the result reaches an `href` on every page.
 */
export function originFor(
  app: AppId,
  env: Record<string, string | undefined>,
): string | null {
  const entry = SUITE_APPS.find((a) => a.id === app);
  if (!entry) return null;

  const explicit = (env[entry.originEnvVar] ?? "").trim().replace(/\/+$/, "");
  if (explicit) return /^https?:\/\//i.test(explicit) ? explicit : null;
  if (entry.fromApex === false) return null;

  // An apex is a bare host, never a URL: it is interpolated into every origin.
  const apex = (env.CODEFOX_APEX ?? "").trim().toLowerCase();
  if (!apex || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(apex)) return null;

  return `https://${entry.subdomain}.${apex}`;
}

/**
 * A saved list of origins, plus each app's own origin where the list names its apex one and its variable now names
 * another, so a moved install keeps admitting what it did. Nothing stored is rewritten. Pass the raw environment:
 * a product's schema may drop `CODEFOX_APEX`.
 */
export function withMovedSuiteOrigins(origins: readonly string[], env: Record<string, string | undefined>): string[] {
  const out = new Set(origins);
  for (const app of SUITE_APPS) {
    const shared = originFor(app.id, { CODEFOX_APEX: env.CODEFOX_APEX });
    const own = originFor(app.id, { [app.originEnvVar]: env[app.originEnvVar] });
    if (shared && own && own !== shared && origins.some((o) => o.replace(/\/+$/, "") === shared)) out.add(own);
  }
  return [...out];
}

export interface SuiteLink extends SuiteApp {
  href: string;
  /** True for the app doing the rendering — shown, but not a link. */
  current: boolean;
}

/**
 * An app with no origin is omitted; the current app always shows. Pass the raw environment, not one
 * `withSuiteOrigins` has filled: an apex-derived tile appears only for an app `CODEFOX_SUITE` lists.
 */
export function suiteLinks(
  currentApp: AppId,
  env: Record<string, string | undefined>,
): SuiteLink[] {
  const links: SuiteLink[] = [];
  const members = (env.CODEFOX_SUITE ?? "").split(",").map((s) => s.trim());

  for (const app of SUITE_APPS) {
    const current = app.id === currentApp;
    const named = Boolean((env[app.originEnvVar] ?? "").trim());
    const href = named || members.includes(app.id) ? originFor(app.id, env) : null;

    if (!href && !current) continue;
    links.push({ ...app, href: href ?? "", current });
  }

  return links;
}

/**
 * For showing only; it decides nothing about access. Fails open: with no `apps` every row stays. A person without
 * Admin keeps a link to its Today page alone (`TODAY_PLACE`).
 */
export function grantedLinks<L extends { id: string; name: string; tagline: string; href: string; current: boolean }>(links: readonly L[], apps: readonly string[] | null | undefined): L[] {
  if (!apps) return [...links];
  return links.flatMap((link) => {
    if (link.current || apps.includes(link.id)) return [link];
    if (link.id !== "management" || !link.href) return [];
    return [{ ...(link as L), id: "today", name: "Today", tagline: "Your meetings and what is due", href: `${link.href.replace(/\/+$/, "")}/today` }];
  });
}

/** A product whose `CODEFOX_AUTH_ISSUER` is `<origin>/sso/playground` is a playground app. */
export const PLAYGROUND_ISSUER_PATH = "/sso/playground";

/** A link, not an app: no `AppId`, no grant. */
export interface SuiteHome {
  href: string;
  name: string;
  tagline: string;
}

/**
 * `CODEFOX_SUITE_HOME` first, else the root of the playground issuer's own origin; null everywhere else. Only an
 * https URL without credentials: the result reaches an `href`.
 */
export function suiteHome(env: Record<string, string | undefined>): SuiteHome | null {
  const home = httpsUrl(env.CODEFOX_SUITE_HOME);
  if (home) return { href: home.href, name: "Foxden playground", tagline: "Back to all the apps" };

  const url = httpsUrl((env.CODEFOX_AUTH_ISSUER ?? "").trim().replace(/\/+$/, ""));
  if (!url || url.search || url.hash) return null;
  if (url.pathname !== PLAYGROUND_ISSUER_PATH) return null;
  return { href: `${url.origin}/`, name: "Foxden playground", tagline: "Back to all the apps" };
}

/** A value as an https URL carrying no credentials, or null. */
function httpsUrl(value: string | undefined): URL | null {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  return url;
}

/**
 * Every environment key the switcher reads. A product's deploy compose passes exactly these: a missing key is a
 * missing tile.
 */
export const SUITE_ENV_KEYS: readonly string[] = [
  ...SUITE_APPS.map((app) => app.originEnvVar),
  "CODEFOX_APEX",
  "CODEFOX_SUITE",
  "CODEFOX_SUITE_HOME",
];
