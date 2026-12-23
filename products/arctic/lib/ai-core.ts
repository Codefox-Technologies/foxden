/**
 * AI goes through Codefox Admin's gateway whenever it is connected, by tier, with no fallback; otherwise it is
 * off and every feature takes its path without AI. This server holds no vendor key and names no model: an old
 * AI key in `.env` or Settings is never read, and boot names it.
 */

import { describeAiState, type AiErrorKind, type AiUse } from "@codefox/shared/ai";

export type AiProviderName = "admin" | "none";

export type AiTier = "fast" | "best" | "realtime";

/** Speech-to-text is the stack's own `stt` server, not one of these. */
const AI_SERVICES: readonly AiUse[] = [{ service: "chat" }];

export type AiEnv = Readonly<Record<string, string | undefined>>;

export function aiMode(connected: boolean): AiProviderName {
  return connected ? "admin" : "none";
}

/** Names only, never a value. */
export function aiBootLines(env: AiEnv, connected: boolean): string[] {
  return describeAiState(env, { connected, services: AI_SERVICES }).map((state) => state.words);
}

/** null for anything but the shared `AiError`. */
export function aiErrorKindOf(err: unknown): AiErrorKind | null {
  if (err && typeof err === "object" && "kind" in err && typeof (err as { kind: unknown }).kind === "string") {
    return (err as { kind: AiErrorKind }).kind;
  }
  return null;
}
