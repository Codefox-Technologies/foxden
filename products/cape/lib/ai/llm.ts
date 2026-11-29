import { adminGatewayBackend } from "@codefox/shared/ai/backend.ts";
import { createLlmClient, type LlmClient } from "@codefox/shared/ai/client.ts";
import { signBody, signedGatewayPayload } from "@codefox/shared/contracts/hmac.ts";
import type { Env } from "@/lib/config/env";
import { gatewayOn } from "./gateway";

/**
 * The summary model's client (plan 05 A2): `@codefox/shared/ai`'s seam with exactly one backend, by the suite's one AI
 * rule (`@codefox/shared/ai/mode.ts`, `./mode.ts`):
 *
 *  - **Codefox Admin connected** (`CODEFOX_AUTH_ORIGIN`, or the apex, plus `CODEFOX_AUTH_FEED_SECRET`; `gatewayOn`):
 *    **the Codefox Admin AI gateway**, Admin's `/api/llm/complete` as app `cape`, signed with the access feed's
 *    secret, as Fennec, Corsac and Pampas do. The request carries a tier and never a model: Admin's routing policy
 *    chooses one (Admin → Usage), and the answer says which model it was, which Cape records (`./analyze.ts`).
 *  - **Not connected:** no client. The job fails `llm_unconfigured`, visibly, and no request leaves the box. A vendor
 *    key left in `.env` is never read: it cannot route around Admin's gateway.
 *
 * Transcripts and the AI voice follow the same rule (`./stt`, `./tts`).
 */
type LlmEnv = Partial<Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET">>;

export function summaryClient(e: LlmEnv, opts: { fetchImpl?: typeof fetch } = {}): LlmClient | null {
  if (!gatewayOn(e)) return null;
  const secret = e.CODEFOX_AUTH_FEED_SECRET!;
  return createLlmClient({ backends: [adminGatewayBackend({ baseUrl: e.CODEFOX_AUTH_ORIGIN!, app: "cape", fetchImpl: opts.fetchImpl, timeoutMs: 120_000,
    signRequest: (timestamp, app, path, rawBody) => signBody(signedGatewayPayload(timestamp, app, path, rawBody), secret) })] });
}
