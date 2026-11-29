/**
 * People's profiles: each person's name and photo, as Codefox Admin holds them, for every product to show.
 *
 * A person has one profile in the suite, edited on Admin's `/profile` page (their name, and a photo they upload or
 * import from their Google or Microsoft account). A connected product draws that name and photo wherever it draws
 * the person (the rail's account block first), and leads "Your profile" to Admin's page. A product running alone
 * keeps what it stored at sign-in.
 *
 * The rules are the workspace profile's (`./workspace-profile.ts`), for the same reasons:
 *
 * - **Admin is never asked during a request that could not do without it** (Admin invariant 1). Answers come from
 *   memory; only a cold cache waits, once, for `PEOPLE_PROFILE_TIMEOUT_MS`. A stale one is answered at once and
 *   refreshed behind the caller.
 * - **The last good answer is kept.** A failed read never clears what a product already knows.
 * - **It is for showing, never for deciding.** Nothing here admits, refuses or grants anybody; a product's roles and
 *   sessions stay its own.
 * - **The product's own value stays underneath.** A person Admin did not name (not granted this product, not yet
 *   answered) falls back to what the product stored, and nothing here writes to a product's tables.
 *
 * Admin answers only for the people who hold a live grant to the asking product, so one product does not learn who
 * else is on the server. A photo address is Admin's own route with a random key in it that changes with the photo;
 * a product keeps a photo only when it is served by the Admin it is connected to.
 *
 * The request is the access feed's: a GET signed over timestamp and path with the app's own feed secret. Admin's
 * route is `/api/feed/people`.
 */

import { signBody, SIGNATURE_HEADER } from "./hmac.ts";
import { feedSigningPayload, TIMESTAMP_HEADER } from "./feed-client.ts";
import { APP_IDS, type AppId } from "./events.ts";

export const PEOPLE_PROFILE_VERSION = 1;
export const PEOPLE_PROFILE_PATH = "/api/feed/people";
/** Admin's profile page: where "Your profile" leads in every connected product. */
export const PROFILE_ADMIN_PATH = "/profile";
export const PEOPLE_PROFILE_REFRESH_MS = 60_000;
export const PEOPLE_PROFILE_TIMEOUT_MS = 2_000;
/** A name longer than this is cut, never refused: it is drawn in a rail and a heading. */
export const PERSON_NAME_MAX = 120;

export interface PersonProfile {
  /** Lower case. The key a product looks a person up by. */
  email: string;
  /** What the person is called, or null when nobody has named them. */
  name: string | null;
  /** Admin's address for the person's photo, or null when they have none. */
  photoUrl: string | null;
  /**
   * The suite's Owner (Admin's `management` grant as `owner`), who manages every connected product and reads as
   * "Owner" in each. Absent from an Admin before the field, read as false.
   */
  owner?: boolean;
  /**
   * The apps the person holds a live grant to (`management` only with an Admin level), for the app switcher to list
   * only those. Absent from an Admin before the field: read as "unknown", and the switcher lists everything.
   */
  apps?: AppId[];
}

export interface PeopleProfiles {
  v: typeof PEOPLE_PROFILE_VERSION;
  people: PersonProfile[];
}

const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;

/** A name as it may be drawn: control characters and runs of space folded, cut to `PERSON_NAME_MAX`. Null when blank. */
export function cleanPersonName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim().slice(0, PERSON_NAME_MAX).trim();
  return name || null;
}

/** An absolute http(s) address with no credentials, or null. */
function httpUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 500) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** Read one person off the wire, or null for anything that is not one. */
export function parsePersonProfile(value: unknown): PersonProfile | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const email = typeof raw.email === "string" ? raw.email.trim().toLowerCase() : "";
  if (email.length > 254 || !EMAIL.test(email)) return null;
  const apps = Array.isArray(raw.apps) ? (raw.apps.filter((a) => typeof a === "string" && APP_IDS.includes(a as AppId)) as AppId[]) : null;
  return {
    email,
    name: cleanPersonName(raw.name),
    photoUrl: httpUrl(raw.photoUrl),
    ...(raw.owner === true ? { owner: true } : {}),
    ...(apps ? { apps } : {}),
  };
}

/** Read Admin's answer off the wire. Null for another version or a body that is not one; bad rows are dropped. */
export function parsePeopleProfiles(value: unknown): PeopleProfiles | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== PEOPLE_PROFILE_VERSION || !Array.isArray(raw.people)) return null;
  const people: PersonProfile[] = [];
  for (const row of raw.people) {
    const person = parsePersonProfile(row);
    if (person) people.push(person);
  }
  return { v: PEOPLE_PROFILE_VERSION, people };
}

/**
 * A person as a product keeps them: the photo only when Admin serves it. (Attack: an answer that points every
 * product's rail at an image on somebody else's server, which then sees who is signed in where and when.)
 */
export function personFrom(adminOrigin: string, person: PersonProfile): PersonProfile {
  if (!person.photoUrl) return person;
  try {
    if (new URL(person.photoUrl).origin === new URL(adminOrigin).origin) return person;
  } catch {
    // fall through: an address that does not parse is not Admin's
  }
  return { ...person, photoUrl: null };
}

export interface PeopleProfilesConfig {
  origin: string;
  secret: string;
}

export interface PeopleProfilesOptions {
  app: AppId;
  /** Read per call: an unwired product stays network-free. */
  config: () => PeopleProfilesConfig | null;
  /** Pins the cache to `globalThis`, so a dev hot reload does not ask again on every edit. */
  globalKey?: string;
  refreshIntervalMs?: number;
  timeoutMs?: number;
  logger?: Pick<Console, "warn">;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

export interface PeopleProfilesRuntime {
  /** Whether Admin is connected. No network. */
  configured(): boolean;
  /** One person as Admin last described them, waiting only on a cold cache. Null when unwired or unknown. */
  person(email: string): Promise<PersonProfile | null>;
  /** `person` without any wait: what is in memory now, with a refresh started behind it when one is due. */
  peek(email: string): PersonProfile | null;
  /** Ask now, whatever the clock says. Never throws. */
  refreshNow(): Promise<void>;
}

interface PeopleCache {
  byEmail: Map<string, PersonProfile> | null;
  askedAt: number;
  inFlight: Promise<void> | null;
}

export function createPeopleProfilesRuntime(options: PeopleProfilesOptions): PeopleProfilesRuntime {
  const {
    app,
    config,
    globalKey,
    refreshIntervalMs = PEOPLE_PROFILE_REFRESH_MS,
    timeoutMs = PEOPLE_PROFILE_TIMEOUT_MS,
    logger = console,
    now = () => Date.now(),
    fetchImpl,
  } = options;
  const cache = resolveCache(globalKey);

  /** Single-flight. Never rejects: a failure logs and leaves the last good answer standing. */
  function ask(cfg: PeopleProfilesConfig): Promise<void> {
    cache.inFlight ??= (async () => {
      cache.askedAt = now();
      try {
        const path = `${PEOPLE_PROFILE_PATH}?app=${encodeURIComponent(app)}`;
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
          if (response.status !== 404) logger.warn(`[people] profile read returned ${response.status}`);
          return;
        }
        const answer = parsePeopleProfiles(await response.json());
        if (!answer) {
          logger.warn("[people] profile read answered with something that is not a list of people");
          return;
        }
        cache.byEmail = new Map(answer.people.map((person) => [person.email, personFrom(cfg.origin, person)]));
      } catch (error) {
        logger.warn(`[people] profile read failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    })().finally(() => {
      cache.inFlight = null;
    });
    return cache.inFlight;
  }

  const due = (): boolean => cache.askedAt === 0 || now() - cache.askedAt >= refreshIntervalMs;
  const look = (email: string): PersonProfile | null => cache.byEmail?.get(email.trim().toLowerCase()) ?? null;

  return {
    configured: () => config() !== null,
    async person(email) {
      const cfg = config();
      if (!cfg) return null;
      const asking = due() ? ask(cfg) : cache.inFlight;
      if (!cache.byEmail && asking) await asking;
      return look(email);
    },
    peek(email) {
      const cfg = config();
      if (!cfg) return null;
      if (due()) void ask(cfg);
      return look(email);
    },
    async refreshNow() {
      const cfg = config();
      if (!cfg) return;
      if (cache.inFlight) await cache.inFlight;
      await ask(cfg);
    },
  };
}

function resolveCache(globalKey: string | undefined): PeopleCache {
  const fresh = (): PeopleCache => ({ byEmail: null, askedAt: 0, inFlight: null });
  if (!globalKey) return fresh();
  const bag = globalThis as unknown as { __codefoxPeopleProfiles?: Record<string, PeopleCache> };
  bag.__codefoxPeopleProfiles ??= {};
  return (bag.__codefoxPeopleProfiles[globalKey] ??= fresh());
}

/** The two variables every product already reads for the access feed. */
export interface ProductPeopleEnv {
  CODEFOX_AUTH_ORIGIN?: string | undefined;
  CODEFOX_AUTH_FEED_SECRET?: string | undefined;
}

/** What a product draws for the signed-in person in its rail: the `account` fields that come from the profile. */
export interface AccountFace {
  name: string | null;
  image: string | null;
  profileHref: string | null;
  /** The suite's Owner: the rail says "Owner" instead of their level in this product (`accountChip`). */
  owner?: boolean;
  /** The apps they hold a grant to; undefined while Admin has not said (the switcher then lists everything). */
  apps?: AppId[];
}

/**
 * A product's whole reader of people's profiles, from its env reader: both halves of the connection to Admin, or
 * the product keeps its own names. `accountFace` is what the rail's account block takes.
 */
export function productPeopleProfiles(
  app: AppId,
  env: () => ProductPeopleEnv,
  options: Omit<PeopleProfilesOptions, "app" | "config"> = {},
) {
  const config = (): PeopleProfilesConfig | null => {
    const { CODEFOX_AUTH_ORIGIN: origin, CODEFOX_AUTH_FEED_SECRET: secret } = env();
    return origin && secret ? { origin, secret } : null;
  };
  const runtime = createPeopleProfilesRuntime({ app, config, globalKey: app, ...options });
  /** Admin's profile page, or null when Admin is not connected. `from` names the product, for its way back. */
  const profileUrl = (): string | null => {
    const cfg = config();
    return cfg ? `${cfg.origin.replace(/\/+$/, "")}${PROFILE_ADMIN_PATH}?from=${encodeURIComponent(app)}` : null;
  };
  return {
    peopleRuntime: runtime,
    /** One person as Admin describes them, waiting only on a cold cache. */
    personProfile: (email: string) => runtime.person(email),
    profileUrl,
    /**
     * The signed-in person's face for the rail: Admin's name and photo over the product's own name, and the link to
     * Admin's profile page. Alone, the product's own name and no photo or link (a product with its own profile page
     * passes it instead).
     */
    accountFace: async (user: { email: string; name?: string | null }): Promise<AccountFace> => {
      const person = await runtime.person(user.email);
      return {
        name: person?.name ?? user.name ?? null,
        image: person?.photoUrl ?? null,
        profileHref: profileUrl(),
        owner: person?.owner === true,
        ...(person?.apps ? { apps: person.apps } : {}),
      };
    },
  };
}
