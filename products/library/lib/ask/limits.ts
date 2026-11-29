/**
 * When Ask is offered, and what it says when it cannot answer (design §13.2).
 *
 * - **Offered** where AI is not off on this box (lib/ai/status.ts) and the organisation's switch is on (0039, an
 *   admin's; on by default). Otherwise the box is not drawn, and the route refuses.
 * - **Admin's limit.** Admin's gateway answers 429 when the organisation's daily calls or monthly spend are used up
 *   (`admin_429:<code>`); Library says so, and that the Owner sets it in Foxden Admin. Library keeps no budget
 *   of its own (AGENTS.md's AI rule).
 * - **What else went wrong with the model call,** in plain words, never the error's own (lib/ai/complete.ts names it):
 *   the answer was cut off at its length, the model answered with nothing (each only after it was asked once more),
 *   the answer was not in the shape asked for, the model declined, or the AI service could not be reached.
 * - **One person's rate:** `LIBRARY_ASK_PER_MINUTE` asks a minute (lib/ask/log.ts counts them), a rate like MCP's,
 *   never a budget.
 */
import type { AiFailure } from "@/lib/ai/complete";
import { aiOn, aiReady } from "@/lib/ai/status";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { askOn } from "@/lib/suite/settings";

/** Why Ask is not offered, or null when it is. */
export async function askUnavailable(db: DbOrTx, organisationId: string, e: Env = env()): Promise<"ai-off" | "switched-off" | null> {
  if (!aiOn(e)) return "ai-off";
  return (await askOn(db, organisationId)) ? null : "switched-off";
}

/**
 * Whether the Ask box is drawn for someone in this organisation: offered, and Admin's gateway would serve the answer's
 * tier (`best`) now, so a connected box whose Admin holds no AI key draws no box that would only fail.
 */
export async function askOffered(db: DbOrTx, organisationId: string, e: Env = env(), opts: { fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  return (await askUnavailable(db, organisationId, e)) === null && (await aiReady("best", { env: e, ...opts }));
}

export const ASK_WORDS = {
  switchedOff: "Ask is switched off here. A manager can switch it on in Settings.",
  limited: "Ask has reached its limit for today; the Owner sets it in Foxden Admin.",
  unavailable: "Ask could not reach the AI service just now. Try again in a minute.",
  tooMany: (perMinute: number) => `You can ask ${perMinute} ${perMinute === 1 ? "question" : "questions"} a minute. Wait a moment, then ask again.`,
  nothing: "Nothing you can open answers this.",
} as const;

/** What the reader reads when the model call failed, by why. */
export const ASK_FAILURE_WORDS: Record<AiFailure, string> = {
  "cut-off": "The answer was cut off before it was finished. Try a narrower question.",
  empty: "The AI answered with nothing. Try again, or ask it another way.",
  "wrong-shape": "The AI's answer was not in a form Ask can read. Try again in a minute.",
  refused: "The AI declined to answer this. Try asking it another way.",
  limited: ASK_WORDS.limited,
  unreachable: ASK_WORDS.unavailable,
};
