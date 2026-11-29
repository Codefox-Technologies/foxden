import { createHmac } from "node:crypto";
import { safeEqual } from "@codefox/shared/crypto/purpose-keys.ts";

// Requests from Slack (spec §5.4, §9.1; Appendix A §3): X-Slack-Signature is `v0=` and the hex HMAC-SHA256 of
// `v0:{X-Slack-Request-Timestamp}:{raw body}` under the app's signing secret. It is compared in constant time over the
// raw bytes Slack sent (never a re-serialised body), and a timestamp more than five minutes from now is refused, so a
// captured request cannot be replayed later. Within the window, a replay carries the same event id and the inbound
// table's unique key makes it a no-op. Verification tokens, which Slack deprecated, are not used.

export const SIGNATURE_WINDOW_SECONDS = 300;
const SIGNATURE = /^v0=[0-9a-f]{64}$/;
const TIMESTAMP = /^[0-9]{1,12}$/;

export type SignatureCheck = "ok" | "missing" | "stale" | "bad_signature";

export function slackSignature(signingSecret: string, timestamp: string, rawBody: string | Buffer): string {
  return `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:`).update(rawBody).digest("hex")}`;
}

export function verifySlackSignature(input: {
  signingSecret: string;
  timestamp: string | null;
  signature: string | null;
  rawBody: string | Buffer;
  nowSeconds?: number;
}): SignatureCheck {
  const { timestamp, signature } = input;
  if (!timestamp || !signature) return "missing";
  if (!TIMESTAMP.test(timestamp)) return "stale";
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1_000);
  if (Math.abs(now - Number(timestamp)) > SIGNATURE_WINDOW_SECONDS) return "stale";
  if (!SIGNATURE.test(signature)) return "bad_signature";
  // Both are `v0=` and 64 hex characters by now, so the lengths match and the comparison takes the same time
  // whichever byte differs.
  return safeEqual(slackSignature(input.signingSecret, timestamp, input.rawBody), signature) ? "ok" : "bad_signature";
}
