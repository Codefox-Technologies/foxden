import { hmacHex } from "@codefox/shared/contracts/hmac.ts";
import { safeEqual } from "@codefox/shared/crypto/purpose-keys.ts";

// `X-Hub-Signature-256: sha256=<hex>`, the app secret over the raw body. Unlike Slack, Meta signs no timestamp, so
// replay has to be refused by the payload's own ids (`whatsapp_inbound`'s dedupe key).

type WhatsAppSignatureCheck = "ok" | "missing" | "malformed" | "bad_signature";

const SIGNATURE = /^sha256=([0-9a-f]{64})$/;

/**
 * Constant-time, and over the bytes as received: re-serialising the JSON would refuse every genuine request. The
 * outcomes are kept apart: a missing header is usually a proxy stripping it, a wrong digest the wrong app secret.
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
 * Meta's subscription handshake. The token comparison is constant-time too: a timing oracle would let somebody
 * discover it and subscribe their own endpoint to this number's events.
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
