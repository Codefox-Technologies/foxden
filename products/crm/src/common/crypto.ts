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
 * Independent HMAC keys per purpose, derived from APP_SECRET (house
 * convention: one secret never serves two purposes directly). The derivation,
 * the keyed token hash and the at-rest box live once in
 * `@codefox/shared/crypto/purpose-keys.ts`; this file is the wiring.
 *
 * The prefix is `codefox-crm:` with NO version suffix, and must stay that way:
 * every `token_hash` row and every encrypted Google refresh token in this
 * database is keyed by those exact bytes. Admin derives under
 * `codefox-auth:<purpose>:v<version>`, and if the two services ever share an
 * APP_SECRET value the distinct prefixes are the only thing keeping their
 * tokens out of each other's tables.
 */
const SERVICE_PREFIX = "codefox-crm";

type KeyPurpose =
  | "session"
  | "invite"
  | "csv-upload"
  | "acquisition-lease"
  | "google-token"
  | "google-oauth-state"
  // Microsoft 365 (Outlook mail + calendar), each its own domain like Google's
  // pair: an Outlook refresh token and a Google one never decrypt under each
  // other's key, and a Google connect state never verifies as a Microsoft one.
  | "microsoft-token"
  | "microsoft-oauth-state"
  | "mcp-api-key"
  | "unsubscribe"
  // A staff member's "stop these emails" for one notice topic: its own domain, so it can never stand in for a
  // contact's unsubscribe (which stops a person the CRM mails) or the other way round.
  | "notice-unsubscribe"
  // Partner Portal. Its own domain, not "session": a staff session token and a
  // partner session token hash to different values even if the raw bytes
  // collide, so neither identity can ever be resolved through the other's
  // table. That separation is the portal's whole safety argument.
  | "partner-session"
  // Also its own, not the staff "invite": a portal invite token must never be
  // interchangeable with anything that grants CRM access.
  | "partner-invite"
  // The Partner Portal's lead-intake token (Phase 3). Its own domain again, and
  // for the sharpest reason of the three: this one is minted for a form that a
  // PARTNER submits, travels through Pampas, and comes back as the only thing
  // saying whose commission a referral is. A token that could be swapped for a
  // session or an invite would be an escalation, not a mix-up.
  | "partner-intake";

const keys = createPurposeKeys<KeyPurpose>({
  secret: () => env().APP_SECRET,
  servicePrefix: SERVICE_PREFIX,
});

export const { hashToken, encryptSecret, decryptSecret } = keys;
export { generateToken, safeEqual, sha256Hex };

/** Deterministic secret-derived token for replayable opaque capabilities. */
export function deriveToken(input: string, purpose: KeyPurpose): string {
  return createHmac("sha256", keys.purposeKey(purpose)).update(input).digest("base64url");
}

/** HMAC-SHA256 signature over a raw webhook body, hex encoded. */
export function hmacSignature(secret: string, rawBody: string): string {
  return hmacHex(secret, rawBody);
}

/** Verify an inbound webhook signature (constant time); `sha256=` is accepted but not required. */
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

/** Verify worker requests and reject signatures outside the replay window. */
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
