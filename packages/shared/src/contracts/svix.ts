import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Svix webhook signing (what Resend sends). Written once here because Fennec's
 * `/api/webhooks/resend` and Corsac's `/api/hooks/email` had it twice — Corsac's
 * header even said "hand-rolled (no new dependency)", i.e. written a second time.
 *
 * The wire format is fixed by Svix and is NOT ours to change: signed content is
 * `${svix-id}.${svix-timestamp}.${rawBody}`, HMAC-SHA256 under the base64-decoded
 * `whsec_…` secret, base64 output, carried as space-separated `v1,<sig>` entries
 * in `svix-signature`. Verify over the RAW body — re-serializing changes bytes.
 *
 * Pure and dependency-free (no `process.env`, no Request): the trust boundary is
 * unit-testable, and `nowMs` is injectable so the replay window is testable too.
 *
 * Only `v1` entries are considered (Corsac's rule, adopted here): a future scheme
 * label must be re-examined, not accepted because its MAC happens to match.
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
 * Verify an inbound Svix signature. Rejects missing headers, timestamps outside
 * the replay window, and any signature that doesn't match (constant-time).
 * Returns false rather than throwing, so a malformed header and a wrong key are
 * indistinguishable to the caller. `nowMs` is injectable for deterministic tests.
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
