import { createHash, verify } from "node:crypto";
import { env, type TelnyxCredentials } from "@/lib/config/env";
import { currentProvider } from "@/lib/config/provider";
import { ed25519PublicKey, strictBase64 } from "@/lib/driver/ed25519";
import { readWebhookBody } from "@/lib/driver/request-body";
import type { VerificationEvidence, VerifiedDelivery } from "@/lib/driver/types";

/**
 * Telnyx webhook signatures (DR §5 slice 1, G6).
 *
 * Telnyx signs with the account's Ed25519 key pair. What is signed is
 * `${telnyx-timestamp}|${raw body}`, the timestamp is Unix seconds, and the
 * window is 5 minutes either way — Telnyx's own Node SDK (npm `telnyx`
 * 7.24.0, `lib/webhooks.ts`) and the OpenAPI spec's TeXML webhook entries
 * ("Ed25519 signature of timestamp|payload", headers marked required) both
 * say so. Implemented on Node's `crypto`, not the SDK: the SDK verifies a JS
 * string, and we verify the exact bytes received.
 *
 * What stays unconfirmed until a real call (TX-E4): that TeXML **form-encoded**
 * callbacks and the voice-URL **instruction fetch** carry these headers and
 * sign the raw form bytes. The docs mark the headers required on every TeXML
 * callback but publish no captured example.
 *
 * Unlike Twilio's, the URL is not signed, so OB-6's URL reconstruction has
 * nothing to protect here; replay is bounded by the timestamp window alone (and,
 * for an instruction, by our single-use tokens). Every refusal is a value,
 * never a throw: a missing, repeated or malformed header, a malformed key, and a
 * stale or future timestamp all come back as `{ valid: false, reason }`.
 */
export const TOLERANCE_SECONDS = 300;

export type TelnyxSignatureFailure = "no_credentials" | "bad_key" | "no_signature" | "no_timestamp" | "duplicate_header"
  | "malformed_timestamp" | "stale_timestamp" | "future_timestamp" | "malformed_signature" | "bad_signature";
export type TelnyxSignatureResult = { valid: true; keyUsed: "current" } | { valid: false; reason: TelnyxSignatureFailure };

export function verifyTelnyxSignature(input: { publicKey: string | null; signature: string | null; timestamp: string | null;
  rawBody: Uint8Array; nowMs: number }): TelnyxSignatureResult {
  if (!input.publicKey) return { valid: false, reason: "no_credentials" };
  const key = ed25519PublicKey(input.publicKey);
  if (!key) return { valid: false, reason: "bad_key" };
  if (input.signature === null) return { valid: false, reason: "no_signature" };
  if (input.timestamp === null) return { valid: false, reason: "no_timestamp" };
  // Fetch's `Headers.get` joins a repeated header with ", "; neither value can contain a comma.
  if (input.signature.includes(",") || input.timestamp.includes(",")) return { valid: false, reason: "duplicate_header" };
  if (!/^\d{1,12}$/.test(input.timestamp)) return { valid: false, reason: "malformed_timestamp" };
  const skew = Number(input.timestamp) - Math.floor(input.nowMs / 1000);
  if (skew < -TOLERANCE_SECONDS) return { valid: false, reason: "stale_timestamp" };
  if (skew > TOLERANCE_SECONDS) return { valid: false, reason: "future_timestamp" };
  const signature = strictBase64(input.signature, 64);
  if (!signature) return { valid: false, reason: "malformed_signature" };
  const signed = Buffer.concat([Buffer.from(`${input.timestamp}|`, "ascii"), input.rawBody]);
  let ok = false;
  try { ok = verify(null, signed, key, signature); } catch { ok = false; }
  return ok ? { valid: true, keyUsed: "current" } : { valid: false, reason: "bad_signature" };
}

export const TELNYX_VALIDATOR = "cape-ed25519/v1";

/** 9L A7: which key and scheme verified this delivery. The key is public; its id is its hash. */
export function telnyxVerificationEvidence(result: TelnyxSignatureResult, url: string, publicKey: string | null): VerificationEvidence {
  const keyIds: Record<string, string> = publicKey ? { current: createHash("sha256").update(publicKey).digest("hex") } : {};
  const mode = "ed25519-timestamp-body";
  const configId = createHash("sha256").update(JSON.stringify({ url, mode, keyIds, validator: TELNYX_VALIDATOR })).digest("hex");
  return { result, validator: TELNYX_VALIDATOR, mode, keyIds, configId };
}

/**
 * Verify a request on a `/api/voice/telnyx/*` route before anything reads it.
 * `null` is a body over the size bound. The URL recorded is our configured
 * base plus the path and query requested — evidence of where it arrived, not
 * something the signature covers.
 */
export async function verifyTelnyxWebhook(req: Request): Promise<(VerifiedDelivery & { credentials: TelnyxCredentials | null }) | null> {
  // Stage 6 B1: the account now — the environment's, or the one saved in Settings → Provider, re-read when it changes.
  const receivedAt = new Date(), config = env(), provider = await currentProvider(config), credentials = provider.credentials;
  const rawBody = await readWebhookBody(req);
  if (!rawBody) return null;
  const requested = new URL(req.url);
  const url = `${config.BASE_URL}${requested.pathname}${requested.search}`;
  const contentType = req.headers.get("content-type");
  const form = (contentType ?? "").split(";")[0].trim() === "application/x-www-form-urlencoded";
  const params = form ? new URLSearchParams(new TextDecoder().decode(rawBody)) : null;
  const result = verifyTelnyxSignature({ publicKey: credentials?.publicKey ?? null, signature: req.headers.get("telnyx-signature-ed25519"),
    timestamp: req.headers.get("telnyx-timestamp"), rawBody, nowMs: receivedAt.getTime() });
  // DV C4: `scope` is the binding providerScope, as on Twilio. Telnyx's is the
  // account (the body's `AccountSid`): `TELNYX_ACCOUNT_SID` (or the saved account's id) where configured
  // (slice 2), else null — never the TeXML app id, which no binding is made under.
  return { receivedAt, rawBody, contentType, params, url, result, credentials, scope: provider.accountSid,
    evidence: telnyxVerificationEvidence(result, url, credentials?.publicKey ?? null) };
}
