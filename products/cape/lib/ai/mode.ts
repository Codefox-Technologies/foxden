import { describeAiState, ignoredAiKeysWarning, leftoverAiKeys, type AiUse } from "@codefox/shared/ai/mode.ts";
import type { Env } from "@/lib/config/env";
import { gatewayOn } from "./gateway";

/**
 * The suite's one AI rule (`@codefox/shared/ai/mode.ts`; product owner: "one LLM gateway only") for
 * Cape's three AI services: transcripts, summaries and the AI voice for prompts go through Codefox Admin's gateway when
 * Admin is connected (`gatewayOn`: the access feed's origin and secret), by tier, with no model sent; otherwise they
 * are off. There is no own-key path. A retired AI key left in `.env` (`RETIRED_AI_KEYS`) is read by nothing, and the
 * engine names it once at boot.
 */
export const CAPE_AI_SERVICES = [{ service: "chat" }, { service: "transcribe" }, { service: "speak" }] as const satisfies readonly AiUse[];

/**
 * The engine's boot warning for retired AI keys still in the environment (names, never values), or null. Read from the
 * raw environment: the parsed one has already dropped every key the schema does not declare.
 */
export function ignoredKeysWarning(raw: { readonly [key: string]: unknown }): string | null {
  const leftovers = leftoverAiKeys(raw);
  return leftovers.length ? ignoredAiKeysWarning(leftovers) : null;
}

/** Each AI service's state in the suite's one wording, for the engine's boot log. */
export function aiStateLines(e: Partial<Pick<Env, "CODEFOX_AUTH_ORIGIN" | "CODEFOX_AUTH_FEED_SECRET">>): string[] {
  return describeAiState({}, { connected: gatewayOn(e), services: CAPE_AI_SERVICES }).map((s) => s.words);
}
