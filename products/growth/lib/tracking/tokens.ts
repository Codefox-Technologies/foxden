import { linkTokens } from "@/lib/links/secrets";
import { publicBase } from "@/lib/campaigns/tokens";

/**
 * The two addresses a tracked email carries for each reader, signed under a namespace of their own, so a token of one
 * kind is never another's. Neither expires: a link in an email from years ago must still open its page.
 * - `/c/<link>.<contact>.<signature>`: it names the link, never its destination, so nothing in the request can change
 * where it goes.
 * - `/o/<campaign>.<contact>.<signature>.gif`: the open pixel of one recipient's copy.
 * The signed message is a wire format: changing a namespace or the order of the parts stops every link already sent.
 */

const clicks = linkTokens("growth-click");
const opens = linkTokens("growth-open");

const ID = /^[a-z]{3}_[A-Za-z0-9]{8,40}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;

export interface ClickParts {
  linkId: string;
  contactId: string;
}

export interface OpenParts {
  campaignId: string;
  contactId: string;
}

export const clickToken = (p: ClickParts): string => `${p.linkId}.${p.contactId}.${clicks.mint([p.linkId, p.contactId])}`;

/** Null when it is not one this server signed. */
export function readClickToken(token: string): ClickParts | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [linkId, contactId, signature] = parts as [string, string, string];
  if (!ID.test(linkId) || !ID.test(contactId) || !SIGNATURE.test(signature)) return null;
  return clicks.verify([linkId, contactId], signature) ? { linkId, contactId } : null;
}

export const openToken = (p: OpenParts): string => `${p.campaignId}.${p.contactId}.${opens.mint([p.campaignId, p.contactId])}`;

/** With or without its `.gif`; null when it is not one this server signed. */
export function readOpenToken(token: string): OpenParts | null {
  const parts = token.replace(/\.gif$/i, "").split(".");
  if (parts.length !== 3) return null;
  const [campaignId, contactId, signature] = parts as [string, string, string];
  if (!ID.test(campaignId) || !ID.test(contactId) || !SIGNATURE.test(signature)) return null;
  return opens.verify([campaignId, contactId], signature) ? { campaignId, contactId } : null;
}

export const clickUrl = (p: ClickParts, baseUrl?: string): string => `${publicBase(baseUrl)}/c/${clickToken(p)}`;
export const openUrl = (p: OpenParts, baseUrl?: string): string => `${publicBase(baseUrl)}/o/${openToken(p)}.gif`;
