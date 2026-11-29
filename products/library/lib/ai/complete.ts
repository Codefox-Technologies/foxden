/**
 * One model call the way Library makes it, for the brain (lib/brain/ai.ts) and Ask (lib/ask/answer.ts) alike.
 * Learnt from production: a model that thinks
 * spends its output ceiling on thinking before it writes, so an answer came back cut off or empty, and every failure
 * was reported as an outage.
 *
 * - **Low effort through Admin's gateway** unless the caller names another for its task (the gardener's catch-up asks
 *   medium, lib/brain/garden/run.ts `CATCH_UP_EFFORT`); Admin passes it on only to a model that takes it.
 * - **Patience to match the ceiling:** each call waits as long as Admin would for its `maxTokens`, so Library never gives
 *   up on an answer Admin is still being billed for.
 * - **A cut-off or empty answer is asked once more**, with twice the ceiling, and an empty one at low effort: a model
 *   that comes back empty at its ceiling spent it all thinking (production: a space's first overview
 *   at medium effort came back empty at 6000 and again at Admin's 8192, every day), so twice the ceiling alone would
 *   think as long again. Never more than once, and never for
 *   anything else (Admin's 429 above all). Not through the gateway when the cut-off stopped short of the ceiling asked
 *   for: Admin held it to less, and would hold twice the ceiling to the same, so a second call would be the first again.
 * - **Long writing is asked for as plain text, never a JSON string** (production: a whole page asked for
 *   as `{ markdown }` and `{ html }` came back from the real model as text Admin's client could not read as JSON, and
 *   both failed as wrong-shape though the model had answered in full). A call with no schema is never refused for
 *   being cut off: the answer comes back with `truncated` set, and the caller decides. One that is no use unless it is
 *   whole (a page of HTML) says so with {@link CompleteHooks.whole}, and its cut-off is a failed call. It is not asked
 *   again: a page's ceiling (`LIBRARY_ASK_PAGE_TOKENS`, 8000) is already all but the most Admin allows a call (8192),
 *   so twice it would be minutes more and the same page cut off at the same place.
 * - **The cause is named** ({@link AiFailure}) and each failed call logs one line with the gateway's code, never the
 *   model's words. When the second call fails for another reason (a model whose own cap refuses twice the ceiling),
 *   the first call's is the one reported: it is why there is no answer.
 *
 * It never throws for a failed call: it answers which failure it was. What a hook throws (the brain's cap) goes on up.
 */
import type { DetailedCompletion } from "@codefox/shared/ai";
import { AiError, type LibraryCompletion, type LibraryLlm } from "./client";

/** Why a model call failed: the brain keeps it (0075's `ai_failure`), and Ask says it to the reader. */
export type AiFailure = "cut-off" | "empty" | "wrong-shape" | "refused" | "limited" | "unreachable";

/** What the gateway said a call took; a failed call carries it only where the gateway answered 2xx. */
export type CallUsage = { inputTokens?: number; outputTokens?: number };

export type Completed = { ok: true; answer: DetailedCompletion } | { ok: false; failure: AiFailure };

/** How long a call may take to write `maxTokens`: Admin's `timeoutForOutputBudget` (60 s and 30 ms a token, at most 5 minutes). */
export const deadlineMs = (maxTokens: number) => Math.min(300_000, 60_000 + maxTokens * 30);

/** Why a call failed. Admin answers 429 for its limit (`admin_429:<code>`), and relays an empty answer from its own model as a 502 whose code says so (`admin_502:anthropic_empty_response`). */
export function aiFailureOf(err: unknown): AiFailure {
  if (/^admin_429(?::|$)/.test(err instanceof Error ? err.message : "")) return "limited";
  if (!(err instanceof AiError)) return "unreachable";
  const said = (kind: string) => err.kind === kind || err.message.endsWith(`_${kind}`);
  if (said("output_truncated")) return "cut-off";
  if (said("empty_response")) return "empty";
  if (said("schema_parse_failed")) return "wrong-shape";
  if (said("refusal")) return "refused";
  return "unreachable";
}

/**
 * A long answer asked for as plain text, as the model wrote it: without the code fence a model sometimes puts round
 * the whole of it, which is no part of the page. Only a fence that names the page's own kind (```markdown, ```md,
 * ```html) or, unnamed, holds no fence inside it: a page that begins with one code block and ends with another is
 * left as it is.
 */
export function unfenced(text: string): string {
  const said = text.trim();
  const whole = /^(`{3,}|~{3,})[ \t]*([\w-]*)[ \t]*\n([\s\S]*?)\n?\1$/.exec(said);
  if (!whole) return said;
  const [, mark, kind, inside] = whole as unknown as [string, string, string, string];
  const named = /^(markdown|md|html)$/i.test(kind);
  const fenceInside = inside.split("\n").some((line) => line.trimStart().startsWith(mark.slice(0, 3)));
  return named || (kind === "" && !fenceInside) ? inside.trim() : said;
}

/**
 * The long text of an answer asked for as plain text: unfenced and, for a model that answered `{ "<key>": "…" }`
 * anyway (it was asked not to), that string. Anything else is the text itself.
 */
export function plainAnswer(text: string, key: string): string {
  const said = unfenced(text);
  if (!said.startsWith("{")) return said;
  try {
    const inner = (JSON.parse(said) as Record<string, unknown>)[key];
    return typeof inner === "string" ? unfenced(inner) : said;
  } catch {
    return said;
  }
}

export interface CompleteHooks {
  /** Names the call in the log line, as `[brain] garden run brn_…`. */
  label: string;
  /** Before each attempt (the brain's step, which throws at the run's cap). */
  before?: () => Promise<void>;
  /** After each attempt: what the gateway said it took and, for a failed one, why. */
  after: (usage: CallUsage, failure?: AiFailure) => unknown;
  /** A plain-text answer (no schema) that stopped at its ceiling is a failed call, cut-off, and is not asked again: half of it is no use. */
  whole?: boolean;
}

export async function completeAskingAgain(client: LibraryLlm, { effort: asked, ...request }: LibraryCompletion, hooks: CompleteHooks): Promise<Completed> {
  let effort = { effort: asked ?? ("low" as const) };
  let maxTokens = request.maxTokens;
  let first: AiFailure | undefined;
  for (let attempt = 1; ; attempt++) {
    await hooks.before?.();
    let wholeCut = false;
    let answer;
    try {
      answer = await client.completeDetailed({ ...request, maxTokens, ...effort, timeoutMs: deadlineMs(maxTokens) });
      // The shared client's own code for a cut-off, so the log and the cause read the same whichever way it was found.
      wholeCut = hooks.whole === true && answer.truncated === true;
      if (wholeCut) throw new AiError(answer.provider, "output_truncated", `${answer.provider}_output_truncated`, undefined, answer.usage);
    } catch (err) {
      const failure = aiFailureOf(err);
      const usage: CallUsage = (err instanceof AiError && err.usage) || {};
      await hooks.after(usage, failure);
      // A cut-off writes up to the ceiling it was held to: short of ours, the gateway clamped it, and would clamp twice ours the same.
      const clamped = client.mode === "gateway" && failure === "cut-off" && usage.outputTokens !== undefined && usage.outputTokens < maxTokens;
      const again = attempt === 1 && (failure === "cut-off" || failure === "empty") && !clamped && !wholeCut;
      const said = first ?? failure;
      // An AiError's message is a code, never the model's or a vendor's words.
      const code = err instanceof AiError ? err.message : err instanceof Error ? err.name : "error";
      const next = again ? `; asking again with ${maxTokens * 2}${failure === "empty" ? " at low effort" : ""}` : clamped ? `; not asked again: the gateway held it to ${usage.outputTokens}` : wholeCut ? "; not asked again: a whole page has one ceiling" : said !== failure ? `; reporting the first call's ${said}` : "";
      console.warn(`${hooks.label}: model call failed (${failure}, ${code}, at most ${maxTokens} tokens)${next}`);
      if (!again) return { ok: false, failure: said };
      first = failure;
      maxTokens *= 2;
      if (failure === "empty") effort = { effort: "low" };
      continue;
    }
    await hooks.after({ inputTokens: answer.usage?.inputTokens, outputTokens: answer.usage?.outputTokens });
    return { ok: true, answer };
  }
}
