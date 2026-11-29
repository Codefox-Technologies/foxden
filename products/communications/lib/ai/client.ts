import { adminGatewayBackend, createLlmClient, forgetGatewayStatus, gatewayReadiness, type GatewayNotReady, type LlmClient } from "@codefox/shared/ai";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { aiSetup } from "./config";
import type { AiBlock } from "./types";

/**
 * One backend or none, never a chain (config.ts says which and why). With
 * Codefox Admin connected the gateway is the only backend: a refusal or an
 * outage there fails the request. Without Admin there is none: AI is off, and
 * a vendor key left in the environment is never read.
 */
export function aiClient(env: Record<string, string | undefined> = process.env): LlmClient {
  const setup = aiSetup(env);
  if (setup.source === "admin") {
    const { origin, secret } = setup;
    return createLlmClient({
      backends: [
        adminGatewayBackend({
          baseUrl: origin,
          app: "communications",
          // The gateway binds app and path into the signed string, so a
          // signature minted here verifies for this route and no other.
          signRequest: (timestamp, app, path, rawBody) =>
            signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret),
        }),
      ],
    });
  }
  return createLlmClient({ backends: [] });
}

// The one "can assistance run" answer: Admin is connected, which is exactly
// when aiClient() has a backend.
export function aiAvailable(env: Record<string, string | undefined> = process.env): boolean {
  return aiClient(env).configured;
}

/** Forget the cached status answer (tests). The cache is the suite's one (`@codefox/shared/ai/gateway-status.ts`). */
export function forgetAiBlock(): void { forgetGatewayStatus(); }

/**
 * Culpeo's word for each answer of the suite's readiness check. A limit reached is not a block: it lifts by
 * itself. An Admin that cannot be reached or predates `/status` says nothing, and the request's own answer decides.
 */
const BLOCK: Record<GatewayNotReady, AiBlock | null> = {
  gateway_off: "ai_unavailable",
  gateway_app_disabled: "admin_ai_off",
  gateway_limit_reached: null,
  gateway_has_no_key: "admin_no_model",
  gateway_refused: "admin_refused",
  gateway_unreachable: null,
};

/**
 * What stops assistance now, or null when nothing is known to. Not connected to Admin needs no asking. Connected,
 * the suite's one readiness check (`gatewayReadiness`: Admin's signed `POST /api/llm/status`, no usage row, cached
 * 30 s) says whether Culpeo is switched on there and whether its reply tier routes to a model Admin holds a key for.
 */
export async function aiBlock(env: Record<string, string | undefined> = process.env, doFetch: typeof fetch = fetch): Promise<AiBlock | null> {
  const setup = aiSetup(env);
  if (setup.source !== "admin") return "ai_unavailable";
  const { origin, secret } = setup;
  const reason = await gatewayReadiness({
    origin,
    app: "communications",
    signRequest: (timestamp, app, path, rawBody) => signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret),
    // Replies (drafts and the agent's) ask for the fast tier (prompts.ts).
    tier: "fast",
    fetchImpl: doFetch,
    timeoutMs: 3_000,
  });
  return reason ? BLOCK[reason] : null;
}
