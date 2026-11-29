/**
 * Arctic's AI decisions, over the suite's one rule (@codefox/shared/ai's
 * mode.ts). Pure: no `server-only`, no network, and no environment read of its
 * own.
 *
 * Product owner: "one LLM gateway only". So:
 *  - "admin": Codefox Admin's LLM gateway (lib/admin-llm.ts) whenever it is
 *             connected (the access feed's CODEFOX_AUTH_ORIGIN +
 *             CODEFOX_AUTH_FEED_SECRET). By tier, naming no model, with no
 *             fallback.
 *  - "none":  AI is off, and every feature takes its local, no-AI path.
 *
 * There is no third way: this server holds no vendor key and names no model.
 * An old AI key left in `.env` (AI_API_KEY, ANTHROPIC_API_KEY, AI_MODEL_*...)
 * is read by nothing, and boot names it so the operator can remove it. One
 * left in Settings → Install from before is never read either.
 *
 * Arctic's own tier is `realtime` (live in-call cards): through Admin it is a
 * tier like the others.
 */

import { describeAiState, type AiErrorKind, type AiUse } from "@codefox/shared/ai";

export type AiProviderName = "admin" | "none";

/** The model tiers Arctic asks for (shared/ai/core.ts's ModelTier). */
export type AiTier = "fast" | "best" | "realtime";

/** The services Arctic uses, as the shared helpers take them. Speech-to-text is the stack's own `stt` server, not one of them. */
export const AI_SERVICES: readonly AiUse[] = [{ service: "chat" }];

export type AiEnv = Readonly<Record<string, string | undefined>>;

/** Which backend answers: Admin whenever connected, else nothing. */
export function aiMode(connected: boolean): AiProviderName {
  return connected ? "admin" : "none";
}

/**
 * What boot says about AI, names only: the suite's one wording
 * (`describeAiState`), which also names any retired AI key still set.
 */
export function aiBootLines(env: AiEnv, connected: boolean): string[] {
  return describeAiState(env, { connected, services: AI_SERVICES }).map((state) => state.words);
}

/** A failure's kind, from the shared `AiError` every backend throws; null for anything else. */
export function aiErrorKindOf(err: unknown): AiErrorKind | null {
  if (err && typeof err === "object" && "kind" in err && typeof (err as { kind: unknown }).kind === "string") {
    return (err as { kind: AiErrorKind }).kind;
  }
  return null;
}
