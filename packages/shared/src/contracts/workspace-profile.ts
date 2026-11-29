/**
 * The workspace profile: what the company is called, as Codefox Admin holds it, for every product to show.
 *
 * A company running the suite used to type its name into Admin and again into each product, and the copies
 * drifted. With Admin connected (the same origin and feed secret the access feed uses), a product reads the
 * company's name from Admin and shows it without an edit button, as "Set in Admin". A product running alone
 * keeps its own field.
 *
 * Four rules:
 *
 * - **Admin is never asked during a request that could not do without it** (Admin invariant 1). `current()`
 *   answers from memory. Only a cold cache waits, once, for `WORKSPACE_PROFILE_TIMEOUT_MS`; a stale one is
 *   answered at once and refreshed behind the caller. Admin being down costs a page nothing but freshness.
 * - **The last good answer is kept.** A failed read never clears what a product already knows, and a failure
 *   is not retried until the next interval, so an outage is one short wait per minute per process, not one a
 *   request.
 * - **It is for showing, never for deciding.** `domain` is what Admin calls the company's email domain. Who may
 *   sign in stays each product's `ALLOWED_EMAIL_DOMAINS` and Admin's own sign-in rules; nothing here admits or
 *   refuses anybody.
 * - **The product's own value stays underneath.** A product falls back to the name it stored whenever this is
 *   null (unwired, never reached, refused), and nothing here writes to a product's tables.
 *
 * The profile also carries the company's brand (logo, accent, paper size, support address) when one is set.
 * `overCompanyBrand` is the layering every product uses: its own value where set, else the company's.
 *
 * The request is the access feed's: a GET signed over timestamp and path with the app's own feed secret, so one
 * product's credentials cannot ask as another. Admin's route is `/api/feed/workspace`.
 */

import { signBody, SIGNATURE_HEADER } from "./hmac.ts";
import { feedSigningPayload, TIMESTAMP_HEADER } from "./feed-client.ts";
import type { AppId } from "./events.ts";

export const WORKSPACE_PROFILE_VERSION = 1;
export const WORKSPACE_PROFILE_PATH = "/api/feed/workspace";
/** Where Admin edits what this file carries: the page "Set in Admin" links to. */
export const WORKSPACE_ADMIN_PATH = "/settings/company";
/** Admin's Workspace setup page: what every product on the server has set up, what is missing and how to fix it. */
export const WORKSPACE_SETUP_PATH = "/setup";
/** How long an answer (or a failure) stands before Admin is asked again. */
export const WORKSPACE_PROFILE_REFRESH_MS = 60_000;
/** Short on purpose: the one wait a page can ever make for this is a cold cache. */
export const WORKSPACE_PROFILE_TIMEOUT_MS = 2_000;
/** A name longer than this is cut, never refused: it is drawn in a heading and written into a document. */
export const WORKSPACE_NAME_MAX = 200;

/**
 * The company's brand as Admin holds it (decision 3): worn by a product's documents and emails wherever the
 * product has no brand of its own for that page. Every field is null when the company has not set it.
 */
export interface WorkspaceBrand {
  /** `#rrggbb`, lower case. */
  accent: string | null;
  paper: "A4" | "Letter" | null;
  supportEmail: string | null;
  /** Where the logo is fetched: Admin's public logo route, with the image's hash in it so a copy can be kept. */
  logoUrl: string | null;
}

export interface WorkspaceProfile {
  v: typeof WORKSPACE_PROFILE_VERSION;
  /** The company's name. Never blank. */
  name: string;
  /** The company's email domain as Admin holds it, lower case, or null. For showing only. */
  domain: string | null;
  /** Null when the company has set no brand, and from an Admin that does not send one yet. */
  brand: WorkspaceBrand | null;
}

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const ACCENT = /^#[0-9a-f]{6}$/;
const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

/**
 * A brand off the wire, field by field: whatever is not exactly what it should be is dropped, never passed on.
 * The accent is written into stylesheets and inline email styles, and the logo address into an `<img>`, so neither
 * is trusted because Admin sent it. Null when nothing usable is left.
 */
export function parseWorkspaceBrand(value: unknown): WorkspaceBrand | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const accent = typeof raw.accent === "string" ? raw.accent.trim().toLowerCase() : "";
  const email = typeof raw.supportEmail === "string" ? raw.supportEmail.trim().toLowerCase() : "";
  const brand: WorkspaceBrand = {
    accent: ACCENT.test(accent) ? accent : null,
    paper: raw.paper === "A4" || raw.paper === "Letter" ? raw.paper : null,
    supportEmail: email.length <= 254 && EMAIL.test(email) ? email : null,
    logoUrl: httpUrl(raw.logoUrl),
  };
  return brand.accent || brand.paper || brand.supportEmail || brand.logoUrl ? brand : null;
}

/** An absolute http(s) address with no credentials in it, as text; anything else is null. */
function httpUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 500) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** What Admin answers with, from what it holds. Null when the name is blank: a company with no name has no profile. */
export function buildWorkspaceProfile(org: { name: string; domain?: string | null }, brand: WorkspaceBrand | null = null): WorkspaceProfile | null {
  return parseWorkspaceProfile({ v: WORKSPACE_PROFILE_VERSION, name: org.name, domain: org.domain ?? null, brand });
}

/**
 * Read a profile off the wire. Null for anything that is not one: another version, a blank name, a body that is
 * not an object. A domain that is not a hostname is dropped, not trusted, since a product draws it in a page.
 */
export function parseWorkspaceProfile(value: unknown): WorkspaceProfile | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== WORKSPACE_PROFILE_VERSION || typeof raw.name !== "string") return null;
  // Control characters go with the whitespace: the name is written into headings, emails and printed pages.
  const name = raw.name.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim().slice(0, WORKSPACE_NAME_MAX).trim();
  if (!name) return null;
  const domain = typeof raw.domain === "string" ? raw.domain.trim().toLowerCase() : "";
  return { v: WORKSPACE_PROFILE_VERSION, name, domain: DOMAIN.test(domain) ? domain : null, brand: parseWorkspaceBrand(raw.brand) };
}

/**
 * A profile as a product keeps it: the logo only when it is served by the Admin this product is connected to.
 * (Attack: an answer that points every email a product sends at an image on somebody else's server, which then
 * sees who opened what.) The address is Admin's own route, so anything else is not a logo Admin set.
 */
export function profileFrom(adminOrigin: string, profile: WorkspaceProfile): WorkspaceProfile {
  const logoUrl = profile.brand?.logoUrl;
  if (!profile.brand || !logoUrl) return profile;
  let same = false;
  try {
    same = new URL(logoUrl).origin === new URL(adminOrigin).origin;
  } catch {
    same = false;
  }
  if (same) return profile;
  const brand = { ...profile.brand, logoUrl: null };
  return { ...profile, brand: brand.accent || brand.paper || brand.supportEmail ? brand : null };
}

/** `null` when Admin is not connected. */
export interface WorkspaceProfileConfig {
  origin: string;
  secret: string;
}

export interface WorkspaceProfileOptions {
  app: AppId;
  /** Read per call: an unwired product stays network-free. */
  config: () => WorkspaceProfileConfig | null;
  /** Pins the cache to `globalThis`, so a dev hot reload does not ask again on every edit. */
  globalKey?: string;
  refreshIntervalMs?: number;
  timeoutMs?: number;
  logger?: Pick<Console, "warn">;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

export interface WorkspaceProfileRuntime {
  /** Whether Admin is connected: the product's cue to show these settings read-only. No network. */
  configured(): boolean;
  /**
   * What Admin last said, or null when unwired, never reached or refused. Never throws and never waits on a warm
   * cache; see the file header for the one wait there is.
   */
  current(): Promise<WorkspaceProfile | null>;
  /**
   * `current()` for a caller that cannot wait at all (a synchronous render path, a mail header): what is in memory
   * right now, with a refresh started behind it when one is due. Null until the first answer lands, so the caller
   * falls back to its own value for the first moments of a process and after that follows Admin.
   */
  peek(): WorkspaceProfile | null;
  /** Ask now, whatever the clock says. Never throws. */
  refreshNow(): Promise<void>;
}

interface ProfileCache {
  profile: WorkspaceProfile | null;
  /** When Admin was last asked, answered or not. */
  askedAt: number;
  inFlight: Promise<void> | null;
}

export function createWorkspaceProfileRuntime(options: WorkspaceProfileOptions): WorkspaceProfileRuntime {
  const {
    app,
    config,
    globalKey,
    refreshIntervalMs = WORKSPACE_PROFILE_REFRESH_MS,
    timeoutMs = WORKSPACE_PROFILE_TIMEOUT_MS,
    logger = console,
    now = () => Date.now(),
    fetchImpl,
  } = options;
  const cache = resolveCache(globalKey);

  /** Single-flight. Never rejects: a failure logs and leaves the last good answer standing. */
  function ask(cfg: WorkspaceProfileConfig): Promise<void> {
    cache.inFlight ??= (async () => {
      // Stamped before the request, so a failure waits out the interval like a success does.
      cache.askedAt = now();
      try {
        const path = `${WORKSPACE_PROFILE_PATH}?app=${encodeURIComponent(app)}`;
        const timestamp = Math.floor(now() / 1000).toString();
        const response = await (fetchImpl ?? fetch)(`${cfg.origin.replace(/\/+$/, "")}${path}`, {
          method: "GET",
          headers: {
            accept: "application/json",
            [TIMESTAMP_HEADER]: timestamp,
            [SIGNATURE_HEADER]: signBody(feedSigningPayload(timestamp, path), cfg.secret),
          },
          cache: "no-store",
          // Never followed: the signature is for this origin, and a redirect is not an answer from it.
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
          // An Admin from before this route answers 404; that is not worth a line a minute.
          if (response.status !== 404) logger.warn(`[workspace] profile read returned ${response.status}`);
          return;
        }
        const profile = parseWorkspaceProfile(await response.json());
        if (profile) cache.profile = profileFrom(cfg.origin, profile);
        else logger.warn("[workspace] profile read answered with something that is not a profile");
      } catch (error) {
        logger.warn(`[workspace] profile read failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    })().finally(() => {
      cache.inFlight = null;
    });
    return cache.inFlight;
  }

  const due = (): boolean => cache.askedAt === 0 || now() - cache.askedAt >= refreshIntervalMs;

  return {
    configured: () => config() !== null,
    async current() {
      const cfg = config();
      if (!cfg) return null;
      const asking = due() ? ask(cfg) : cache.inFlight;
      // Only a reader with nothing to show waits, and only on a request already under way or due. Everyone else
      // reads the last answer while it refreshes.
      if (!cache.profile && asking) await asking;
      return cache.profile;
    },
    peek() {
      const cfg = config();
      if (!cfg) return null;
      if (due()) void ask(cfg);
      return cache.profile;
    },
    async refreshNow() {
      const cfg = config();
      if (!cfg) return;
      // One already in flight may predate whatever the caller just changed: let it land, then ask again.
      if (cache.inFlight) await cache.inFlight;
      await ask(cfg);
    },
  };
}

function resolveCache(globalKey: string | undefined): ProfileCache {
  const fresh = (): ProfileCache => ({ profile: null, askedAt: 0, inFlight: null });
  if (!globalKey) return fresh();
  const bag = globalThis as unknown as { __codefoxWorkspaceProfile?: Record<string, ProfileCache> };
  bag.__codefoxWorkspaceProfile ??= {};
  return (bag.__codefoxWorkspaceProfile[globalKey] ??= fresh());
}

/** The two variables every product already reads for the access feed (`accessFeedShape` in `../env/index.ts`). */
export interface ProductWorkspaceEnv {
  CODEFOX_AUTH_ORIGIN?: string | undefined;
  CODEFOX_AUTH_FEED_SECRET?: string | undefined;
}

/**
 * A product's whole reader of the workspace profile, from its env reader. Both halves of the connection to Admin,
 * or the product keeps its own fields. `adminUrl` is where "Set in Admin" links to.
 */
export function productWorkspaceProfile(
  app: AppId,
  env: () => ProductWorkspaceEnv,
  options: Omit<WorkspaceProfileOptions, "app" | "config"> = {},
) {
  const config = (): WorkspaceProfileConfig | null => {
    const { CODEFOX_AUTH_ORIGIN: origin, CODEFOX_AUTH_FEED_SECRET: secret } = env();
    return origin && secret ? { origin, secret } : null;
  };
  const runtime = createWorkspaceProfileRuntime({ app, config, globalKey: app, ...options });
  return {
    runtime,
    workspaceSetInAdmin: () => runtime.configured(),
    workspaceProfile: () => runtime.current(),
    /** The company's name right now, without waiting: Admin's once it has answered, else `fallback`. */
    workspaceName: (fallback: string): string => runtime.peek()?.name ?? fallback,
    /** The company's brand right now, without waiting. Null when unwired, not answered yet, or none is set. */
    workspaceBrand: (): WorkspaceBrand | null => runtime.peek()?.brand ?? null,
    /** Admin's Company page, or null when Admin is not connected. */
    workspaceAdminUrl: (): string | null => {
      const cfg = config();
      return cfg ? `${cfg.origin.replace(/\/+$/, "")}${WORKSPACE_ADMIN_PATH}` : null;
    },
    /** Admin's Workspace setup page, where the Server part of a product's settings leads; null when Admin is not connected. */
    serverSetupUrl: (): string | null => {
      const cfg = config();
      return cfg ? `${cfg.origin.replace(/\/+$/, "")}${WORKSPACE_SETUP_PATH}` : null;
    },
  };
}

/**
 * A product's own brand fields over the company's, field by field: the product's value where it set one, else the
 * company's from Admin, else nothing. One rule for every product, so "the product's own where set" cannot be read
 * six ways. Only the fields the product passes are answered.
 */
export function overCompanyBrand<T extends Partial<Record<keyof WorkspaceBrand, string | null | undefined>>>(
  own: T,
  company: WorkspaceBrand | null,
): { [K in keyof T]: string | null } {
  const out = {} as { [K in keyof T]: string | null };
  for (const key of Object.keys(own) as Array<keyof T & keyof WorkspaceBrand>) {
    const mine = own[key];
    out[key] = (typeof mine === "string" && mine.trim() !== "" ? mine : (company?.[key] ?? null)) as string | null;
  }
  return out;
}
