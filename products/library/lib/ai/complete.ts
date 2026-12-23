/**
 * One model call, for the brain and Ask alike. It never throws for a failed call: it answers which failure
 * it was ({@link AiFailure}). What a hook throws (the brain's cap) goes on up. A failed call logs the
 * gateway's code, never the model's words.
 * - Low effort unless the caller names another: a model that thinks spends its output ceiling on thinking
 * first.
 * - Each call waits as long as Admin would for its `maxTokens`, so Library never gives up on an answer
 * still being billed for.
 * - A cut-off or empty answer is asked once more with twice the ceiling, an empty one at low effort. Never
 * more than once, never for anything else (Admin's 429 above all), and not when Admin held the call to
 * less than asked, since it would do so again. When the second call fails too, the first failure is the
 * one reported.
 * - Long writing is asked for as plain text: a whole page inside a JSON string comes back unreadable.
 * Without a schema a cut-off answer comes back `truncated`, unless {@link CompleteHooks.whole} makes it a
 * failure. It is not asked again: `LIBRARY_ASK_PAGE_TOKENS` is already almost the most Admin allows a
 * call.
 */
import type { DetailedCompletion } from "@codefox/shared/ai";
import { AiError, type LibraryCompletion, type LibraryLlm } from "./client";

/** Why a model call failed: the brain keeps it (0075's `ai_failure`), and Ask says it to the reader. */
export type AiFailure = "cut-off" | "empty" | "wrong-shape" | "refused" | "limited" | "unreachable";

/** What the gateway said a call took; a failed call carries it only where the gateway answered 2xx. */
type CallUsage = { inputTokens?: number; outputTokens?: number };

export type Completed = { ok: true; answer: DetailedCompletion } | { ok: false; failure: AiFailure };

/** How long a call may take to write `maxTokens`: Admin's `timeoutForOutputBudget` (60 s and 30 ms a token, at most 5 minutes). */
const deadlineMs = (maxTokens: number) => Math.min(300_000, 60_000 + maxTokens * 30);

/** Why a call failed. Admin answers 429 for its limit (`admin_429:<code>`), and relays an empty answer from its own model as a 502 whose code says so (`admin_502:anthropic_empty_response`). */
function aiFailureOf(err: unknown): AiFailure {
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
 * Takes off the code fence a model sometimes puts round the whole answer. Only a fence that names the
 * page's own kind or, unnamed, holds no fence inside it: a page that begins with one code block and ends
 * with another is left as it is.
 */
function unfenced(text: string): string {
  const said = text.trim();
  const whole = /^(`{3,}|~{3,})[ \t]*([\w-]*)[ \t]*\n([\s\S]*?)\n?\1$/.exec(said);
  if (!whole) return said;
  const [, mark, kind, inside] = whole as unknown as [string, string, string, string];
  const named = /^(markdown|md|html)$/i.test(kind);
  const fenceInside = inside.split("\n").some((line) => line.trimStart().startsWith(mark.slice(0, 3)));
  return named || (kind === "" && !fenceInside) ? inside.trim() : said;
}

/** Unfenced and, for a model that answered `{ "<key>": "…" }` although asked not to, that string. */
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
  label: string;
  /** Before each attempt (the brain's step, which throws at the run's cap). */
  before?: () => Promise<void>;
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
