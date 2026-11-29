import {
  adminGatewayBackend,
  createLlmClient,
  type LlmClient,
} from "@codefox/shared/ai/index.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { aiMode, env } from "@/config/env";

/**
 * Worker-safe Fennec model client. Deliberately WITHOUT `import "server-only"`
 * — this runs in the outbox worker and the MCP process (plain Node/tsx), where
 * the `server-only` guard on `modules/llm/client.ts` throws on import. One
 * canonical factory so every model call (predictions, call-signal extraction,
 * insights, the copilot, the paper subject) is wired once.
 *
 * Which backend is the suite's one AI rule (`aiMode()`):
 *  - **gateway** — Codefox Admin connected: its `/api/llm/complete` as app
 *    "fennec", signed with the access feed's secret; the request carries a
 *    tier and never a model, and there is no fallback to a vendor.
 *  - **off**: not connected, an unconfigured client, and callers degrade.
 *    A vendor key left in the environment is never read.
 */
export function fennecGatewayClient(): LlmClient {
  return fennecLlmClient();
}

/** The client for this process's `aiMode()` — shared with the server-only `llmClient`. */
export function fennecLlmClient(opts: { fetchImpl?: typeof fetch } = {}): LlmClient {
  switch (aiMode()) {
    case "gateway": {
      const origin = env().CODEFOX_AUTH_ORIGIN!;
      const secret = env().CODEFOX_AUTH_FEED_SECRET!;
      return createLlmClient({
        backends: [
          adminGatewayBackend({
            baseUrl: origin,
            app: "fennec",
            fetchImpl: opts.fetchImpl,
            // signedGatewayPayload (not the bare signedBodyPayload the access
            // feed uses) binds the signature to this app + path, so it can't
            // be replayed against another endpoint sharing the secret.
            signRequest: (timestamp, app, path, rawBody) =>
              signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret),
          }),
        ],
      });
    }
    default:
      return createLlmClient({ backends: [] });
  }
}
