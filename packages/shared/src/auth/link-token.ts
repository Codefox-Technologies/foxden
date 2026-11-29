/**
 * Hashed single-use links: password resets, set-your-password links and
 * invitations, in every product.
 *
 * Each product wrote the same three steps (mint a raw token, store only its
 * SHA-256, accept it once while it is unexpired and unused) with its own
 * lifetime. The steps are here; the table, the claim (one conditional UPDATE,
 * or a `for update` read) and the email stay in the product.
 *
 * **The lifetimes are not decided yet**, so they are recorded here exactly as
 * each product shipped them, by name, and nothing changed on adoption. The
 * proposal for one policy is in the PR that added this file (W16):
 * a reset link an hour, a set-your-password link a day, an invitation a week.
 * Until that is ruled on, a product keeps its own constant below; a new link
 * takes the closest existing one rather than inventing a fifth number.
 */

import { newToken, sha256Hex } from "./tokens.ts";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Every hashed single-use link lifetime in the suite, as shipped.
 * Milliseconds. The differences are the record, not a mistake to tidy away.
 */
export const LINK_TTL_MS = {
  /** Corsac's emailed password reset (`lib/auth/reset.ts`). */
  corsacPasswordReset: 1 * HOUR_MS,
  /** Culpeo's emailed password reset, for a password account (`lib/auth/reset.ts`). */
  culpeoPasswordReset: 1 * HOUR_MS,
  /** Arctic's People-page and CLI reset link (`lib/password-reset-link.mjs`, which must stay plain JS: its test pins it to this). */
  arcticPasswordReset: 24 * HOUR_MS,
  /** Library's set-your-password link (`lib/people/people.ts`). */
  libraryPasswordLink: 72 * HOUR_MS,
  /** Corsac's emailed invitation (`lib/auth/invite.ts`). */
  corsacInvite: 7 * DAY_MS,
  /** Cape's invitation link (`lib/admin/users.ts`). */
  capeInvite: 7 * DAY_MS,
  /** Codefox Admin's invitation (`modules/invitations/service.ts`). */
  adminInvite: 7 * DAY_MS,
  /** Fennec's partner-portal invitation (`modules/portal/invite.ts`). */
  fennecPortalInvite: 7 * DAY_MS,
  /** Fennec's member invitation (`modules/auth/members.ts`). */
  fennecInvite: 14 * DAY_MS,
  /** Arctic's member invitation (`lib/members.ts`). */
  arcticInvite: 14 * DAY_MS,
} as const satisfies Record<string, number>;

export type LinkKind = keyof typeof LINK_TTL_MS;

/** A lifetime in whole hours or days, for a product whose column or copy speaks in those units. */
export function linkTtlHours(kind: LinkKind): number {
  return LINK_TTL_MS[kind] / HOUR_MS;
}
export function linkTtlDays(kind: LinkKind): number {
  return LINK_TTL_MS[kind] / DAY_MS;
}

/** How a raw link token is stored at rest: its SHA-256, hex. Never the token itself. */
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

/** A fresh link: the raw token, its digest, and when it stops working. */
export function issueLinkToken(ttlMs: number, now: Date = new Date()): IssuedLink {
  const token = newToken();
  return { token, digest: linkTokenDigest(token), expiresAt: new Date(now.getTime() + ttlMs) };
}

export interface LinkRow {
  expiresAt: Date | string;
  usedAt?: Date | string | null;
  revokedAt?: Date | string | null;
}

/** Live: not used, not revoked, and strictly before its expiry. A missing row is never live. */
export function isLinkLive(row: LinkRow | null | undefined, now: Date = new Date()): boolean {
  if (!row || row.usedAt || row.revokedAt) return false;
  const expires = row.expiresAt instanceof Date ? row.expiresAt.getTime() : Date.parse(row.expiresAt);
  return Number.isFinite(expires) && expires > now.getTime();
}
