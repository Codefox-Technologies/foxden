/**
 * `v0=` and the hex HMAC-SHA256 of `v0:{X-Slack-Request-Timestamp}:{raw body}` under the app's signing secret.
 * Compared over the raw bytes Slack sent, never a re-serialised body; a timestamp more than five minutes off is
 * refused. A replay inside the window carries the same event id, so key the work on that. Slack's verification
 * tokens are deprecated and not used.
 * Kept apart from `./slack.ts`, which must stay dependency-free; this needs `node:crypto`.
 */
import { createHmac } from "node:crypto";
import { safeEqual } from "../crypto/purpose-keys.ts";

export const SLACK_SIGNATURE_WINDOW_SECONDS = 300;

const SIGNATURE = /^v0=[0-9a-f]{64}$/;
const TIMESTAMP = /^[0-9]{1,12}$/;

export type SlackSignatureCheck = "ok" | "missing" | "stale" | "bad_signature";

/** The `v0=` signature Slack sends for this body at this timestamp. */
export function slackSignature(signingSecret: string, timestamp: string, rawBody: string | Uint8Array): string {
  return `v0=${createHmac("sha256", signingSecret).update(`v0:${timestamp}:`).update(rawBody).digest("hex")}`;
}

/** Whether the request is Slack's, signed now. Never throws. */
export function verifySlackSignature(input: {
  signingSecret: string;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  rawBody: string | Uint8Array;
  nowSeconds?: number;
}): SlackSignatureCheck {
  const { timestamp, signature } = input;
  if (!timestamp || !signature) return "missing";
  if (!TIMESTAMP.test(timestamp)) return "stale";
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1_000);
  if (Math.abs(now - Number(timestamp)) > SLACK_SIGNATURE_WINDOW_SECONDS) return "stale";
  if (!SIGNATURE.test(signature)) return "bad_signature";
  // Both are `v0=` and 64 hex characters by now, so the comparison takes the same time whichever byte differs.
  return safeEqual(slackSignature(input.signingSecret, timestamp, input.rawBody), signature) ? "ok" : "bad_signature";
}
