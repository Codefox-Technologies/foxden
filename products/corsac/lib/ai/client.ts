import { adminGatewayBackend, createLlmClient, gatewayReady, resolveAiMode, type AiMode, type LlmClient, type ModelTier } from "@codefox/shared/ai";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { adminConnected, env } from "@/lib/config/env";

/**
 * Connected to Admin, the gateway is the only backend: a call is signed over the raw body with the feed
 * secret, and a vendor key left in `.env` is never read. Not connected, AI is off, which is the normal case,
 * not an error: callers check `configured` and take their own path. Nothing about the send flow may need AI.
 */
export function aiMode(): AiMode {
  const e = env();
  return resolveAiMode(e, { connected: adminConnected(e) }).mode;
}

export function llmClient(): LlmClient {
  const e = env();
  // Both or neither: an origin without a secret would sign with nothing and be refused.
  if (aiMode() !== "gateway") return createLlmClient({ backends: [] });
  const origin = e.CODEFOX_AUTH_ORIGIN!;
  const secret = e.CODEFOX_AUTH_FEED_SECRET!;

  return createLlmClient({
    backends: [
      adminGatewayBackend({
        baseUrl: origin,
        app: "corsac",
        // The gateway binds app and path into the signed string, so this signature is good for this route only.
        signRequest: (timestamp, app, path, rawBody) =>
          signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret),
      }),
    ],
  });
}

/**
 * Every AI control is drawn on this. Connected is not enough: a fresh Admin holds no vendor key and answers
 * 503. Cached 30 s, never throws.
 */
export async function aiReady(tier: ModelTier, opts: { fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  const e = env();
  const secret = e.CODEFOX_AUTH_FEED_SECRET;
  return gatewayReady({
    origin: aiMode() === "gateway" ? e.CODEFOX_AUTH_ORIGIN : null,
    app: "corsac",
    signRequest: (timestamp, app, path, rawBody) => signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret!),
    tier,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
}

/**
 * The only thing to log when a gateway call throws. The backend's own messages are a status and a code, which
 * this pattern passes. Any other message may quote the response body or a database statement, so it falls back
 * to the error's class name, or `unknown`.
 */
const SAFE_CODE = /^[\w.:-]{1,64}$/;

export function gatewayErrorCode(e: unknown): string {
  if (!(e instanceof Error)) return "unknown";
  if (SAFE_CODE.test(e.message)) return e.message;
  return SAFE_CODE.test(e.name) ? e.name : "unknown";
}
