/**
 * The access feed's poller, cache and decision. Nothing here reads `process.env`: a product passes its config,
 * mode and store.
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
import type { AppId, RevocationReason } from "./events.ts";
import type { AccessFoldMemory } from "./access-fold.ts";
import { personLink } from "../suite/to-admin-messages.ts";
import { tellAdmin } from "../suite/to-admin.ts";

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
  /** Keeps the last fold across a restart, read only until this process has one of its own (`access-fold.ts`). */
  memory?: AccessFoldMemory;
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
  /** What `memory` held when this process first asked, until a poll answers. */
  remembered: AccessChangeState | null;
  /** Which fold `memory` holds, so a poll that folded nothing writes nothing. */
  kept: string | null;
  /**
   * The fold was begun from nothing and has not reached the feed's end. Until then, whoever it does not name may
   * simply come later, so it counts as no facts.
   */
  partial: boolean;
  /** How many polls Admin has answered, and whether the last of them reached the feed's end (`removals`). */
  reads: number;
  whole: boolean;
  /** The last answer's `switchOffAfter`: null until Admin has sent one, and again when an answer has none. */
  switchOffAfter: string | null;
}

export interface AccessRuntime {
  configured(): boolean;
  /** `off` when unconfigured, otherwise the product's mode reader. */
  enforcementMode(): EnforcementMode;
  /** Poll if stale, single-flight. */
  refreshIfStale(): Promise<void>;
  /**
   * Poll now, for a caller that has just changed what the feed holds: until a re-emitted grant is folded, a person's
   * first requests are refused `no_grant`. Never satisfied by a poll sent before the call. Never throws: a failure
   * logs and leaves the fold as it was.
   */
  refreshNow(): Promise<void>;
  decideAccess(externalUserId: string): Promise<AccessDecision>;
  /**
   * Console roles for LIVE grants. Display only, never authorization: each product enforces its own `users.role`.
   * Empty when unwired or `off`.
   */
  grantedRoles(): Promise<Map<string, string>>;
  /** As `grantedRoles`, with when each live grant was given. */
  liveGrants(): Promise<Map<string, { role: string; grantedAt: string }>>;
  /**
   * The people Admin removed from this product by an act on that person (`REMOVAL_REASONS`), keyed by this product's
   * user id. Only while the LAST thing the feed says of them is that removal.
   * Null unless read from Admin just now, to the feed's end, under `enforce`: a failed poll, a half-read history and
   * the fold kept across a restart (which may be older than a grant given back) all answer null. Null changes
   * nobody.
   * Only a removal written after Admin's `switchOffAfter` mark counts; an Admin that sends no mark answers null.
   */
  removals(): Promise<Map<string, AccessRemoval> | null>;
  /** This process's fold position (reads the cache, not an injected store). */
  cursor(): string;
  /** Time of this process's last successful poll, including an empty page. Never starts a poll. */
  lastSuccessfulPoll(): Date | null;
  /**
   * Best-effort: a console outage must never block sign-in. An accepted report is followed by `refreshNow`.
   * `provider` is who authenticated `subject` (Google's `sub`, or Entra's `oid` as `entra`); Google when left out.
   */
  reportIdentityLink(subject: string, externalUserId: string, provider?: LinkProvider): Promise<void>;
}

export interface AccessRemoval {
  reason: RevocationReason;
  revokedAt: string;
}

/**
 * An Owner's (or the directory's) act on one person. The others end access at the door but deactivate nobody: a
 * product switched off for the company, or an organisation that left.
 */
export const REMOVAL_REASONS: readonly RevocationReason[] = ["identity_suspended", "identity_deleted", "grant_revoked"];

/** Which provider's subject a link report carries: Admin keys its identities by (provider, subject). */
export type LinkProvider = "google" | "entra";

const ALLOW: AccessDecision = { allow: true, wouldDeny: false, reason: null };

export function createAccessRuntime(options: AccessRuntimeOptions): AccessRuntime {
  const {
    app,
    config,
    mode,
    store: providedStore,
    memory,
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
    // A history half read is read on at once, not a minute later.
    if (!cache.partial && now() - cache.polledAt < refreshIntervalMs) return;
    if (cache.inFlight) return cache.inFlight;
    return poll(cfg);
  }

  async function refreshNow(): Promise<void> {
    try {
      const cfg = config();
      // `off` never reads the fold, and promises no network.
      if (!cfg || mode() === "off") return;
      // One in flight may have been sent before the change: let it land, then ask again. One started after this call
      // began will see the change, so it is joined.
      if (cache.inFlight) await cache.inFlight.catch(() => {});
      await (cache.inFlight ?? poll(cfg));
    } catch (error) {
      logger.warn(`[access] refresh failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Single-flight: callers check `cache.inFlight` first. */
  function poll(cfg: AccessFeedConfig): Promise<void> {
    cache.inFlight = (async () => {
      const fromNothing = (await folded()).cursor === REVOCATION_CURSOR_START;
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
        cache.reads = (cache.reads ?? 0) + 1;
        cache.whole = result.caughtUp;
        cache.switchOffAfter = result.switchOffAfter;
        cache.partial = !result.caughtUp && (cache.partial || fromNothing);
        if (result.applied > 0) {
          logger.info(`[access] folded ${result.applied} change(s), cursor ${result.state.cursor}`);
        }
        if (result.caughtUp) await keep(cfg.origin, result.state);
      } else {
        logger.warn(`[access] feed poll failed: ${result.error}`);
      }
    })().finally(() => {
      cache.inFlight = null;
    });

    return cache.inFlight;
  }

  /** Best effort: a fold that cannot be written down is still this process's fold, and the next poll tries again. */
  async function keep(origin: string, state: AccessChangeState): Promise<void> {
    const which = `${origin} ${state.cursor} ${state.entries.length}`;
    if (!memory || cache.kept === which || state.cursor === REVOCATION_CURSOR_START) return;
    try {
      await memory.save(origin, state);
      cache.kept = which;
      cache.remembered = null;
    } catch (error) {
      logger.warn(`[access] could not keep the fold: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Before this process has the whole feed: whether what is kept says this person was removed. Only a removal
   * counts; someone it does not name is allowed, as with no facts.
   */
  async function removedBefore(externalUserId: string): Promise<AccessDecision | null> {
    const origin = config()?.origin;
    if (!origin) return null;
    try {
      cache.remembered ??= (await memory?.load(origin)) ?? null;
    } catch (error) {
      logger.warn(`[access] could not read the kept fold: ${error instanceof Error ? error.message : String(error)}`);
    }
    const decision = evaluateAccess({
      grant: grantFromAccess(appAccess(cache.remembered ?? (await folded())).get(externalUserId), app),
      mode: enforcementMode(),
      now: new Date(now()),
      app,
    });
    return decision.reason === "grant_revoked" || decision.reason === "grant_expired" ? decision : null;
  }

  async function decideAccess(externalUserId: string): Promise<AccessDecision> {
    // Unwired and `off` short-circuit before any network.
    const active = enforcementMode();
    if (active === "off") return ALLOW;

    await refreshIfStale();

    const state = await folded();

    // Read off the durable cursor, not a process flag: a flag would free-pass revoked users after every deploy.
    const haveFacts = state.cursor !== REVOCATION_CURSOR_START && !cache.partial;

    if (!haveFacts) {
      const removed = await removedBefore(externalUserId);
      if (removed) return removed;
    }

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

  async function removals(): Promise<Map<string, AccessRemoval> | null> {
    const cfg = config();
    if (!cfg || enforcementMode() !== "enforce") return null;
    const before = cache.reads;
    // As `refreshNow`: a poll sent before this call may predate a grant given back.
    if (cache.inFlight) await cache.inFlight.catch(() => {});
    try {
      await (cache.inFlight ?? poll(cfg));
    } catch (error) {
      logger.warn(`[access] refresh failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
    if (cache.reads === before || !cache.whole || cache.partial) return null;
    const after = cache.switchOffAfter;
    if (!after) return null;
    const state = await folded();
    if (state.cursor === REVOCATION_CURSOR_START) return null;

    const out = new Map<string, AccessRemoval>();
    for (const [externalUserId, access] of appAccess(state)) {
      if (access.status !== "revoked" || !access.reason || !access.revokedAt || !REMOVAL_REASONS.includes(access.reason)) continue;
      if (!(access.cursor > after)) continue;
      out.set(externalUserId, { reason: access.reason, revokedAt: access.revokedAt });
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
      // Short: this is on the login path.
      const signal = AbortSignal.timeout(2000);
      const call = { app, origin: cfg.origin, secret: cfg.secret, signal, now: () => new Date(now()), fetchImpl: doFetch };
      const response = await tellAdmin(personLink, { provider, subject, externalUserId }, call, () => doFetch(`${cfg.origin.replace(/\/+$/, "")}/api/apps/link`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [TIMESTAMP_HEADER]: timestamp,
          // Signed over the exact bytes sent; re-serializing reorders keys.
          [SIGNATURE_HEADER]: signBody(signedBodyPayload(timestamp, body), cfg.secret),
        },
        body,
        cache: "no-store",
        signal,
      }));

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
    removals,
    cursor: () => cache.state.cursor,
    lastSuccessfulPoll: () => cache.polledAt ? new Date(cache.polledAt) : null,
    reportIdentityLink,
  };
}

/** Keyed so two runtimes in one process never fold into the same state. */
function resolveCache(globalKey: string | undefined): RuntimeCache {
  const fresh = (): RuntimeCache => ({
    state: emptyAccessChangeState(),
    polledAt: 0,
    inFlight: null,
    remembered: null,
    kept: null,
    partial: false,
    reads: 0,
    whole: false,
    switchOffAfter: null,
  });
  if (!globalKey) return fresh();

  const bag = globalThis as unknown as { __codefoxAccess?: Record<string, RuntimeCache> };
  bag.__codefoxAccess ??= {};
  return (bag.__codefoxAccess[globalKey] ??= fresh());
}

export { memoryFeedStore, type AccessFeedStore, type AccessDecision, type EnforcementMode };

/** The feed's variables (`accessFeedShape` in `../env/index.ts`). */
export interface ProductFeedEnv {
  CODEFOX_AUTH_ORIGIN?: string | undefined;
  CODEFOX_AUTH_FEED_SECRET?: string | undefined;
  ACCESS_ENFORCEMENT?: string | undefined;
}

/**
 * Off unless both halves of the console integration are set. Anything but the exact words `off` and `enforce` is
 * `shadow`: a misspelt value must not start denying people. Roll to `enforce` only once shadow logs show zero
 * `no_grant` lines for active users.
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
    removals: () => runtime.removals(),
    reportLink: (subject: string, externalUserId: string, provider?: LinkProvider) =>
      runtime.reportIdentityLink(subject, externalUserId, provider),
  };
}
