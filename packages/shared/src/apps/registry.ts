/**
 * The suite's app list, shared by every product's app switcher (`packages/brand/react/AppSwitcher.tsx`).
 * Dependency-free (no zod, next-auth, `node:*`, JSX): imported under three bundlers.
 */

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
   * `false` for a product with no deployment yet: an apex names no host for it, so its origin is its
   * own `originEnvVar` or nothing, and no product links to, signs in at or posts to `<subdomain>.<apex>`
   * before anything answers there. Lifting it is deleting the line.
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
    // Id stays `management` (grant vocabulary, feed cursors); only the display face is Admin.
    // Machine-family: maintained by hand, `npm run sync-registry` skips it.
    id: "management",
    name: "Admin",
    tagline: "People and access",
    originEnvVar: "CODEFOX_AUTH_ORIGIN",
    subdomain: "admin",
    mark: "Ad",
    color: "#E9843A",
  },
  {
    // Den-family (packages/brand/tokens/products.json), but that entry is
    // `"dormant": true` (no public origin at the time it was ruled), so
    // `npm run sync-registry` skips it — this color is hand-set to match
    // `accent.light` there and won't move until dormant flips. `agent` is
    // the default host a self-hosted install gets under CODEFOX_APEX
    // (Codefox's own is agent.codefox.ai). A deployment on any other host
    // (the Acme University demo at acme-agent.codefox.ai, for one) names it with
    // COMMUNICATIONS_ORIGIN, which wins over the apex.
    id: "communications",
    name: "Culpeo",
    tagline: "Support and knowledge",
    originEnvVar: "COMMUNICATIONS_ORIGIN",
    subdomain: "agent",
    mark: "Cu",
    color: "#8F6295",
  },
  {
    // Den-family, `"dormant": true` in packages/brand/tokens/products.json (no
    // public origin yet), so `npm run sync-registry` skips it and this color is
    // hand-set to `accent.light` there — the Culpeo arrangement. It joins the
    // suite now (D27) because Fennec finds Cape's address through
    // this row (click-to-call, the recording fetch); a tile is navigation, not
    // access. When the brand flips dormant, the sync takes the color over.
    // Until then it is Sage's `fill` (#647D43), not its `light` (#748D53): the
    // switcher's letter mark must hold den ink or white at 4.5:1
    // (packages/brand/tests/suite-marks.test.mjs), and the light cut holds
    // neither (4.44 / 3.70). Leaving dormancy needs a brand answer to that.
    id: "cape",
    name: "Cape",
    tagline: "Calls and contact centre",
    originEnvVar: "CAPE_ORIGIN",
    subdomain: "calls",
    mark: "Ca",
    color: "#647D43",
  },
  {
    // Vulpes, the fox genus, with Library as its descriptor (founder).
    // The id stays `library`, as `communications` and
    // `management` did. `foxden init` installs it at `library.<domain>` (tools/foxden/manifests/library.yaml),
    // so an apex places it like every other product: every link, pairing and file store a box's CODEFOX_SUITE
    // and CODEFOX_BOX_KEY open reach it at library.<apex> without LIBRARY_ORIGIN (product owner
    // "Library should connect all"). Its accent is provisional.
    id: "library",
    name: "Vulpes",
    tagline: "Docs and rooms",
    originEnvVar: "LIBRARY_ORIGIN",
    subdomain: "library",
    mark: "Vu",
    color: "#2F7A6C",
  },
];

/**
 * A product's origin: its own `originEnvVar` first, then `CODEFOX_APEX` + `subdomain` (never for a row
 * with `fromApex: false`). Null rather than a guess, and never non-http(s): the result reaches an `href`
 * on every page.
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

export interface SuiteLink extends SuiteApp {
  href: string;
  /** True for the app doing the rendering — shown, but not a link. */
  current: boolean;
}

/**
 * Switcher entries. An app with no origin is omitted (a dead tile reads as broken); the current app always shows.
 *
 * Pass the raw environment, not one `withSuiteOrigins` has filled: an apex names a host for every product,
 * installed or not, so an apex-derived tile appears only for an app `CODEFOX_SUITE` lists. An app's own
 * `originEnvVar` is always enough.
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
 * Keep the rows a person can open: the current app, and each app in `apps` (what Admin's people feed says they hold
 * a grant to). Fails open: with no `apps` (unknown person, cold or older Admin, a product running alone) every row
 * stays, as before. For showing only; it decides nothing about access.
 */
export function grantedLinks<L extends { id: string; current: boolean }>(links: readonly L[], apps: readonly string[] | null | undefined): L[] {
  if (!apps) return [...links];
  return links.filter((link) => link.current || apps.includes(link.id));
}

/**
 * Where Codefox Cloud's playground issuer answers, under Cloud's origin (`products/cloud/lib/playground.ts`,
 * `playgroundIssuer`). A product whose `CODEFOX_AUTH_ISSUER` is `<origin>/sso/playground` is a playground app:
 * Cloud signs into it only the visitors of its free playground.
 */
export const PLAYGROUND_ISSUER_PATH = "/sso/playground";

/** The switcher's way back to where a visitor chose the apps: a link, not an app (no `AppId`, no grant). */
export interface SuiteHome {
  href: string;
  name: string;
  tagline: string;
}

/**
 * The switcher's row back to the playground's landing page, or null everywhere else.
 *
 * Two sources, the first that answers wins. `CODEFOX_SUITE_HOME` names the landing page outright: the connected
 * playground signs every app in at Admin, whose issuer says nothing about where the visitor chose the apps, so its
 * deploy sets this key on every suite service. Failing that, an app that signs in at Cloud's playground issuer
 * finds the landing page at the root of that same origin. Any other issuer (Admin's, a Cloud instance's
 * `/sso/<id>`), or none, with no `CODEFOX_SUITE_HOME`, is null: outside the playground nothing changes. Like
 * `originFor`, never anything but an https URL without credentials, because the result reaches an `href`.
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
 * Every environment key the switcher can read: each app's `originEnvVar`, plus `CODEFOX_APEX` and
 * `CODEFOX_SUITE` (`suiteLinks`), and `CODEFOX_SUITE_HOME` (`suiteHome`). This is the whole list, so a
 * product's deploy compose (or any forwarder of the switcher's inputs, like Pulse's `suiteSwitcherEnv`)
 * passes exactly these and never a hand-picked
 * subset: a missing key is a missing tile. Derived, not declared: a new app row needs no edit
 * here.
 */
export const SUITE_ENV_KEYS: readonly string[] = [
  ...SUITE_APPS.map((app) => app.originEnvVar),
  "CODEFOX_APEX",
  "CODEFOX_SUITE",
  "CODEFOX_SUITE_HOME",
];
