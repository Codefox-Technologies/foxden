/**
 * The one door from Library to a model, made for one asker: every call carries the person
 * (`externalUserId`) and a tier, never a model. With no backend it is `configured: false`, which a caller
 * checks. Only lib/ask/** may call {@link llmClient} (lib/ai/door.test.ts), so what reaches a model is
 * decided in one place. No `server-only` import, so a plain-Node worker can use it.
 */
import {
  adminGatewayBackend,
  AiError,
  createLlmClient,
  type CompletionRequest,
  type DetailedCompletion,
  type LlmBackend,
} from "@codefox/shared/ai";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import { env, type Env } from "@/lib/config/env";
import { LIBRARY_APP_ID } from "@/lib/suite/app";
import { aiMode, type AiMode } from "./mode";

/** A failed call, for the brain to tell a cut-off answer from an outage (lib/brain/ai.ts). */
export { AiError };

/** A request as Library makes it: one of its two tiers, and never the person, which the client stamps. */
export type LibraryCompletion = Omit<CompletionRequest, "tier" | "externalUserId"> & { tier: "fast" | "best" };

export interface LibraryLlm {
  readonly mode: AiMode;
  readonly configured: boolean;
  complete(request: LibraryCompletion): Promise<string>;
  completeDetailed(request: LibraryCompletion): Promise<DetailedCompletion>;
}

/** The backend this box's mode names, or none. Exported for lib/ai's own tests. */
function backendFor(e: Env, opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}): LlmBackend | null {
  if (aiMode(e) !== "gateway") return null;
  const secret = e.CODEFOX_AUTH_FEED_SECRET!;
  return adminGatewayBackend({
    baseUrl: e.CODEFOX_AUTH_ORIGIN!,
    app: LIBRARY_APP_ID,
    // The gateway binds app and path into the signed string, so this signature verifies for that route alone.
    signRequest: (timestamp, app, path, rawBody) => signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret),
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
  });
}

export function llmClient(asker: { id: string }, opts: { env?: Env; fetchImpl?: typeof fetch; timeoutMs?: number } = {}): LibraryLlm {
  const e = opts.env ?? env();
  const backend = backendFor(e, opts);
  const client = createLlmClient({ backends: backend ? [backend] : [] });
  const stamp = (request: LibraryCompletion): CompletionRequest => ({ ...request, externalUserId: asker.id });
  return {
    mode: aiMode(e),
    configured: client.configured,
    complete: (request) => client.complete(stamp(request)),
    completeDetailed: (request) => client.completeDetailed(stamp(request)),
  };
}
