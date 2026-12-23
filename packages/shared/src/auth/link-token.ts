/**
 * Hashed single-use links. The table and the claim (one conditional UPDATE, or a `for update` read) stay in the
 * product. A new link takes the closest existing lifetime below rather than a new number.
 */

import { newToken, sha256Hex } from "./tokens.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Milliseconds. The differences are deliberate: do not tidy them away. */
export const LINK_TTL_MS = {
  /** Corsac's emailed password reset. */
  corsacPasswordReset: 1 * HOUR_MS,
  /** Culpeo's emailed password reset, for a password account. */
  culpeoPasswordReset: 1 * HOUR_MS,
  /** Must match Arctic's `lib/password-reset-link.mjs`, which must stay plain JS. */
  arcticPasswordReset: 24 * HOUR_MS,
  /** Library's set-your-password link. */
  libraryPasswordLink: 72 * HOUR_MS,
  /** Corsac's emailed invitation. */
  corsacInvite: 7 * DAY_MS,
  /** Cape's invitation link. */
  capeInvite: 7 * DAY_MS,
  /** Codefox Admin's invitation. */
  adminInvite: 7 * DAY_MS,
  /** Fennec's partner-portal invitation. */
  fennecPortalInvite: 7 * DAY_MS,
  /** Fennec's member invitation. */
  fennecInvite: 14 * DAY_MS,
  /** Arctic's member invitation. */
  arcticInvite: 14 * DAY_MS,
} as const satisfies Record<string, number>;

export type LinkKind = keyof typeof LINK_TTL_MS;

export function linkTtlDays(kind: LinkKind): number {
  return LINK_TTL_MS[kind] / DAY_MS;
}

/** What is stored: SHA-256, hex. Never the token itself. */
export function linkTokenDigest(raw: string): string {
  return sha256Hex(raw);
}

export interface IssuedLink {
  /** Shown or emailed once, never stored. */
  token: string;
  /** What the product's row stores. */
  digest: string;
  expiresAt: Date;
}

export function issueLinkToken(ttlMs: number, now: Date = new Date()): IssuedLink {
  const token = newToken();
  return { token, digest: linkTokenDigest(token), expiresAt: new Date(now.getTime() + ttlMs) };
}

