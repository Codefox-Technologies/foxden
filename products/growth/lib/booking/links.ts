import { BOOKING_REF_PARAM } from "@codefox/shared/contracts/growth-arctic.ts";
import { publicBase } from "@/lib/campaigns/tokens";
import { linkTokens } from "@/lib/links/secrets";

/**
 * A booking link Growth gives out in an email or on a page: an address of this server, `/book/<token>`, so it keeps
 * working when the member changes their page in Arctic.
 * - In an email: `/book/<campaign>.<contact>.<member>.<signature>`; the signature covers all three. A journey's email
 * names its carrier campaign.
 * - On a page: `/book/<page>.<block>`, unsigned: the route reads whose page it is from the published block, so the
 * address can send nobody anywhere a person did not choose.
 * - The reference Arctic keeps and says back: `<campaign or page>.<contact or 0>.<signature>`, inside
 * `BOOKING_REF_SHAPE`.
 * The signed messages are wire formats: changing a namespace or the order of the parts stops every link already sent.
 */

const links = linkTokens("growth-book");
const refs = linkTokens("growth-book-ref");

const ID = /^[a-z]{3}_[A-Za-z0-9]{8,40}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;
const BLOCK = /^[a-z0-9]{4,24}$/;
/** The contact's place in a reference from a page: nobody is known there. */
const NOBODY = "0";

export interface EmailBookParts {
  campaignId: string;
  contactId: string;
  memberId: string;
}
export interface PageBookParts {
  pageId: string;
  blockId: string;
}

export function emailBookUrl(p: EmailBookParts, baseUrl?: string): string {
  return `${publicBase(baseUrl)}/book/${p.campaignId}.${p.contactId}.${p.memberId}.${links.mint([p.campaignId, p.contactId, p.memberId])}`;
}

/** Null when it is not one of ours. */
export function readBookToken(token: string): ({ from: "email" } & EmailBookParts) | ({ from: "page" } & PageBookParts) | null {
  const parts = token.split(".");
  if (parts.length === 2) {
    const [pageId, blockId] = parts as [string, string];
    return pageId.startsWith("pag_") && ID.test(pageId) && BLOCK.test(blockId) ? { from: "page", pageId, blockId } : null;
  }
  if (parts.length !== 4) return null;
  const [campaignId, contactId, memberId, signature] = parts as [string, string, string, string];
  if (!ID.test(campaignId) || !ID.test(contactId) || !ID.test(memberId) || !SIGNATURE.test(signature)) return null;
  return links.verify([campaignId, contactId, memberId], signature) ? { from: "email", campaignId, contactId, memberId } : null;
}

export type BookingSource = { campaignId: string; contactId: string } | { pageId: string };

export function bookingRefOf(s: BookingSource): string {
  const [thing, who] = "pageId" in s ? [s.pageId, NOBODY] : [s.campaignId, s.contactId];
  return `${thing}.${who}.${refs.mint([thing, who])}`;
}

/** Null when this server did not sign it (forged, changed, outreach's own). */
export function readBookingSource(ref: string | null | undefined): BookingSource | null {
  if (!ref) return null;
  const parts = ref.split(".");
  if (parts.length !== 3) return null;
  const [thing, who, signature] = parts as [string, string, string];
  if (!ID.test(thing) || !(who === NOBODY || ID.test(who)) || !SIGNATURE.test(signature)) return null;
  if (!refs.verify([thing, who], signature)) return null;
  if (thing.startsWith("pag_") && who === NOBODY) return { pageId: thing };
  return thing.startsWith("cmp_") && who !== NOBODY ? { campaignId: thing, contactId: who } : null;
}

/** Any it carried is replaced. */
export function withRef(url: string, source: BookingSource): string {
  const u = new URL(url);
  u.searchParams.set(BOOKING_REF_PARAM, bookingRefOf(source));
  return u.toString();
}
