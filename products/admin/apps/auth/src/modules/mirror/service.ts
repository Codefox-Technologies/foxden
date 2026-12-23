import type { AppId } from "@codefox/shared/contracts/events.ts";
import { parseConfigState, type ConfigState } from "@codefox/shared/contracts/config-state.ts";
import { parseLibraryReach, parseMirrorBuild, parseMirrorProcess, type LibraryReach, type MirrorBuild, type MirrorProcess } from "@codefox/shared/contracts/mirror.ts";
import { parseMonthBlock, type MonthBlock } from "@codefox/shared/contracts/month.ts";
import { mirrorRead } from "@codefox/shared/suite/admin-messages.ts";
import { env, feedSecretFor } from "@/config/env";
import { askProduct } from "@/modules/suite-ask";

/**
 * The console asks a product how it is doing, never the other way during a request, and never on a login path.
 * Every failure is a value, never a throw, so one slow product does not take the page down.
 */

export interface AppMirror {
  app: AppId;
  origin: string | null;
  status: "ok" | "unreachable" | "not_configured" | "unauthorized";
  users: number | null;
  feedCursor: string | null;
  /** For example `shadow`, which denies nobody. */
  enforcement: string | null;
  /** Round-trip in ms, for the "is it slow or is it down" question. */
  latencyMs: number | null;
  /**
   * The product's OWN role per local user id, verbatim. The console's role word is advisory, so it is shown
   * beside the enforced one. `null` when the product reports none.
   */
  roles: Record<string, string> | null;
  /**
   * `"admin"`: the product applies this console's role to existing members too. Anything else, or `null`: the
   * role only seeds a first sign-in.
   */
  peopleManagedBy: string | null;
  /** `"admin"` when the product reads who may use it from this console and keeps levels its own. */
  membershipManagedBy?: "admin" | null;
  /** Secret-free. `null` from a product that predates it or when unreachable. */
  config: ConfigState | null;
  /** Null from a product that does not say. */
  build: MirrorBuild | null;
  /** Null or absent from a product that does not say. */
  process?: MirrorProcess | null;
  /** Null when it does not say (files on its own disk). */
  library?: LibraryReach | null;
  /** Null from a product that has none or could not count in time. */
  month?: MonthBlock | null;
  detail: string | null;
}

const TIMEOUT_MS = 2500;

/** Pulse has no such answer and `management` IS this console. */
export type MirroredApp = Extract<
  AppId,
  | "recall" | "fennec" | "corsac" | "pampas" | "communications" | "cape" | "library"
  | "growth"
  | "sechura"
>;

export function isMirroredApp(app: AppId): app is MirroredApp {
  return Object.hasOwn(DISPLAY_NAME, app);
}

const DISPLAY_NAME: Record<MirroredApp, string> = {
  recall: "Arctic",
  fennec: "Fennec",
  corsac: "Corsac",
  pampas: "Pampas",
  communications: "Culpeo",
  cape: "Cape",
  library: "Vulpes",
  growth: "Swift",
  sechura: "Sechura",
};

export function productOrigin(app: MirroredApp): string | undefined {
  const e = env();
  return app === "recall" ? e.RECALL_ORIGIN
    : app === "fennec" ? e.FENNEC_ORIGIN
    : app === "corsac" ? e.CORSAC_ORIGIN
    : app === "pampas" ? e.PAMPAS_ORIGIN
    : app === "cape" ? e.CAPE_ORIGIN
    : app === "library" ? e.LIBRARY_ORIGIN
    : app === "growth" ? e.GROWTH_ORIGIN
    : app === "sechura" ? e.SECHURA_ORIGIN
    : e.COMMUNICATIONS_ORIGIN;
}

/** Short on purpose: this runs on every dashboard render, and the console is where you go during an incident. */
/**
 * `fetch` reports every network failure as "fetch failed" and keeps the reason in `cause`; the code stays in
 * brackets.
 */
function unreachableDetail(error: unknown): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return "the product did not answer in time";
  }
  const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
  const code = typeof cause?.code === "string" ? ` (${cause.code})` : "";
  return `nothing answered at the product's address${code}; check that it is running`;
}

export async function readAppMirror(app: MirroredApp): Promise<AppMirror> {
  const origin = productOrigin(app);
  // The derived secret exists only when CODEFOX_SUITE lists the product, so an apex alone never makes this probe
  // call a box.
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

  const startedAt = Date.now();

  try {
    // Signed with the feed's secret, in the other direction: only the console holds that app's secret.
    const response = await askProduct({ app, origin, secret }, mirrorRead, {}, TIMEOUT_MS);

    const latencyMs = Date.now() - startedAt;

    if (response.status === 401 || response.status === 403) {
      return {
        ...base,
        status: "unauthorized",
        latencyMs,
        detail: "the product rejected our credential: the shared secret differs on the two sides",
      };
    }
    if (response.status === 404) {
      return {
        ...base,
        status: "unreachable",
        latencyMs,
        detail: `${new URL(origin).host} did not answer as ${displayName}: it runs an older version that needs an update, or its address in this server's setup is wrong`,
      };
    }
    if (!response.ok) {
      return { ...base, status: "unreachable", latencyMs, detail: `the product answered with an error (HTTP ${response.status})` };
    }

    const payload = (await response.json()) as {
      users?: unknown;
      feedCursor?: unknown;
      enforcement?: unknown;
      roles?: unknown;
      peopleManagedBy?: unknown;
      membershipManagedBy?: unknown;
      config?: unknown;
      build?: unknown; process?: unknown; library?: unknown; month?: unknown;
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
      month: parseMonthBlock(payload.month),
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

export const ROLE_SCOPE =
  "The role does not change an existing member's role there; for someone who hasn't signed in yet, it becomes their role on first sign-in.";

/**
 * `follows` only when the product says its people are managed here; unreachable reads as `ROLE_SCOPE`, which
 * never overstates what a change does.
 */
export async function roleScope(app: AppId): Promise<{ follows: boolean; text: string }> {
  if (!(app in DISPLAY_NAME)) return { follows: false, text: ROLE_SCOPE };
  return roleScopeOf(await readAppMirror(app as MirroredApp));
}

export function roleScopeOf(mirror: AppMirror): { follows: boolean; text: string } {
  if (mirror.peopleManagedBy !== "admin") return { follows: false, text: ROLE_SCOPE };
  return {
    follows: true,
    text: `${DISPLAY_NAME[mirror.app as MirroredApp]} follows this role: a change here applies within a few minutes, or at once when they next sign in.`,
  };
}

/** Anything but an object of strings is "unknown", never an empty roster. */
function parseRoles(value: unknown): Record<string, string> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value).filter(
    (pair): pair is [string, string] => typeof pair[1] === "string",
  );
  return Object.fromEntries(entries);
}
