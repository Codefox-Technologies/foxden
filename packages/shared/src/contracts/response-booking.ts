import { createHmac, timingSafeEqual } from "node:crypto";
import { FENNEC_RESPONSE_REF_PREFIX } from "./arctic-fennec.ts";

/**
 * A meeting booked at the end of a form (Pampas, Arctic, Fennec). The form sends whoever answered on to a booking link,
 * with a reference naming their response, sealed with the secret Pampas and Fennec share: Pampas makes it by itself, so
 * nobody waits for another app when they press Submit. Arctic carries it like any reference of Fennec's, and Fennec,
 * which has the lead that response became, says who it is.
 */
const REF = /^fnc\.r\.([A-Za-z0-9_-]{1,120})\.([A-Za-z0-9_-]{43})$/;

const sealOf = (responseId: string, secret: string) => createHmac("sha256", secret).update(`booking-ref:response:${responseId}`).digest("base64url");

/** The reference for one response, or null for an id no reference can carry. */
export function responseBookingRef(responseId: string, secret: string): string | null {
  const ref = `${FENNEC_RESPONSE_REF_PREFIX}${responseId}.${sealOf(responseId, secret)}`;
  return REF.test(ref) ? ref : null;
}

/** The response a reference names, or null for one Pampas did not make. */
export function readResponseBookingRef(ref: string | null | undefined, secret: string | null | undefined): string | null {
  const parts = ref && secret ? REF.exec(ref) : null;
  if (!parts) return null;
  return timingSafeEqual(Buffer.from(parts[2]!), Buffer.from(sealOf(parts[1]!, secret!))) ? parts[1]! : null;
}
