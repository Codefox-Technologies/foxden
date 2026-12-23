/**
 * An opaque random token in the cookie, only its SHA-256 at rest, and a server-side expiry as the sole validity
 * authority.
 * Fennec and Admin key the digest with an HMAC instead, which is stronger. Moving either way would sign every live
 * user out.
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

/** `null` when the session should be left alone. The caller writes the date back to its row. */
export function renewedExpiry(
  expiresAt: Date,
  now: Date = new Date(),
  policy: SessionPolicy = DEFAULT_SESSION_POLICY,
): Date | null {
  if (policy.renewBelowMs <= 0) return null;
  if (expiresAt.getTime() - now.getTime() >= policy.renewBelowMs) return null;
  return sessionExpiry(now, policy);
}
