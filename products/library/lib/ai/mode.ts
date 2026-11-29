/**
 * Which way Library's AI goes (phase 4), by the suite's one AI rule (`@codefox/shared/ai/mode.ts`, AGENTS.md
 * "Environment variables"):
 *
 * - **gateway:** Foxden Admin is connected (its origin, or the apex, and Library's feed secret). Every call goes
 *   through Admin's gateway as app `library`, by tier, with no model sent.
 * - **off:** Admin is not connected. Nothing that needs a model is offered, and a screen says so (`AI_OFF`);
 *   `AI_OFF_WORDS` tells whoever runs the instance how to turn it on.
 *
 * There is no own-key path: a retired AI key left in `.env` (AI_API_KEY, ANTHROPIC_API_KEY, AI_MODEL_*, AI_EMBED_*...)
 * is read by nothing and named, never used. The parsed environment no longer carries those keys, so the leftovers are
 * read from the raw one.
 *
 * Only lib/ai/** imports `@codefox/shared/ai` (lib/ai/door.test.ts), so this is the one place the rule is read.
 */
import { describeAiState, ignoredAiKeysWarning, leftoverAiKeys, resolveAiMode, type AiMode, type AiModeResolution } from "@codefox/shared/ai";
import { adminConnected, env, LIBRARY_AI, LIBRARY_EMBED, type Env } from "@/lib/config/env";

export type { AiMode };

/** The process environment as it arrived, before parsing drops the keys the schema does not declare. */
type RawEnv = Record<string, string | undefined>;

/**
 * What a screen says where AI is off: what is off and who can change it, in a person's words (den gate G4). How to
 * turn it on, by the variables' names, is for whoever runs the instance: the suite's `AI_OFF_WORDS`, which
 * `foxden doctor` and `.env.prod.example` say, never a screen a member reads.
 */
export const AI_OFF = "AI is off on this server. Whoever looks after the server turns it on by connecting it to Foxden Admin.";

/** The mode (from the parsed environment) and the retired AI keys still set (from the raw one). */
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

/** The line the app prints as it starts, in the suite's one wording: through Admin's gateway, or off. */
export function aiStateLines(e: Env = env()): string[] {
  return describeAiState(e, { connected: adminConnected(e), services: [LIBRARY_AI, LIBRARY_EMBED] }).map((s) => s.words);
}
