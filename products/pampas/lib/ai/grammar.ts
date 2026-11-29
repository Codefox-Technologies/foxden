import { clampForModel, type LlmClient } from "@codefox/shared/ai";
import { dataBlock } from "@/lib/ai/boundary";
import { SYSTEM } from "@/lib/ai/prompts/grammar";
import { gatewayRefusal } from "@/lib/ai/words";

/** Hard input ceiling — a grammar fix is for a form answer, not an essay. The
 * route rejects longer bodies before we ever reach the model; this is the
 * belt-and-braces clamp so a mis-set route limit can't hand the model a novel. */
export const GRAMMAR_MAX_CHARS = 4_000;

export type GrammarResult =
  | { status: "ready"; text: string }
  | { status: "unavailable"; reason: string };

/**
 * One respondent answer in, the copy-edited answer out. Deliberately tiny: no
 * DB, no caching, no runs bookkeeping (unlike summarise) — the respondent is
 * waiting on this keystroke-adjacent, and the corrected text is throwaway once
 * it lands back in the field.
 *
 * The text rides through `dataBlock` exactly like every other public answer that
 * reaches a model (boundary.ts): quoted evidence inside the ANSWERS block, never
 * interpolated into the prompt.
 */
export async function fixGrammar(
  client: LlmClient,
  text: string,
  fieldType: string,
): Promise<GrammarResult> {
  if (!client.configured) return { status: "unavailable", reason: "not_configured" };
  const trimmed = text.trim();
  if (trimmed === "") return { status: "ready", text };
  const clamped = clampForModel(trimmed, GRAMMAR_MAX_CHARS);
  try {
    const out = await client.complete({
      system: SYSTEM,
      user: dataBlock([{ responseId: "draft", fieldKey: fieldType, value: clamped }]),
      tier: "fast",
      maxTokens: 1024,
    });
    const corrected = out.trim();
    // An empty or absurdly-inflated reply is a malformed answer, not a fix —
    // never overwrite the respondent's words with it. Fall back to their text.
    if (!corrected || corrected.length > clamped.length * 2 + 200) return { status: "ready", text };
    return { status: "ready", text: corrected };
  } catch (error) {
    // Admin's refusal (no model, AI off, a limit, the signature) will not pass
    // on a retry; anything else (a timeout, an outage) might.
    const refusal = gatewayRefusal(error);
    if (refusal) return { status: "unavailable", reason: refusal };
    return { status: "unavailable", reason: "provider_error" };
  }
}
