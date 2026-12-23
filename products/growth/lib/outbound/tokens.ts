import { env } from "@/lib/config/env";
import { linkTokens } from "@/lib/links/secrets";

/**
 * Signed under a namespace of its own, read with a previous secret too, never expiring. It is over the contact alone,
 * not the enrolment, so a link from years ago still works, and the foot a person was shown before a release is the
 * foot that goes: the enrolment print stays fresh.
 */

const stop = linkTokens("growth-outreach-stop");

const ID = /^[a-z]{3}_[A-Za-z0-9]{8,40}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;

export function stopUrl(contactId: string, baseUrl = env().BASE_URL): string {
  return `${baseUrl.replace(/\/$/, "")}/stop/${contactId}.${stop.mint([contactId])}`;
}

/** Null when it is not one this server signed. */
export function readStopToken(token: string): { contactId: string } | null {
  const [contactId, signature] = token.split(".");
  if (!ID.test(contactId ?? "") || !SIGNATURE.test(signature ?? "")) return null;
  return stop.verify([contactId!], signature!) ? { contactId: contactId! } : null;
}
