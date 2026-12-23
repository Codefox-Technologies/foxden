import { linkTokens } from "@/lib/links/secrets";
import { env } from "@/lib/config/env";

/**
 * Each token never expires: an email from years ago must still let its reader leave, after a rotation of the secret
 * too. The footer's link and the `List-Unsubscribe` header are the one `/u/` address (a mail app posts to it for one
 * click, RFC 8058). The ids are not secret; the signature is the credential. The message signed is a wire format:
 * changing a namespace or the order of the parts stops every link already sent.
 */

const unsubscribe = linkTokens("growth-unsubscribe");
const preferences = linkTokens("growth-preferences");
const webCopy = linkTokens("growth-web-copy");

const ID = /^[a-z]{3}_[A-Za-z0-9]{8,40}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;

/**
 * "" when the address holds a broken escape (a `%` cut short), so a reader's page answers "this link does not work"
 * instead of failing. Every token-bearing page and route reads it so.
 */
export function tokenOf(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

export interface UnsubscribeParts {
  contactId: string;
  topicId: string;
  campaignId: string;
}

export function unsubscribeToken(p: UnsubscribeParts): string {
  return `${p.contactId}.${p.topicId}.${p.campaignId}.${unsubscribe.mint([p.contactId, p.topicId, p.campaignId])}`;
}

/** The parts an unsubscribe token names, or null when it is not one this server signed. */
export function readUnsubscribeToken(token: string): UnsubscribeParts | null {
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [contactId, topicId, campaignId, signature] = parts as [string, string, string, string];
  if (!ID.test(contactId) || !ID.test(topicId) || !ID.test(campaignId) || !SIGNATURE.test(signature)) return null;
  return unsubscribe.verify([contactId, topicId, campaignId], signature) ? { contactId, topicId, campaignId } : null;
}

export interface PreferencesParts {
  contactId: string;
  campaignId: string;
}

export function preferencesToken(p: PreferencesParts): string {
  return `${p.contactId}.${p.campaignId}.${preferences.mint([p.contactId, p.campaignId])}`;
}

export function readPreferencesToken(token: string): PreferencesParts | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [contactId, campaignId, signature] = parts as [string, string, string];
  if (!ID.test(contactId) || !ID.test(campaignId) || !SIGNATURE.test(signature)) return null;
  return preferences.verify([contactId, campaignId], signature) ? { contactId, campaignId } : null;
}

export interface WebCopyParts {
  contactId: string;
  campaignId: string;
}

export function webCopyToken(p: WebCopyParts): string {
  return `${p.contactId}.${p.campaignId}.${webCopy.mint([p.contactId, p.campaignId])}`;
}

/** The parts a web copy token names, or null when it is not one this server signed. */
export function readWebCopyToken(token: string): WebCopyParts | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [contactId, campaignId, signature] = parts as [string, string, string];
  if (!ID.test(contactId) || !ID.test(campaignId) || !SIGNATURE.test(signature)) return null;
  return webCopy.verify([contactId, campaignId], signature) ? { contactId, campaignId } : null;
}

/** This server's public address, always https: a mail's links never go out as plain http (the renderer refuses it). */
export function publicBase(baseUrl = env().BASE_URL): string {
  return baseUrl.replace(/^http:\/\//i, "https://").replace(/\/+$/, "");
}

export const unsubscribeUrl = (p: UnsubscribeParts, baseUrl?: string): string => `${publicBase(baseUrl)}/u/${unsubscribeToken(p)}`;
export const preferencesPath = (p: PreferencesParts): string => `/p/${preferencesToken(p)}`;
export const webCopyUrl = (p: WebCopyParts, baseUrl?: string): string => `${publicBase(baseUrl)}/v/${webCopyToken(p)}`;
