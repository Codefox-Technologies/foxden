import {
  adminGatewayBackend,
  createLlmClient,
  type LlmClient,
} from "@codefox/shared/ai/index.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { aiMode, env } from "@/config/env";

/**
 * Deliberately without `import "server-only"`: this runs in the outbox worker under plain Node, where that
 * guard throws. A request carries a tier and never a model, there is no fallback to a vendor, and a vendor
 * key left in the environment is never read.
 */
export function fennecGatewayClient(): LlmClient {
  return fennecLlmClient();
}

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
            // Not the bare signedBodyPayload the access feed uses: this binds the signature to this app and path, so
            // it cannot be replayed against another endpoint sharing the secret.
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
