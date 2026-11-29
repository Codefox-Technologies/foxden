/**
 * The access-feed runtime: poller, cache and decision, shared so the rule lives once.
 * Nothing here reads `process.env` (rule 3): a product passes its config, mode and store.
 */

import {
  createAccessFeedClient,
  grantFromAccess,
  projectAppAccess,
  memoryFeedStore,
  TIMESTAMP_HEADER,
  type AccessFeedStore,
} from "./feed-client.ts";
import {
  emptyAccessChangeState,
  REVOCATION_CURSOR_START,
  type AccessChangeState,
} from "./revocations.ts";
import { signBody, signedBodyPayload, SIGNATURE_HEADER } from "./hmac.ts";
import { evaluateAccess, type AccessDecision, type EnforcementMode } from "../auth/grants.ts";
import type { AppId } from "./events.ts";

/** Worst-case revocation latency. Urgent revocations go through console suspension + webhook. */
export const ACCESS_REFRESH_INTERVAL_MS = 60_000;

/** `null` when the console isn't wired. */
export interface AccessFeedConfig {
  origin: string;
  secret: string;
}

export interface AccessRuntimeOptions {
  app: AppId;
  /** Read per call: an unwired app must stay network-free and permissive. */
  config: () => AccessFeedConfig | null;
  /** Read per decision. Callers must default to `shadow`, never `enforce`. */
  mode: () => EnforcementMode;
  /** Defaults to a per-process store; both projections read through it. */
  store?: AccessFeedStore;
  /** Pins the cache to `globalThis` so dev hot reload doesn't re-read the feed. */
  globalKey?: string;
  refreshIntervalMs?: number;
  logger?: Pick<Console, "info" | "warn">;
  now?: () => number;
  fetchImpl?: typeof fetch;
}

interface RuntimeCache {
  state: AccessChangeState;
  polledAt: number;
  inFlight: Promise<void> | null;
}

export interface AccessRuntime {
  configured(): boolean;
  /** `off` when unconfigured, otherwise the product's mode reader. */
  enforcementMode(): EnforcementMode;
  /** Poll if stale, single-flight. */
  refreshIfStale(): Promise<void>;
  /**
   * Poll now, whatever the clock says: for a caller that has just changed what the feed holds. After a link report
   * Admin has re-emitted the person's grant against their new user id, and until it is folded their first requests
   * are refused `no_grant`. Never satisfied by a poll sent before the call, which could predate the change.
   * Never throws: a failure only logs and leaves the fold as it was, as a failed poll always has.
   */
  refreshNow(): Promise<void>;
  decideAccess(externalUserId: string): Promise<AccessDecision>;
  /**
   * Console roles for LIVE grants — display only, never authorization; each product enforces its own `users.role`.
   * Revoked/expired grants are absent. Empty when unwired or `off`.
   */
  grantedRoles(): Promise<Map<string, string>>;
  /** As `grantedRoles`, with when each live grant was given. */
  liveGrants(): Promise<Map<string, { role: string; grantedAt: string }>>;
  /** This process's fold position (reads the cache, not an injected store). */
  cursor(): string;
  /**
   * Best-effort: a console outage must never block sign-in; failures only log. An accepted report is followed by
   * `refreshNow`, so the decision after it sees the grant Admin re-emitted for this user. `provider` is the identity
   * provider that authenticated `subject` (Google's `sub`, or Entra's `oid` as `entra`); Google when left out.
   */
  reportIdentityLink(subject: string, externalUserId: string, provider?: LinkProvider): Promise<void>;
}

/** Which provider's subject a link report carries: Admin keys its identities by (provider, subject). */
export type LinkProvider = "google" | "entra";

const ALLOW: AccessDecision = { allow: true, wouldDeny: false, reason: null };

export function createAccessRuntime(options: AccessRuntimeOptions): AccessRuntime {
  const {
    app,
    config,
    mode,
    store: providedStore,
    globalKey,
    refreshIntervalMs = ACCESS_REFRESH_INTERVAL_MS,
    logger = console,
    now = () => Date.now(),
    fetchImpl,
  } = options;

  const cache = resolveCache(globalKey);

  const store: AccessFeedStore = providedStore ?? {
    async load() {
      return cache.state;
    },
    async save(next) {
      cache.state = next;
    },
  };

  /** A store may return null on cold start; fall back to the (possibly empty) cache. */
  async function folded(): Promise<AccessChangeState> {
    return (await store.load()) ?? cache.state;
  }

  function configured(): boolean {
    return config() !== null;
  }

  function enforcementMode(): EnforcementMode {
    return configured() ? mode() : "off";
  }

  /** Memoised on the state object, which only changes when a poll folds something. */
  let projection: { state: AccessChangeState; access: ReturnType<typeof projectAppAccess> } | null =
    null;
  function appAccess(state: AccessChangeState): ReturnType<typeof projectAppAccess> {
    if (projection?.state !== state) projection = { state, access: projectAppAccess(state, app) };
    return projection.access;
  }

  async function refreshIfStale(): Promise<void> {
    const cfg = config();
    if (!cfg) return;
    if (now() - cache.polledAt < refreshIntervalMs) return;
    if (cache.inFlight) return cache.inFlight;
    return poll(cfg);
  }

  async function refreshNow(): Promise<void> {
    try {
      const cfg = config();
      // `off` never reads the fold, and promises no network.
      if (!cfg || mode() === "off") return;
      // One in flight may have been sent before the change: let it land, then ask again. One started after this
      // call began (by anybody) will see the change, so it is joined rather than doubled.
      if (cache.inFlight) await cache.inFlight.catch(() => {});
      await (cache.inFlight ?? poll(cfg));
    } catch (error) {
      logger.warn(`[access] refresh failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Single-flight: callers check `cache.inFlight` first. */
  function poll(cfg: AccessFeedConfig): Promise<void> {
    cache.inFlight = (async () => {
      const result = await createAccessFeedClient({
        baseUrl: cfg.origin,
        secret: cfg.secret,
        app,
        store,
        ...(fetchImpl ? { fetchImpl } : {}),
      }).poll();

      if (result.ok) {
        // Only a successful poll advances the clock, or failures suppress retries for an interval.
        cache.polledAt = now();
        if (result.applied > 0) {
          logger.info(`[access] folded ${result.applied} change(s), cursor ${result.state.cursor}`);
        }
      } else {
        logger.warn(`[access] feed poll failed: ${result.error}`);
      }
    })().finally(() => {
      cache.inFlight = null;
    });

    return cache.inFlight;
  }

  async function decideAccess(externalUserId: string): Promise<AccessDecision> {
    // Unwired and `off` short-circuit before any network.
    const active = enforcementMode();
    if (active === "off") return ALLOW;

    await refreshIfStale();

    const state = await folded();

    // Read off the durable cursor, not a process flag: a flag would free-pass revoked users after every deploy.
    const haveFacts = state.cursor !== REVOCATION_CURSOR_START;

    if (!haveFacts && active === "enforce") {
      logger.warn(
        `[access] enforce requested but no feed facts have been folded — allowing ${externalUserId}`,
      );
    }

    const access = appAccess(state).get(externalUserId);
    return evaluateAccess({
      grant: grantFromAccess(access, app),
      mode: active,
      now: new Date(now()),
      app,
      haveFacts,
    });
  }

  async function liveGrants(): Promise<Map<string, { role: string; grantedAt: string }>> {
    if (enforcementMode() === "off") return new Map();
    await refreshIfStale();

    const out = new Map<string, { role: string; grantedAt: string }>();
    for (const [externalUserId, access] of appAccess(await folded())) {
      if (access.status !== "granted" || !access.role) continue;
      // Must match `decideAccess`, which denies on this same field.
      if (access.expiresAt !== null && !(now() < Date.parse(access.expiresAt))) continue;
      out.set(externalUserId, { role: access.role, grantedAt: access.grantedAt ?? new Date(0).toISOString() });
    }
    return out;
  }

  async function grantedRoles(): Promise<Map<string, string>> {
    return new Map([...(await liveGrants())].map(([id, grant]) => [id, grant.role]));
  }

  async function reportIdentityLink(subject: string, externalUserId: string, provider: LinkProvider = "google"): Promise<void> {
    const cfg = config();
    if (!cfg || !subject || !externalUserId) return;

    const body = JSON.stringify({ app, provider, subject, externalUserId });
    const timestamp = Math.floor(now() / 1000).toString();
    const doFetch = fetchImpl ?? fetch;

    try {
      const response = await doFetch(`${cfg.origin.replace(/\/+$/, "")}/api/apps/link`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [TIMESTAMP_HEADER]: timestamp,
          // Signed over the exact bytes sent; re-serializing reorders keys.
          [SIGNATURE_HEADER]: signBody(signedBodyPayload(timestamp, body), cfg.secret),
        },
        body,
        cache: "no-store",
        // Short: this is on the login path.
        signal: AbortSignal.timeout(2000),
      });

      // 404 = `unknown_subject`, expected and not worth a warning.
      if (!response.ok && response.status !== 404) {
        logger.warn(`[access] link report returned ${response.status}`);
      }
      if (!response.ok) return;
    } catch (error) {
      logger.warn(
        `[access] link report failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    // Admin re-emitted any live grant against `externalUserId` before answering; the caller decides next.
    await refreshNow();
  }

  return {
    configured,
    enforcementMode,
    refreshIfStale,
    refreshNow,
    decideAccess,
    grantedRoles,
    liveGrants,
    cursor: () => cache.state.cursor,
    reportIdentityLink,
  };
}

/** Keyed so two runtimes in one process never fold into the same state. */
function resolveCache(globalKey: string | undefined): RuntimeCache {
  const fresh = (): RuntimeCache => ({
    state: emptyAccessChangeState(),
    polledAt: 0,
    inFlight: null,
  });
  if (!globalKey) return fresh();

  const bag = globalThis as unknown as { __codefoxAccess?: Record<string, RuntimeCache> };
  bag.__codefoxAccess ??= {};
  return (bag.__codefoxAccess[globalKey] ??= fresh());
}

export { memoryFeedStore, type AccessFeedStore, type AccessDecision, type EnforcementMode };

/** The three variables every product reads for the feed (`accessFeedShape` in `../env/index.ts`). */
export interface ProductFeedEnv {
  CODEFOX_AUTH_ORIGIN?: string | undefined;
  CODEFOX_AUTH_FEED_SECRET?: string | undefined;
  ACCESS_ENFORCEMENT?: string | undefined;
}

/**
 * A product's whole consumer of the access feed, from its env reader: what each product's `feed.ts` used to spell
 * out by hand, with the same names its callers import. Both halves of the console integration, or the feature is
 * simply not on. Anything but the exact words `off` and `enforce` is `shadow`, never `enforce`: a misspelt or
 * half-written value must not start denying people. Roll to `enforce` only once shadow logs show zero `no_grant`
 * lines for active users (Fennec's 2026-08-03 whole-team lockout).
 */
export function productAccessFeed(
  app: AppId,
  env: () => ProductFeedEnv,
  options: Omit<AccessRuntimeOptions, "app" | "config" | "mode"> = {},
) {
  const runtime = createAccessRuntime({
    app,
    config: () => {
      const { CODEFOX_AUTH_ORIGIN: origin, CODEFOX_AUTH_FEED_SECRET: secret } = env();
      return origin && secret ? { origin, secret } : null;
    },
    mode: () => {
      const raw = env().ACCESS_ENFORCEMENT;
      return raw === "off" || raw === "enforce" ? raw : "shadow";
    },
    // Survives Next's dev-mode hot reloads without re-reading the feed each edit.
    globalKey: app,
    ...options,
  });
  return {
    runtime,
    accessFeedConfigured: () => runtime.configured(),
    enforcementMode: () => runtime.enforcementMode(),
    decideAccess: (userId: string) => runtime.decideAccess(userId),
    accessCursor: () => runtime.cursor(),
    refreshAccessNow: () => runtime.refreshNow(),
    grantedRoles: () => runtime.grantedRoles(),
    liveGrants: () => runtime.liveGrants(),
    reportLink: (subject: string, externalUserId: string, provider?: LinkProvider) =>
      runtime.reportIdentityLink(subject, externalUserId, provider),
  };
}
