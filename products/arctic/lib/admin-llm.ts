import "server-only";
import { adminFeed } from "./admin-feed";
import {
  adminGatewayBackend,
  gatewayReady,
  type LlmBackend,
  type ModelTier,
} from "@codefox/shared/ai";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";

/**
 * Arctic's only AI backend, on the same two env vars and HMAC as the access feed. `@codefox/shared/ai` has no
 * dependencies, so the signing callback is wired here.
 */

export function adminGatewayConfigured(): boolean {
  return adminFeed() !== null;
}

function gatewayOptions() {
  const { origin: baseUrl, secret } = adminFeed()!;
  return {
    baseUrl,
    app: "recall",
    // Signed over the exact bytes sent: a body parsed and written again breaks the signature. Bound to this app
    // and path, so it cannot be replayed against another endpoint that shares the secret.
    signRequest: (timestamp: string, app: string, path: string, rawBody: string) =>
      signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret),
  };
}

/** null when the env vars are not set: callers skip AI rather than throw. */
export function adminLlmBackend(): LlmBackend | null {
  if (!adminGatewayConfigured()) return null;
  return adminGatewayBackend(gatewayOptions());
}

/**
 * Connected is not ready: a fresh Admin holds no vendor key and answers 503, so an AI control is drawn on
 * this, never on `adminGatewayConfigured()`. Cached 30 s, never throws.
 */
export async function aiReady(tier: ModelTier, opts: { fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  if (!adminGatewayConfigured()) return false;
  const { baseUrl, app, signRequest } = gatewayOptions();
  return gatewayReady({ origin: baseUrl, app, signRequest, tier, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) });
}
