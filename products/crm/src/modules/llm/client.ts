import "server-only";
import { gatewayReady, type LlmClient, type ModelTier } from "@codefox/shared/ai/index.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { aiMode, env } from "@/config/env";
import { fennecLlmClient } from "./gateway-node";

/**
 * Fennec's model client for server code (route handlers, server actions), the
 * `server-only` twin of `fennecGatewayClient` in `./gateway-node.ts` — one
 * factory decides the path for both, by the suite's one AI rule:
 *
 *  - **Codefox Admin connected** (`CODEFOX_AUTH_ORIGIN`/`CODEFOX_AUTH_FEED_SECRET`,
 *    the access feed's own pair — same counterparty, same per-app secret, no
 *    new credential): its gateway, by tier, never naming a model and never
 *    falling back.
 *  - **Not connected:** an unconfigured client (AI is off). Callers must check `.configured`
 *    rather than assume a model exists.
 *
 * Signing lives in the product, not in the dependency-free shared `/ai`
 * module, mirroring Arctic's `lib/admin-llm.ts`.
 */

let cached: LlmClient | null = null;

export function llmClient(): LlmClient {
  cached ??= fennecLlmClient();
  return cached;
}

/**
 * Whether Admin's gateway would serve a call on `tier` now: the suite's one
 * readiness check (`gatewayReady`, cached 30 s, never throws). Connected is not
 * ready: a fresh Admin holds no vendor key and every call answers 503, so an AI
 * control is drawn on this, never on `aiMode()` or `features.llm()` alone.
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
