import { hmacHex } from "@codefox/shared/contracts/hmac.ts";
import { safeEqual } from "@codefox/shared/crypto/purpose-keys.ts";

// Meta signs every webhook POST with the app secret: `X-Hub-Signature-256: sha256=<hex>` over the RAW body.
//
// Separate from Slack's (`lib/slack/signature.ts`) because the schemes genuinely differ: Slack signs a string that
// includes a timestamp it also sends, which lets a verifier refuse a replay on age alone. Meta signs the body and
// nothing else, so there is no timestamp to check and replay has to be refused by the payload's own ids instead
// (`whatsapp_inbound`'s dedupe key). Sharing one helper would have meant pretending the two have the same shape.

export type WhatsAppSignatureCheck = "ok" | "missing" | "malformed" | "bad_signature";

const SIGNATURE = /^sha256=([0-9a-f]{64})$/;

/**
 * Whether this body really came from Meta.
 *
 * Constant-time, and over the bytes as received: re-serialising the JSON first would change the signed text and
 * refuse every genuine request. The outcomes are distinguished because they mean different things to an operator —
 * a header that never arrives is usually a proxy stripping it, where a wrong digest is the wrong app secret.
 */
export function verifyWhatsAppSignature(input: { appSecret: string; signature: string | null; rawBody: Buffer }): WhatsAppSignatureCheck {
  if (!input.signature) return "missing";
  const match = SIGNATURE.exec(input.signature.trim());
  if (!match) return "malformed";
  const expected = Buffer.from(hmacHex(input.appSecret, input.rawBody), "hex");
  const supplied = Buffer.from(match[1]!, "hex");
  return safeEqual(supplied, expected) ? "ok" : "bad_signature";
}

/**
 * Meta's subscription handshake: a GET with `hub.mode=subscribe`, the verify token the operator typed into the
 * dashboard, and a challenge to echo back.
 *
 * The token comparison is constant-time too. It is a shared secret an operator chose, and a timing oracle on it
 * would let somebody discover it and then subscribe their own endpoint to this number's events.
 */
export function whatsAppVerification(
  params: URLSearchParams,
  verifyToken: string,
): { ok: true; challenge: string } | { ok: false; reason: "mode" | "token" | "challenge" } {
  if (params.get("hub.mode") !== "subscribe") return { ok: false, reason: "mode" };
  const supplied = params.get("hub.verify_token") ?? "";
  if (!safeEqual(supplied, verifyToken)) return { ok: false, reason: "token" };
  const challenge = params.get("hub.challenge") ?? "";
  // Echoed into the response body, so it is bounded and kept to what Meta actually sends.
  if (!challenge || challenge.length > 200 || !/^[A-Za-z0-9_-]+$/.test(challenge)) return { ok: false, reason: "challenge" };
  return { ok: true, challenge };
}
