/**
 * The consumer half of the access-change feed: fetch, authenticate, fold, persist.
 * The feed is the correctness mechanism (webhooks can be lost); run the poller even where
 * the webhook is wired. Data shapes and folds live in `revocations.ts`.
 */

import {
  accessChangePageSchema,
  beats,
  emptyAccessChangeState,
  mergeAccessChanges,
  type AccessChangeEntry,
  type AccessChangeState,
  type RevocationCursor,
} from "./revocations.ts";
import { signBody, SIGNATURE_HEADER } from "./hmac.ts";
import type { AppId } from "./events.ts";

export const TIMESTAMP_HEADER = "x-codefox-timestamp";

export const DEFAULT_MAX_SKEW_SECONDS = 300;

/**
 * Required: single-flight polls sit on every request path, so a hung identity service would stall
 * the whole app (auth AGENTS.md invariant 1). Same value as `ASSERTION_HTTP_TIMEOUT_MS`.
 */
export const FEED_HTTP_TIMEOUT_MS = 5_000;

/**
 * A GET has no body, so the signature covers timestamp + full path/query (else a header replays
 * against another cursor). The server must build the identical string.
 */
export function feedSigningPayload(timestamp: string, pathWithQuery: string): string {
  return `${timestamp}.${pathWithQuery}`;
}

export interface AccessFeedStore {
  /** `null` on a cold start. */
  load(): Promise<AccessChangeState | null>;
  /** Must be atomic with respect to `load`. */
  save(state: AccessChangeState): Promise<void>;
}

/** Single-process only; the whole feed is re-read on restart. */
export function memoryFeedStore(): AccessFeedStore {
  let state: AccessChangeState | null = null;
  return {
    async load() {
      return state;
    },
    async save(next) {
      state = next;
    },
  };
}

export interface AccessFeedClientOptions {
  baseUrl: string;
  /** This app's issued secret. Never the service's APP_SECRET. */
  secret: string;
  app: AppId;
  store: AccessFeedStore;
  /** Server caps at 1000. */
  pageSize?: number;
  /** Bounds a cold-start catch-up; `poll()` reports `caughtUp: false` and resumes next time. */
  maxPagesPerPoll?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export type PollResult =
  | {
      ok: true;
      state: AccessChangeState;
      applied: number;
      caughtUp: boolean;
    }
  | {
      ok: false;
      /** The last good state; a failed poll must never clear it. */
      state: AccessChangeState;
      error: string;
    };

export interface AccessFeedClient {
  poll(): Promise<PollResult>;
  current(): Promise<AccessChangeState>;
}

export function createAccessFeedClient(options: AccessFeedClientOptions): AccessFeedClient {
  const {
    baseUrl,
    secret,
    app,
    store,
    pageSize = 500,
    maxPagesPerPoll = 20,
    timeoutMs = FEED_HTTP_TIMEOUT_MS,
    fetchImpl = fetch,
    now = () => new Date(),
  } = options;

  const origin = baseUrl.replace(/\/+$/, "");

  async function current(): Promise<AccessChangeState> {
    return (await store.load()) ?? emptyAccessChangeState();
  }

  async function fetchPage(since: RevocationCursor): Promise<unknown> {
    // `kinds` must be explicit (endpoint defaults to `revoked`). Every value is percent-encoded:
    // Next normalizes a raw `,` to `%2C`, and the signed path must match what the server sees.
    const path =
      `/api/feed/access-changes?app=${encodeURIComponent(app)}` +
      `&since=${encodeURIComponent(since)}` +
      `&kinds=${encodeURIComponent("granted,revoked")}&limit=${pageSize}`;

    const timestamp = Math.floor(now().getTime() / 1000).toString();
    const response = await fetchImpl(`${origin}${path}`, {
      method: "GET",
      headers: {
        accept: "application/json",
        [TIMESTAMP_HEADER]: timestamp,
        [SIGNATURE_HEADER]: signBody(feedSigningPayload(timestamp, path), secret),
      },
      // Never cached: a cached empty page keeps a revoked user in for the TTL.
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`feed returned ${response.status}: ${body.slice(0, 300)}`);
    }
    return response.json();
  }

  return {
    current,

    async poll() {
      const before = await current();
      let state = before;
      let applied = 0;
      let caughtUp = true;

      try {
        for (let page = 0; page < maxPagesPerPoll; page++) {
          const raw = await fetchPage(state.cursor);
          const parsed = accessChangePageSchema.safeParse(raw);
          if (!parsed.success) {
            // Refuse the whole page: folding a partial page advances the cursor past lost entries.
            throw new Error(`feed page failed validation: ${parsed.error.issues[0]?.message}`);
          }

          const next = mergeAccessChanges(state, parsed.data);
          applied += parsed.data.entries.length;
          const advanced = next.cursor > state.cursor;
          state = next;

          // Short page = end; no advance = nothing newer (and guards against spinning).
          if (parsed.data.entries.length < pageSize || !advanced) break;

          if (page === maxPagesPerPoll - 1) caughtUp = false;
        }
      } catch (error) {
        return {
          ok: false,
          state: before,
          error: error instanceof Error ? error.message : String(error),
        };
      }

      if (state !== before) await store.save(state);
      return { ok: true, state, applied, caughtUp };
    },
  };
}

/** Keyed on the product's own `externalUserId` rather than the service's `identityId`. */
export interface AppAccess {
  identityId: string;
  externalUserId: string;
  status: "granted" | "revoked";
  /** `null` once revoked. */
  role: string | null;
  /** When the live grant was given; `null` once revoked. Lets an app order a grant against its own changes. */
  grantedAt: string | null;
  /** Lets an app deny on its own clock before `grant_expired` arrives. */
  expiresAt: string | null;
  cursor: RevocationCursor;
}

/**
 * Highest cursor wins, ties toward `revoked` — same rule as `projectAccess`.
 * An absent user has no fact yet and must not be read as granted.
 */
export function projectAppAccess(state: AccessChangeState, app: AppId): Map<string, AppAccess> {
  const latest = new Map<string, AccessChangeEntry>();

  for (const entry of state.entries) {
    if (entry.app !== app) continue;
    const key = entry.externalUserId;
    const seen = latest.get(key);
    if (!seen || beats(entry, seen)) latest.set(key, entry);
  }

  const out = new Map<string, AppAccess>();
  for (const [externalUserId, entry] of latest) {
    out.set(externalUserId, {
      identityId: entry.identityId,
      externalUserId,
      status: entry.kind,
      role: entry.kind === "granted" ? entry.role : null,
      grantedAt: entry.kind === "granted" ? entry.grantedAt : null,
      expiresAt: entry.kind === "granted" ? entry.expiresAt : null,
      cursor: entry.cursor,
    });
  }
  return out;
}

/** The `AppGrant` `evaluateAccess` reads. A revoked entry is a grant with `revokedAt` set, not `null`. */
export function grantFromAccess(
  access: AppAccess | undefined,
  app: AppId,
): {
  app: AppId;
  role: string;
  grantedAt: string;
  revokedAt: string | null;
  expiresAt: string | null;
} | null {
  if (!access) return null;

  // Epoch = "started long ago": the decision rests on `expiresAt` / `revokedAt`, not the start.
  const EPOCH = new Date(0).toISOString();

  return {
    app,
    // Empty rather than a fabricated role no console ever granted.
    role: access.role ?? "",
    grantedAt: EPOCH,
    revokedAt: access.status === "revoked" ? EPOCH : null,
    expiresAt: access.expiresAt,
  };
}

