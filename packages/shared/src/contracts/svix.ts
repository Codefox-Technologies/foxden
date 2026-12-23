import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Svix webhook signing (what Resend sends). Svix's format, NOT ours to change:
 * `${svix-id}.${svix-timestamp}.${rawBody}`, HMAC-SHA256 under the base64-decoded `whsec_…` secret, base64, as
 * space-separated `v1,<sig>` entries.
 * Verify over the RAW body. Only `v1` entries count: a future scheme must be re-examined, not accepted because its
 * MAC happens to match.
 */

/** ±5 minutes, the Svix-recommended replay window. Seconds. */
export const SVIX_TOLERANCE_S = 300;

/** The expected signature for a message — the `<sig>` half of a `v1,<sig>` entry. */
export function svixSignature(
  id: string,
  timestamp: string,
  rawBody: string,
  secret: string,
): string {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  return createHmac("sha256", key).update(`${id}.${timestamp}.${rawBody}`).digest("base64");
}

/**
 * Constant-time. False rather than a throw, so a malformed header and a wrong key are indistinguishable to the
 * caller.
 */
export function verifySvixSignature(
  headers: { id: string | null; timestamp: string | null; signatures: string | null },
  rawBody: string,
  secret: string,
  nowMs: number = Date.now(),
): boolean {
  const { id, timestamp, signatures } = headers;
  if (!id || !timestamp || !signatures) return false;

  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(nowMs / 1000 - ts) > SVIX_TOLERANCE_S) return false;

  const expected = svixSignature(id, timestamp, rawBody, secret);
  return signatures.split(" ").some((part) => {
    const [version, sig] = part.split(",");
    if (version !== "v1" || !sig) return false;
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  });
}
