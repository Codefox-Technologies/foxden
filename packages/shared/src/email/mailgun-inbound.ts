/**
 * Mailgun's signature: hex HMAC-SHA256 of the timestamp and token under the webhook signing key. It covers neither
 * the body nor the recipient, so take each token once, in the transaction that keeps the mail, or the signed pair
 * could be sent again with another body.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const MAILGUN_WINDOW_S = 300;

export function verifyMailgunSignature(
  fields: { timestamp: string | null; token: string | null; signature: string | null },
  key: string,
  nowS: number = Date.now() / 1000,
): boolean {
  const { timestamp, token, signature } = fields;
  if (!key || !timestamp || !token || !signature || token.length > 200 || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowS - Number(timestamp)) > MAILGUN_WINDOW_S) return false;
  if (!/^[0-9a-f]{64}$/i.test(signature)) return false;
  return timingSafeEqual(Buffer.from(signature, "hex"), createHmac("sha256", key).update(timestamp + token).digest());
}
