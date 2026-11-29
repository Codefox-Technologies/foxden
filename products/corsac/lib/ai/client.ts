import { adminGatewayBackend, createLlmClient, gatewayReady, resolveAiMode, type AiMode, type LlmClient, type ModelTier } from "@codefox/shared/ai";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { adminConnected, env } from "@/lib/config/env";

/**
 * Corsac's LLM client, by the suite's one AI rule (`@codefox/shared/ai/mode.ts`):
 *
 *  - **Connected to Codefox Admin:** the gateway and only it. Admin's `/api/llm/complete` holds the vendor key and
 *    picks the model per `(app, tier)`; this module only proves it is Corsac calling, by signing the raw body with the
 *    feed secret Corsac already holds for the access-change feed. A retired AI key left in `.env` (AI_API_KEY,
 *    ANTHROPIC_API_KEY, AI_MODEL_FAST...) is read by nothing here and named at boot: there is no vendor path.
 *  - **Not connected: off**, and **the normal case, not an error.** A self-hosted instance has no
 *    `CODEFOX_AUTH_ORIGIN` and no reason to acquire one (a customer's documents are their own business and this
 *    product's whole claim is that it runs on a database and a data directory). So an empty backend list is passed
 *    deliberately: `createLlmClient` answers `configured: false`, and every caller is expected to check that and take
 *    its own path rather than catch a throw. Nothing about the send flow may require this to be present.
 */
export function aiMode(): AiMode {
  const e = env();
  return resolveAiMode(e, { connected: adminConnected(e) }).mode;
}

export function llmClient(): LlmClient {
  const e = env();
  // Both or neither: an origin without a secret would sign with nothing and
  // spend a round trip to be refused.
  if (aiMode() !== "gateway") return createLlmClient({ backends: [] });
  const origin = e.CODEFOX_AUTH_ORIGIN!;
  const secret = e.CODEFOX_AUTH_FEED_SECRET!;

  return createLlmClient({
    backends: [
      adminGatewayBackend({
        baseUrl: origin,
        app: "corsac",
        // The gateway binds app and path into the signed string, so a
        // signature minted here verifies for this route and no other.
        signRequest: (timestamp, app, path, rawBody) =>
          signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret),
      }),
    ],
  });
}

/**
 * Whether Admin's gateway would serve a Corsac call on `tier` right now: the gate every AI control is drawn on.
 * Connected is not enough, since a fresh Admin holds no vendor key and answers 503. Cached 30 s, never throws.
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
 * What to log when a gateway call throws — and the only thing to log.
 *
 * The shared backend builds every failure it raises from a status and a
 * code-shaped enum (`admin_401:bad_signature`, `admin_empty_response`), never
 * from a response body, so its messages pass this pattern and say exactly what
 * an operator needs. Everything else that can surface here does not: a
 * non-JSON 200 makes `JSON.parse` quote the start of the body into its
 * message, and a database error carries the statement. Those fall back to the
 * error's class name (`TimeoutError`, `SyntaxError`), or `unknown`.
 */
const SAFE_CODE = /^[\w.:-]{1,64}$/;

export function gatewayErrorCode(e: unknown): string {
  if (!(e instanceof Error)) return "unknown";
  if (SAFE_CODE.test(e.message)) return e.message;
  return SAFE_CODE.test(e.name) ? e.name : "unknown";
}
