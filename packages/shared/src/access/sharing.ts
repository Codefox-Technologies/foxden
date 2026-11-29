/**
 * Per-person shares and link sharing: view-only arms outside the ladder. Not a
 * fourth `Visibility` on purpose: that would fork the stored vocabulary.
 * Neither arm lets a bystanding admin into `private`.
 */

import { canView, includesEmail, type Shareable, type Viewer, type Visibility } from "./visibility.ts";

export { includesEmail } from "./visibility.ts";

/** A reader, never a counterparty; may be an outsider with no org role. */
export interface ShareGrant {
  email: string;
}

/** `expiresAt` is epoch ms, or null for never. */
export interface LinkGrant {
  token: string;
  expiresAt: number | null;
}

/** `expiresAt === nowMs` is already dead. Clock is passed in, never read. */
export function isLinkLive(link: LinkGrant | null | undefined, nowMs: number): boolean {
  if (!link || !link.token) return false;
  return link.expiresAt == null || link.expiresAt > nowMs;
}

export interface ShareContext {
  /** Readers — distinct from `Shareable.participantEmails` (counterparties). */
  sharedEmails?: readonly string[] | null;
  /** Only set once the route has matched a real token — the link arm ignores the viewer. */
  link?: LinkGrant | null;
  nowMs: number;
}

/** `canView` widened by shares and live links. View only; management stays owner-gated. */
export function canViewWithGrants(
  item: Shareable,
  viewer: Viewer,
  ctx: ShareContext,
  legacyFallback: Visibility = "org",
): boolean {
  if (canView(item, viewer, legacyFallback)) return true;
  if (includesEmail(ctx.sharedEmails, viewer.email)) return true;
  return isLinkLive(ctx.link, ctx.nowMs);
}
