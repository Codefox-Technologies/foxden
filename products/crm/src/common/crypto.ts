import { createHmac } from "node:crypto";
import { hmacHex, verifyHmacHex } from "@codefox/shared/contracts/hmac.ts";
import {
  createPurposeKeys,
  generateToken,
  safeEqual,
  sha256Hex,
} from "@codefox/shared/crypto/purpose-keys.ts";
import { env } from "@/config/env";

/**
 * The prefix is `codefox-crm:` with NO version suffix and must stay that way: every `token_hash` row and
 * every encrypted refresh token is keyed by those exact bytes. It must also differ from Admin's
 * `codefox-auth:` prefix, the only thing keeping the two apart if they ever share an APP_SECRET.
 */
const SERVICE_PREFIX = "codefox-crm";

type KeyPurpose =
  | "session"
  | "invite"
  | "csv-upload"
  | "google-token"
  | "google-oauth-state"
  // Its own domain: an Outlook token and a Google one never decrypt under each other's key, and a Google
  // connect state never verifies as a Microsoft one.
  | "microsoft-token"
  | "microsoft-oauth-state"
  | "mcp-api-key"
  | "unsubscribe"
  // The code a deleted person's unsubscribed address is kept as: looked up, never read back.
  | "kept-unsubscribe"
  // A staff member's "stop these emails" for one notice topic: its own domain, so it can never stand in for
  // a contact's unsubscribe, or the other way round.
  | "notice-unsubscribe"
  // Its own domain, not "session": neither a staff nor a partner session can ever be resolved through the
  // other's table.
  | "partner-session"
  // Not the staff "invite": a portal invite must never be interchangeable with anything that grants CRM
  // access.
  | "partner-invite"
  // The lead-intake token travels through a form a PARTNER submits and says whose commission a referral is:
  // one that could be swapped for a session or an invite would be an escalation.
  | "partner-intake"
  // Says who books, so nothing else signs one.
  | "booking-ref";

const keys = createPurposeKeys<KeyPurpose>({
  secret: () => env().APP_SECRET,
  servicePrefix: SERVICE_PREFIX,
});

export const { hashToken, encryptSecret, decryptSecret } = keys;
export { generateToken, safeEqual, sha256Hex };

export function deriveToken(input: string, purpose: KeyPurpose): string {
  return createHmac("sha256", keys.purposeKey(purpose)).update(input).digest("base64url");
}

export function hmacSignature(secret: string, rawBody: string): string {
  return hmacHex(secret, rawBody);
}

/** Constant time; `sha256=` is accepted but not required. */
export function verifyHmacSignature(
  secret: string,
  rawBody: string,
  signature: string | null,
): boolean {
  return verifyHmacHex({ secret, body: rawBody, header: signature, prefix: "sha256=", prefixOptional: true });
}

export function timestampedHmacSignature(
  secret: string,
  timestamp: string,
  rawBody: string,
): string {
  return hmacHex(secret, `${timestamp}.${rawBody}`);
}

/** Rejects signatures outside the replay window. */
export function verifyTimestampedHmacSignature(
  secret: string,
  timestamp: string | null,
  rawBody: string,
  signature: string | null,
  now = new Date(),
  toleranceSeconds = 300,
): boolean {
  return verifyHmacHex({
    secret,
    body: rawBody,
    header: signature,
    prefix: "sha256=",
    prefixOptional: true,
    timestampWindow: { timestamp, seconds: toleranceSeconds, now },
  });
}
