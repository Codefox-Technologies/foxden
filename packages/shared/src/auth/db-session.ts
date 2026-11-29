/**
 * The suite's browser session, minus the table: an opaque random token in the
 * cookie, only its SHA-256 at rest, a server-side expiry that is the sole
 * validity authority, and rolling renewal so an active person is never signed
 * out mid-week.
 *
 * Corsac, Pampas and Culpeo each wrote this — the same token shape, the same
 * digest, the same renewal arithmetic — and differed only in constants nobody
 * had chosen on purpose. The table, the join to the user and the "is this
 * account switched off" predicate stay in the product (`AGENTS.md`: ports, never
 * tables); the decisions are here.
 *
 * Fennec and Admin key the digest with an HMAC purpose key instead of a bare
 * SHA-256. That is strictly stronger (a leaked table is not a lookup table for
 * a leaked cookie jar) and moving them would sign every live user out, so they
 * keep it; what they share with this module is the shape, not the digest.
 */

import { newToken, sha256Hex } from "./tokens.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Default lifetime of a staff session. */
export const SESSION_TTL_MS = 30 * DAY_MS;
/** Renew when less than this remains, so an active session never lapses. */
export const SESSION_RENEW_BELOW_MS = 15 * DAY_MS;

export interface SessionPolicy {
  ttlMs: number;
  /** `0` disables rolling renewal: the session dies at `ttlMs` regardless. */
  renewBelowMs: number;
}

export const DEFAULT_SESSION_POLICY: SessionPolicy = {
  ttlMs: SESSION_TTL_MS,
  renewBelowMs: SESSION_RENEW_BELOW_MS,
};

/** The cookie value. The prefix makes a leaked token greppable in logs and secret scanners. */
export function newSessionToken(prefix = "ses_"): string {
  return `${prefix}${newToken()}`;
}

/** What is stored for a token — never the token itself. */
export function sessionDigest(token: string): string {
  return sha256Hex(token);
}

export function sessionExpiry(now: Date = new Date(), policy: SessionPolicy = DEFAULT_SESSION_POLICY): Date {
  return new Date(now.getTime() + policy.ttlMs);
}

/**
 * The new expiry when a live session should roll forward, or `null` when it
 * should be left alone. A caller writes the returned date back to its row.
 */
export function renewedExpiry(
  expiresAt: Date,
  now: Date = new Date(),
  policy: SessionPolicy = DEFAULT_SESSION_POLICY,
): Date | null {
  if (policy.renewBelowMs <= 0) return null;
  if (expiresAt.getTime() - now.getTime() >= policy.renewBelowMs) return null;
  return sessionExpiry(now, policy);
}
