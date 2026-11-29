import "server-only";
import { adminFeed } from "./admin-feed";
import {
  adminGatewayBackend,
  adminGatewayClassifier,
  gatewayReady,
  type ClassifyRequest,
  type ClassifyResult,
  type LlmBackend,
  type ModelTier,
} from "@codefox/shared/ai";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";

/**
 * Arctic's consumer of codefox-admin's centralized LLM gateway
 * (`POST /api/llm/complete`), Arctic's only AI backend (see lib/ai-core.ts,
 * lib/anthropic.ts).
 *
 * Deliberately reuses the SAME env vars the access feed already reads
 * (`CODEFOX_AUTH_ORIGIN`/`CODEFOX_AUTH_FEED_SECRET`, see lib/access.ts) and the
 * same per-app HMAC pattern (`X-Codefox-Signature` over a domain-separated
 * payload, see `reportIdentityLink` in lib/access.ts). Zero new credentials,
 * zero new env vars — this backend activates automatically once those vars
 * are set.
 *
 * `@codefox/shared/ai` stays dependency-free by design, so it never imports
 * `node:crypto`/`contracts/hmac.ts` itself: `adminGatewayBackend` takes a
 * `signRequest` callback and this module is where that callback is wired to
 * the real secret.
 */

export function adminGatewayConfigured(): boolean {
  return adminFeed() !== null;
}

/** Shared by the completion backend and the classifier: one app id, one signing rule. */
function gatewayOptions() {
  const { origin: baseUrl, secret } = adminFeed()!;
  return {
    baseUrl,
    app: "recall",
    // Signed over the exact bytes sent (the raw JSON string), never a
    // re-serialized copy — the same rule `reportIdentityLink` documents: a
    // parsed-then-restringified body reorders keys and breaks the signature.
    // Uses signedGatewayPayload (not the bare signedBodyPayload the access
    // feed uses) so the signature is bound to this app + path and can't be
    // replayed against a different endpoint sharing the same secret.
    signRequest: (timestamp: string, app: string, path: string, rawBody: string) =>
      signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret),
  };
}

/**
 * Builds the admin-gateway backend, or `null` when the (reused) env vars are
 * not set. Callers should check for `null` and skip this backend entirely —
 * "absent means don't offer it," rather than throwing at construction time.
 */
export function adminLlmBackend(): LlmBackend | null {
  if (!adminGatewayConfigured()) return null;
  return adminGatewayBackend(gatewayOptions());
}

/**
 * Whether the gateway would serve a call on `tier` now: the suite's one
 * readiness check (`gatewayReady`, cached 30 s, never throws). Connected is not
 * ready: a fresh Codefox Admin holds no vendor key and every call answers 503,
 * so an AI control is drawn on this, never on `adminGatewayConfigured()` alone.
 */
export async function aiReady(tier: ModelTier, opts: { fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  if (!adminGatewayConfigured()) return false;
  const { baseUrl, app, signRequest } = gatewayOptions();
  return gatewayReady({ origin: baseUrl, app, signRequest, tier, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}) });
}

/**
 * What {@link classify} throws when the gateway env is unset. Same
 * `<prefix>:<reason>` shape as the gateway's own refusal
 * (`admin_503:provider_not_configured` when admin has no TypeSafe key), so a
 * caller's fallback test is one pattern for both.
 */
export const ADMIN_CLASSIFY_UNCONFIGURED = "admin_unconfigured:provider_not_configured";

/**
 * The gateway's classifier (`POST /api/llm/classify`, TypeSafe's Jev behind
 * it): same base URL, app id and signing as the completion backend above.
 * There is no direct-key fallback here — without the gateway there is no
 * classifier, and it throws a code rather than returning null so callers
 * route it through the same fallback as a gateway refusal.
 */
export async function classify(request: ClassifyRequest): Promise<ClassifyResult> {
  if (!adminGatewayConfigured()) throw new Error(ADMIN_CLASSIFY_UNCONFIGURED);
  return adminGatewayClassifier(gatewayOptions()).classify(request);
}
