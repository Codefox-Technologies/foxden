/**
 * Signing and idempotency for cross-product webhooks.
 * Verify over the raw body (re-serializing breaks the signature), and derive the
 * idempotency key from the signed body, never an unsigned header (replay/swallow).
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "x-codefox-signature";
export const IDEMPOTENCY_HEADER = "x-idempotency-key";

/**
 * `sha256=<hex>` over the exact bytes that will be sent. A string is hashed as UTF-8; raw bytes (a receiver's
 * `rawBody`) are hashed as they are, so a body that is not valid UTF-8 is never rewritten before it is checked.
 */
export function signBody(body: string | Uint8Array, secret: string): string {
  return "sha256=" + hmacHex(secret, body);
}

/** `${timestamp}.${body}` — bounds a signed POST to a replay window; signing less lets a header replay against another body. */
export function signedBodyPayload(timestamp: string, body: string): string {
  return `${timestamp}.${body}`;
}

/**
 * `${timestamp}.${app}.${path}.${body}` for the admin LLM gateway. Binding app and
 * path stops a captured signature replaying against another route sharing the secret.
 * `signedBodyPayload` must stay unchanged: `/api/apps/link` signs it live.
 */
export function signedGatewayPayload(
  timestamp: string,
  app: string,
  path: string,
  body: string,
): string {
  return `${timestamp}.${app}.${path}.${body}`;
}

/** Constant-time check; returns false (never throws) so bad format and bad key are indistinguishable. */
export function verifySignature(
  body: string | Uint8Array,
  secret: string,
  header: string | null | undefined,
): boolean {
  if (!header) return false;
  const expected = signBody(body, secret);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(header.trim(), "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Bare lowercase hex HMAC-SHA256 of `body` (no `sha256=`), for a scheme that carries the prefix itself. */
export function hmacHex(secret: string | Uint8Array, body: string | Uint8Array): string {
  const mac = createHmac("sha256", secret);
  if (typeof body === "string") mac.update(body, "utf8");
  else mac.update(body);
  return mac.digest("hex");
}

export interface VerifyHmacHexOptions {
  secret: string;
  /** The exact bytes received. */
  body: string | Uint8Array;
  /** The signature header's value. */
  header: string | null | undefined;
  /** What precedes the hex in the header, e.g. `"sha256="`. Default `""`. Required to be present unless `prefixOptional`. */
  prefix?: string;
  /** Accept the hex with or without `prefix` (Fennec's inbound webhooks). Default false. */
  prefixOptional?: boolean;
  /**
   * Bind the signature to a time: the signed message is `${timestamp}.${body}` (see {@link signedBodyPayload})
   * and a timestamp outside `seconds` (default 300) of `now` is refused. Epoch seconds, digits only.
   * The body must then be a string.
   */
  timestampWindow?: { timestamp: string | null | undefined; seconds?: number; now?: Date };
}

/**
 * Constant-time check of a hex HMAC-SHA256 header. False (never throws) on a missing header, a wrong
 * prefix, a wrong length, a bad key, or a stale timestamp, so none of them can be told apart.
 */
export function verifyHmacHex(opts: VerifyHmacHexOptions): boolean {
  const { secret, body, header, prefix = "", prefixOptional = false, timestampWindow } = opts;
  if (!header) return false;
  let hex = header.trim();
  if (prefix && hex.startsWith(prefix)) hex = hex.slice(prefix.length);
  else if (prefix && !prefixOptional) return false;
  let signed = body;
  if (timestampWindow) {
    const { timestamp, seconds = 300, now = new Date() } = timestampWindow;
    if (!timestamp || !/^\d+$/.test(timestamp) || typeof body !== "string") return false;
    const at = Number(timestamp) * 1000;
    if (!Number.isSafeInteger(at) || Math.abs(now.getTime() - at) > seconds * 1000) return false;
    signed = signedBodyPayload(timestamp, body);
  }
  // No import of crypto/purpose-keys.ts's safeEqual: the assertions subpath reaches this file and is held to
  // `jose` and node:crypto only (tests/assertion-client.test.ts).
  const a = Buffer.from(hmacHex(secret, signed));
  const b = Buffer.from(hex);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** `<source>:<type>:<id>` from the signed body. Receivers must recompute, never trust {@link IDEMPOTENCY_HEADER}. */
export function idempotencyKey(event: {
  source: string;
  type: string;
  id: string;
}): string {
  return `${event.source}:${event.type}:${event.id}`;
}
