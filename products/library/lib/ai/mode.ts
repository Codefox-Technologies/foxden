/**
 * AI goes through Foxden Admin's gateway when Admin is connected, else it is off; there is no own-key
 * path. A retired AI key left in `.env` is named, never used, and is read from the raw environment because
 * the parsed one no longer carries it. Only lib/ai/** imports `@codefox/shared/ai` (lib/ai/door.test.ts).
 */
import { describeAiState, ignoredAiKeysWarning, leftoverAiKeys, resolveAiMode, type AiMode, type AiModeResolution } from "@codefox/shared/ai";
import { adminConnected, env, LIBRARY_AI, LIBRARY_EMBED, type Env } from "@/lib/config/env";

export type { AiMode };

/** The process environment as it arrived, before parsing drops the keys the schema does not declare. */
type RawEnv = Record<string, string | undefined>;

/**
 * For a screen a member reads, so it names no variable. How to turn it on is the suite's `AI_OFF_WORDS`,
 * for whoever runs the instance.
 */
export const AI_OFF = "AI is off on this server. Whoever looks after the server turns it on by connecting it to Foxden Admin.";

export function aiResolution(e: Env = env(), raw: RawEnv = process.env): AiModeResolution {
  return resolveAiMode(raw, { connected: adminConnected(e) });
}

export function aiMode(e: Env = env()): AiMode {
  return aiResolution(e, {}).mode;
}

/** The lines the app prints as it starts: the retired AI keys still set, by name, never by value. */
export function aiBootWarnings(raw: RawEnv = process.env): string[] {
  const ignoredKeys = leftoverAiKeys(raw);
  return ignoredKeys.length ? [ignoredAiKeysWarning(ignoredKeys)] : [];
}

export function aiStateLines(e: Env = env()): string[] {
  return describeAiState(e, { connected: adminConnected(e), services: [LIBRARY_AI, LIBRARY_EMBED] }).map((s) => s.words);
}
