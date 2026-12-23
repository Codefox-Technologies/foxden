import { adminGatewayBackend, createLlmClient, gatewayReadiness, type GatewayNotReady, type LlmClient } from "@codefox/shared/ai";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { aiSetup } from "./config";
import type { AiBlock } from "./types";

/**
 * One backend or none, never a chain: a refusal or an outage at Admin's gateway fails the request. A vendor key left
 * in the environment is never read.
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

const BLOCK: Record<GatewayNotReady, AiBlock | null> = {
  gateway_off: "ai_unavailable",
  gateway_app_disabled: "admin_ai_off",
  gateway_limit_reached: null,
  gateway_has_no_key: "admin_no_model",
  gateway_refused: "admin_refused",
  gateway_unreachable: null,
};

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
