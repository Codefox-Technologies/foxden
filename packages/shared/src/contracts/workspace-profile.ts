/**
 * What the company is called and its brand, as Admin holds them.
 * - Admin is never asked during a request that could not do without it: only a cold cache waits, once; a stale
 * answer is returned and refreshed behind the caller.
 * - A failed read never clears the last good answer, and is not retried until the next interval.
 * - For showing, never for deciding: `domain` admits and refuses nobody.
 * - A product falls back to its own stored value on null, and nothing here writes to its tables. Country and time
 * zone are only a starting point, never over a choice made there.
 */

import { isEmailAddress } from "../email/address.ts";
import { isCountry } from "../format/countries.ts";
import { isTimeZone } from "../time/zone.ts";
import type { AppId } from "./events.ts";
import { workspaceRead } from "../suite/to-admin-messages.ts";
import { tellAdmin } from "../suite/to-admin.ts";

export const WORKSPACE_PROFILE_VERSION = 1;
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
/** The longest postal address kept, and how many lines: it is printed in an email's footer. */
export const POSTAL_ADDRESS_MAX = 500;
export const POSTAL_ADDRESS_LINES = 6;

/**
 * Worn by documents and emails wherever the product has no brand of its own for that page. Null fields are not
 * set.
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
  /** The company's postal address, its lines joined by line breaks. Absent when none is set, and from an Admin that does not hold one yet. */
  postalAddress?: string;
  /** Where the company works, an ISO 3166-1 code ("GB"). Absent while nobody has said, and from an older Admin. */
  country?: string;
  /** The company's own IANA time zone. Absent on the same terms. */
  timeZone?: string;
}

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const ACCENT = /^#[0-9a-f]{6}$/;

/**
 * Whatever is not exactly right is dropped: the accent goes into stylesheets and the logo address into an `<img>`,
 * so neither is trusted because Admin sent it. Null when nothing usable is left.
 */
export function parseWorkspaceBrand(value: unknown): WorkspaceBrand | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const accent = typeof raw.accent === "string" ? raw.accent.trim().toLowerCase() : "";
  const email = typeof raw.supportEmail === "string" ? raw.supportEmail.trim().toLowerCase() : "";
  const brand: WorkspaceBrand = {
    accent: ACCENT.test(accent) ? accent : null,
    paper: raw.paper === "A4" || raw.paper === "Letter" ? raw.paper : null,
    supportEmail: isEmailAddress(email) ? email : null,
    logoUrl: httpUrl(raw.logoUrl),
  };
  return brand.accent || brand.paper || brand.supportEmail || brand.logoUrl ? brand : null;
}

/** An absolute http(s) address with no credentials in it, as text; anything else is null. */
export function httpUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 500) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** An address as a person typed it, line by line: spaces collapsed, control characters and empty lines gone. */
export function postalAddressLines(value: string): string[] {
  return value
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim())
    .filter(Boolean);
}

/** A postal address off the wire: its lines joined by line breaks, or null when it is blank, too long or not text. */
export function parsePostalAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const lines = postalAddressLines(value);
  const address = lines.join("\n");
  return address && lines.length <= POSTAL_ADDRESS_LINES && address.length <= POSTAL_ADDRESS_MAX ? address : null;
}

/** What Admin answers with, from what it holds. Null when the name is blank: a company with no name has no profile. */
export function buildWorkspaceProfile(org: { name: string; domain?: string | null; postalAddress?: string | null; country?: string | null; timeZone?: string | null }, brand: WorkspaceBrand | null = null): WorkspaceProfile | null {
  return parseWorkspaceProfile({ v: WORKSPACE_PROFILE_VERSION, name: org.name, domain: org.domain ?? null, brand, postalAddress: org.postalAddress, country: org.country, timeZone: org.timeZone });
}

/**
 * Null for another version, a blank name or a body that is not an object. A domain that is not a hostname is
 * dropped, not trusted.
 */
export function parseWorkspaceProfile(value: unknown): WorkspaceProfile | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== WORKSPACE_PROFILE_VERSION || typeof raw.name !== "string") return null;
  // Control characters go with the whitespace: the name is written into headings, emails and printed pages.
  const name = raw.name.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim().slice(0, WORKSPACE_NAME_MAX).trim();
  if (!name) return null;
  const domain = typeof raw.domain === "string" ? raw.domain.trim().toLowerCase() : "";
  const postalAddress = parsePostalAddress(raw.postalAddress);
  return { v: WORKSPACE_PROFILE_VERSION, name, domain: DOMAIN.test(domain) ? domain : null, brand: parseWorkspaceBrand(raw.brand), ...(postalAddress ? { postalAddress } : {}),
    ...(isCountry(raw.country) ? { country: raw.country } : {}), ...(isTimeZone(raw.timeZone) ? { timeZone: raw.timeZone } : {}) };
}

/**
 * The logo is kept only when served by the Admin this product is connected to. Otherwise an answer could point
 * every email at somebody else's server, which then sees who opened what.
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
  /** Null when unwired, never reached or refused. Never throws, and waits only on a cold cache. */
  current(): Promise<WorkspaceProfile | null>;
  /**
   * `current()` for a caller that cannot wait: what is in memory, with a refresh started behind it when due. Null
   * until the first answer lands, so fall back to your own value.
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
        const doFetch = fetchImpl ?? fetch;
        const signal = AbortSignal.timeout(timeoutMs);
        const response = await tellAdmin(workspaceRead, {}, { app, ...cfg, signal, now: () => new Date(now()), fetchImpl: doFetch });
        if (!response.ok) {
          // An Admin from before this message answers 404; that is not worth a line a minute.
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
      // Only a reader with nothing to show waits, and only on a request already under way or due.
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

/** The access feed's two variables (`accessFeedShape` in `../env/index.ts`). */
export interface ProductWorkspaceEnv {
  CODEFOX_AUTH_ORIGIN?: string | undefined;
  CODEFOX_AUTH_FEED_SECRET?: string | undefined;
}

/**
 * Needs both halves of the connection to Admin, or the product keeps its own fields. `adminUrl` is where "Set in
 * Admin" links to.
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
    /** Asked now, for the one time a product writes down what it starts with: a minute-old answer may miss what was just typed. */
    workspaceProfileNow: async () => (await runtime.refreshNow(), runtime.current()),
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

/** Field by field: the product's value where it set one, else the company's. Only the fields passed are answered. */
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
