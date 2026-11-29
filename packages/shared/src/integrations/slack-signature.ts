/**
 * A request Slack sends a product (the Events API, an interaction), checked before anything in it is read.
 *
 * `X-Slack-Signature` is `v0=` and the hex HMAC-SHA256 of `v0:{X-Slack-Request-Timestamp}:{raw body}` under the
 * app's signing secret. It is compared in constant time over the raw bytes Slack sent (never a re-serialised body),
 * and a timestamp more than five minutes from now is refused, so a captured request cannot be replayed later. Inside
 * the window a replay carries the same event id, which the receiver keys its work on. Verification tokens, which
 * Slack deprecated, are not used.
 *
 * Kept apart from `./slack.ts`, which is dependency-free so Pulse's `shared-dist` build can compile it; this file
 * needs `node:crypto`. Culpeo's receiver (products/communications/lib/slack/signature.ts) states the same rule and
 * can take this one.
 */
import { createHmac } from "node:crypto";
import { safeEqual } from "../crypto/purpose-keys.ts";

export const SLACK_SIGNATURE_HEADER = "x-slack-signature";
export const SLACK_TIMESTAMP_HEADER = "x-slack-request-timestamp";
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
  // Both are `v0=` and 64 hex characters by now, so the lengths match and the comparison takes the same time
  // whichever byte differs.
  return safeEqual(slackSignature(input.signingSecret, timestamp, input.rawBody), signature) ? "ok" : "bad_signature";
}
