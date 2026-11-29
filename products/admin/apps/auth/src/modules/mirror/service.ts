import { signBody, SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { parseConfigState, type ConfigState } from "@codefox/shared/contracts/config-state.ts";
import { parseLibraryReach, parseMirrorBuild, parseMirrorProcess, type LibraryReach, type MirrorBuild, type MirrorProcess } from "@codefox/shared/contracts/mirror.ts";
import { env, feedSecretFor } from "@/config/env";

/**
 * Read-only status from the products, for the dashboard's suite panel.
 *
 * **This does not violate invariant 1.** That rule forbids a *product* asking
 * this service a question during a request. This is the opposite direction —
 * the console asking a product how it is doing — and it is on the console's own
 * dashboard, never on anyone's login path. If Arctic is down, this panel says
 * so and the rest of the console works exactly as before.
 *
 * Every failure is a value, never a throw: a dashboard that 500s because one of
 * three upstreams is slow is a dashboard nobody can use to find out that one of
 * three upstreams is slow.
 */

export interface AppMirror {
  app: AppId;
  origin: string | null;
  status: "ok" | "unreachable" | "not_configured" | "unauthorized";
  /** How many users the product itself reports. `null` when unreachable. */
  users: number | null;
  /** The feed cursor the product has folded up to — the number that reveals a
   *  consumer silently falling behind, which is this design's likeliest failure. */
  feedCursor: string | null;
  /** The product's enforcement mode, so an operator can see at a glance that
   *  Fennec is still in `shadow` and therefore denying nobody. */
  enforcement: string | null;
  /** Round-trip in ms, for the "is it slow or is it down" question. */
  latencyMs: number | null;
  /**
   * The product's OWN role per local user id, verbatim from its `users.role`.
   *
   * This exists because the console's role word is advisory — the feed decides
   * whether somebody is *in*, the product decides what they can *do* — and the
   * only honest thing a console can do with a word it does not enforce is show
   * it next to the word that is enforced. `null` when the product predates the
   * field or reports none (Arctic's in-memory fallback).
   */
  roles: Record<string, string> | null;
  /**
   * Who manages the product's people, verbatim. `"admin"` means the product
   * applies this console's role to existing members too (Fennec with
   * `PEOPLE_MANAGED_BY=admin`); anything else, or `null` from a product that
   * predates the field, means the role only seeds a first sign-in.
   */
  peopleManagedBy: string | null;
  /**
   * `"admin"` when the product reads who may use it from this console's directory while keeping levels its own
   * (Arctic paired with Admin); `null` otherwise or from a product that predates the field.
   */
  membershipManagedBy?: "admin" | null;
  /** What the product says is configured (secret-free); `null` from a product that predates it or when unreachable. */
  config: ConfigState | null;
  /** Which build the product runs; null from a product that does not say yet. */
  build: MirrorBuild | null;
  /** The answering process's memory and uptime; absent or null from a product built before it reported them. */
  process?: MirrorProcess | null;
  /** Whether the product reaches Library, where it keeps its files; null when it does not say (files on its own disk). */
  library?: LibraryReach | null;
  detail: string | null;
}

const TIMEOUT_MS = 2500;

/** The products that answer `/api/admin/mirror`. Pulse has no deployment and
 *  `management` IS this console — neither has a product side to probe. */
export type MirroredApp = Extract<AppId, "recall" | "fennec" | "corsac" | "pampas" | "communications" | "cape" | "library">;

/** Whether this product implements the mirror contract. */
export function isMirroredApp(app: AppId): app is MirroredApp {
  return Object.hasOwn(ORIGIN_ENV_VAR, app);
}

const ORIGIN_ENV_VAR: Record<MirroredApp, string> = {
  recall: "RECALL_ORIGIN",
  fennec: "FENNEC_ORIGIN",
  corsac: "CORSAC_ORIGIN",
  pampas: "PAMPAS_ORIGIN",
  communications: "COMMUNICATIONS_ORIGIN",
  cape: "CAPE_ORIGIN",
  library: "LIBRARY_ORIGIN",
};
const DISPLAY_NAME: Record<MirroredApp, string> = {
  recall: "Arctic",
  fennec: "Fennec",
  corsac: "Corsac",
  pampas: "Pampas",
  communications: "Culpeo",
  cape: "Cape",
  library: "Vulpes",
};

/**
 * Where this console reaches a product — the mirror probe here, and the member
 * invitation (`modules/provision`). `undefined` when the deployment names none.
 */
export function productOrigin(app: MirroredApp): string | undefined {
  const e = env();
  return app === "recall" ? e.RECALL_ORIGIN
    : app === "fennec" ? e.FENNEC_ORIGIN
    : app === "corsac" ? e.CORSAC_ORIGIN
    : app === "pampas" ? e.PAMPAS_ORIGIN
    : app === "cape" ? e.CAPE_ORIGIN
    : app === "library" ? e.LIBRARY_ORIGIN
    : e.COMMUNICATIONS_ORIGIN;
}

/**
 * A 3xx has two unrelated causes, and guessing the wrong one costs an hour.
 *
 * Same origin: the product's session middleware is catching an
 * HMAC-authenticated path and bouncing it to a login.
 *
 * Different origin: *our* origin is stale, and the product's edge is 301ing us
 * to its real hostname. That is what `RECALL_ORIGIN=https://recall.codefox.ai`
 * did after Arctic moved to meet.codefox.ai — the panel read "unreachable"
 * while the app answered fine, and the message sent the operator into a
 * middleware matcher that already excluded the path correctly. The redirect
 * target is the fix, so put it in front of them.
 */
function redirectDetail(
  location: string | null,
  target: string,
  path: string,
  originEnvVar: string,
): string {
  if (!location) return `the product redirected our probe without a Location header`;

  let resolved: URL | null = null;
  try {
    resolved = new URL(location, target);
  } catch {
    resolved = null;
  }

  if (resolved && resolved.origin !== new URL(target).origin) {
    return `The address Admin has for this product redirects to ${resolved.origin}${resolved.pathname}, so Admin cannot read it. The product itself is fine: its address in this server's setup (${originEnvVar}) should be ${resolved.origin}.`;
  }

  return `the product redirected our probe to ${location}: its session middleware is catching ${path}, which is HMAC-authenticated and must be excluded from it`;
}

/**
 * A short timeout, deliberately shorter than feels generous.
 *
 * This runs on every dashboard render. An upstream that takes 10s to fail would
 * make the console's home page take 10s to load, which trains people not to
 * open it — and the console is where you go during an incident.
 */
/**
 * Why a request to a product never got an answer, in words an operator can act on. `fetch` reports every network
 * failure as "fetch failed" and keeps the reason in `cause`; the code (ECONNREFUSED, ENOTFOUND) stays in brackets
 * for whoever reads the box's logs next.
 */
export function unreachableDetail(error: unknown): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return "the product did not answer in time";
  }
  const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
  const code = typeof cause?.code === "string" ? ` (${cause.code})` : "";
  return `nothing answered at the product's address${code}; check that it is running`;
}

export async function readAppMirror(app: MirroredApp): Promise<AppMirror> {
  const origin = productOrigin(app);
  // Explicit FEED_SECRET_* while set, else the box-key-derived one — which
  // exists only when CODEFOX_SUITE lists the product, so an apex alone never
  // starts this probe calling a box (issue #1009).
  const secret = feedSecretFor(app);
  const displayName = DISPLAY_NAME[app];

  const base: AppMirror = {
    app,
    origin: origin ?? null,
    status: "not_configured",
    users: null,
    feedCursor: null,
    enforcement: null,
    latencyMs: null,
    roles: null,
    peopleManagedBy: null,
    config: null,
    build: null,
    detail: null,
  };

  if (!origin || !secret) {
    return {
      ...base,
      detail: !origin
        ? "Admin has no address for this product yet, so it cannot show live status"
        : `no feed secret issued for ${displayName}`,
    };
  }

  const path = "/api/admin/mirror";
  const target = `${origin.replace(/\/+$/, "")}${path}`;
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const startedAt = Date.now();

  try {
    const response = await fetch(target, {
      headers: {
        accept: "application/json",
        [TIMESTAMP_HEADER]: timestamp,
        // The same signing scheme as the feed, in the other direction: the
        // product knows the console is the console because only the console
        // holds that app's secret.
        [SIGNATURE_HEADER]: signBody(`${timestamp}.${path}`, secret),
      },
      cache: "no-store",
      // Never follow a redirect. A product whose session middleware catches this
      // path answers 302 → its own sign-in page, and following that turns a
      // credential problem into a 200 of HTML — which used to reach the operator
      // as a JSON parse error rather than as "your probe was bounced to a login".
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    const latencyMs = Date.now() - startedAt;

    if (response.status === 401 || response.status === 403) {
      return {
        ...base,
        status: "unauthorized",
        latencyMs,
        detail: "the product rejected our credential: the shared secret differs on the two sides",
      };
    }
    if (response.status >= 300 && response.status < 400) {
      return {
        ...base,
        status: "unreachable",
        latencyMs,
        detail: redirectDetail(response.headers.get("location"), target, path, ORIGIN_ENV_VAR[app]),
      };
    }
    if (!response.ok) {
      return { ...base, status: "unreachable", latencyMs, detail: `the product answered with an error (HTTP ${response.status})` };
    }
    if (!response.headers.get("content-type")?.includes("json")) {
      return {
        ...base,
        status: "unreachable",
        latencyMs,
        detail: `the product answered ${response.headers.get("content-type") ?? "an unknown type"} rather than JSON: ${path} is being served by something other than the mirror endpoint`,
      };
    }

    const payload = (await response.json()) as {
      users?: unknown;
      feedCursor?: unknown;
      enforcement?: unknown;
      roles?: unknown;
      peopleManagedBy?: unknown;
      membershipManagedBy?: unknown;
      config?: unknown;
      build?: unknown; process?: unknown; library?: unknown;
    };

    return {
      ...base,
      status: "ok",
      latencyMs,
      users: typeof payload.users === "number" ? payload.users : null,
      feedCursor: typeof payload.feedCursor === "string" ? payload.feedCursor : null,
      enforcement: typeof payload.enforcement === "string" ? payload.enforcement : null,
      roles: parseRoles(payload.roles),
      peopleManagedBy: typeof payload.peopleManagedBy === "string" ? payload.peopleManagedBy : null,
      membershipManagedBy: payload.membershipManagedBy === "admin" ? "admin" : null,
      config: parseConfigState(payload.config),
      build: parseMirrorBuild(payload.build),
      process: parseMirrorProcess(payload.process),
      library: parseLibraryReach(payload.library),
    };
  } catch (error) {
    return {
      ...base,
      status: "unreachable",
      latencyMs: Date.now() - startedAt,
      detail: unreachableDetail(error),
    };
  }
}

/** What the role word does in a product that only takes it at first sign-in. */
export const ROLE_SCOPE =
  "The role does not change an existing member's role there; for someone who hasn't signed in yet, it becomes their role on first sign-in.";

/**
 * What the role word does in `app`, in one sentence the console and MCP share,
 * read from the product's own mirror. `follows` only when the product says its
 * people are managed here; unreachable or unknown reads as today's `ROLE_SCOPE`,
 * which never overstates what a change does.
 */
export async function roleScope(app: AppId): Promise<{ follows: boolean; text: string }> {
  if (!(app in DISPLAY_NAME)) return { follows: false, text: ROLE_SCOPE };
  return roleScopeOf(await readAppMirror(app as MirroredApp));
}

/** `roleScope` for a mirror already read (the person drawer reads it once). */
export function roleScopeOf(mirror: AppMirror): { follows: boolean; text: string } {
  if (mirror.peopleManagedBy !== "admin") return { follows: false, text: ROLE_SCOPE };
  return {
    follows: true,
    text: `${DISPLAY_NAME[mirror.app as MirroredApp]} follows this role: a change here applies within a few minutes, or at once when they next sign in.`,
  };
}

/** A product that predates the field, or answers with anything but an object
 *  of strings, reports "unknown" rather than an empty roster — absence of the
 *  map must never render as "the product has no opinion about anyone". */
function parseRoles(value: unknown): Record<string, string> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value).filter(
    (pair): pair is [string, string] => typeof pair[1] === "string",
  );
  return Object.fromEntries(entries);
}

/** Every product, concurrently. Sequential would make the dashboard's worst
 *  case the sum of their timeouts rather than the largest of them. */
export async function readSuiteMirror(): Promise<AppMirror[]> {
  return Promise.all([
    readAppMirror("recall"),
    readAppMirror("fennec"),
    readAppMirror("corsac"),
    // Joined with Pampas' SSO + access feed. Before that it had no
    // feed to report a cursor for, so a row would have said "not_configured"
    // permanently and taught operators to ignore the column.
    readAppMirror("pampas"),
    // Joined with the LLM gateway pairing. feedCursor/enforcement
    // report null permanently until Culpeo wires SSO — it has no access feed
    // to report a cursor for yet.
    readAppMirror("communications"),
    // Joined with Cape's SSO + access feed (its feed secret already
    // signed its summaries through the LLM gateway).
    readAppMirror("cape"),
    // Joined with Library's place in the suite: sign-in, the
    // access feed and the member invitation, all on its feed secret.
    readAppMirror("library"),
  ]);
}
