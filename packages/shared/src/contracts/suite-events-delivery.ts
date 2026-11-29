/**
 * One delivery attempt of a suite event to a subscriber's URL: the SSRF guard, the signed
 * POST and the retry schedule. Admin's router calls it; it is here so the attack tests
 * (a private address, a redirect, a rebinding host) sit beside the other outbound ones.
 *
 * The guard and the connection share ONE resolution (`resolveOutboundAddresses` then
 * `pinnedPost`), exactly as Corsac's webhooks do: fetch() would look the host up a second
 * time and reopen the rebinding window the guard exists to close. Redirects are never followed.
 */

import {
  OutboundBlockedError,
  pinnedPost,
  resolveOutboundAddresses,
  type LookupFn,
  type PrivateTargets,
} from "../net/outbound.ts";
import { judgeStatus } from "../net/signature-profile.ts";
import { retryAfterOf, retryDelayMs, type RetryPolicy } from "../jobs/retry.ts";
import { signEventDelivery, type SuiteEvent } from "./suite-events.ts";

export const EVENT_DELIVERY_TIMEOUT_MS = 10_000;

/** 30 s, 2 min, 8 min, 32 min, then an hour: eight attempts is a little over a day of trying. */
export const EVENT_DELIVERY_RETRY: RetryPolicy = {
  baseMs: 30_000,
  factor: 4,
  capMs: 60 * 60_000,
  jitter: 0.2,
  honourRetryAfter: true,
  maxAttempts: 8,
};

export interface EventDeliveryResult {
  ok: boolean;
  /** The subscriber's status; `null` when no request was made or none was answered. */
  status: number | null;
  /** A short reason, never the response body (a subscriber's page is not ours to store). */
  error: string | null;
  /** The subscriber's Retry-After in ms, if it sent one. */
  retryAfterMs: number;
  /** A refusal by the guard will not get better with time. */
  permanent: boolean;
}

export async function deliverSuiteEvent(args: {
  url: string;
  secret: string;
  event: SuiteEvent;
  /** Test seam: resolve names without DNS. */
  lookup?: LookupFn;
  /** Test seam: allow loopback so a local receiver can be the subscriber. */
  allowPrivate?: boolean;
  /**
   * The operator's private hosts and ranges (`SUITE_EVENTS_PRIVATE_TARGETS`, parsed by `parsePrivateTargets`).
   * Off unless given. Only what the list names is let through, plain http included; link-local and
   * cloud metadata addresses are refused whatever it says.
   */
  privateTargets?: PrivateTargets;
  now?: Date;
}): Promise<EventDeliveryResult> {
  const body = JSON.stringify(args.event);
  let addresses;
  try {
    addresses = await resolveOutboundAddresses(args.url, {
      subject: "event subscription URL",
      requireHttps: !args.allowPrivate,
      requireDefaultPort: false,
      lookup: args.lookup,
      allowPrivate: args.allowPrivate,
      privateTargets: args.privateTargets,
    });
  } catch (error) {
    const permanent = error instanceof OutboundBlockedError;
    return {
      ok: false,
      status: null,
      error: error instanceof Error ? error.message.slice(0, 200) : "resolve failed",
      retryAfterMs: 0,
      permanent,
    };
  }
  const first = addresses[0];
  if (!first) {
    return { ok: false, status: null, error: "no address", retryAfterMs: 0, permanent: false };
  }

  try {
    const res = await pinnedPost({
      url: new URL(args.url),
      address: first.address,
      headers: signEventDelivery({ rawBody: body, secret: args.secret, event: args.event, now: args.now }),
      body,
      timeoutMs: EVENT_DELIVERY_TIMEOUT_MS,
      timeoutLabel: "event delivery",
    });
    const ok = judgeStatus(res.status).ok;
    return {
      ok,
      status: res.status,
      error: ok ? null : `HTTP ${res.status}`,
      retryAfterMs: retryAfterOf(Number(res.headers["retry-after"]) * 1000),
      // A 4xx other than 408/425/429 says the subscriber refuses it; retrying for a day will not change that.
      permanent: judgeStatus(res.status).permanent,
    };
  } catch (error) {
    return {
      ok: false,
      status: null,
      error: error instanceof Error ? error.message.slice(0, 200) : "request failed",
      retryAfterMs: 0,
      permanent: false,
    };
  }
}

/** Milliseconds to wait after failure `attempt` (1-based), or `null` when the attempts are spent. */
export function nextEventDeliveryDelayMs(attempt: number, retryAfterMs = 0): number | null {
  if (attempt >= (EVENT_DELIVERY_RETRY.maxAttempts ?? 8)) return null;
  return retryDelayMs(EVENT_DELIVERY_RETRY, attempt, { retryAfterMs });
}
