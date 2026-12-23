import { describeAiState, ignoredAiKeysWarning, leftoverAiKeys, type AiUse } from "@codefox/shared/ai/mode.ts";
import type { Env } from "@/lib/config/env";
import { gatewayOn } from "./gateway";

/**
 * Transcripts, summaries and the AI voice go through Foxden Admin's gateway when Admin is connected; otherwise they are off. There
 * is no own-key path: a retired AI key in `.env` is read by nothing, and the engine names it once at boot.
 */
const CAPE_AI_SERVICES = [{ service: "chat" }, { service: "transcribe" }, { service: "speak" }] as const satisfies readonly AiUse[];

/** Names, never values, or null. Read from the raw environment: the parsed one has already dropped every undeclared key. */
export function ignoredKeysWarning(raw: { readonly [key: string]: unknown }): string | null {
  const leftovers = leftoverAiKeys(raw);
  return leftovers.length ? ignoredAiKeysWarning(leftovers) : null;
}

export function aiStateLines(e: Partial<Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET">>): string[] {
  return describeAiState({}, { connected: gatewayOn(e), services: CAPE_AI_SERVICES }).map((s) => s.words);
}
