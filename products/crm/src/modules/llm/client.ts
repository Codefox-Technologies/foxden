import "server-only";
import { gatewayReady, type ModelTier } from "@codefox/shared/ai/index.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { aiMode, env } from "@/config/env";

/**
 * Connected is not ready: a fresh Admin holds no vendor key and every call answers 503, so an AI control
 * is drawn on this, never on `aiMode()` or `features.llm()` alone.
 */
export async function aiReady(tier: ModelTier, opts: { fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  const e = env();
  const secret = e.CODEFOX_AUTH_FEED_SECRET;
  return gatewayReady({
    origin: aiMode() === "gateway" ? e.CODEFOX_AUTH_ORIGIN : null,
    app: "fennec",
    signRequest: (timestamp, app, path, rawBody) => signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret!),
    tier,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
}
