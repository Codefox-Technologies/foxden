/**
 * Ask (design §13.2): a question answered only from pages the asker can open, each claim cited to the
 * passage it came from.
 *
 * 1. Refused before anything is read: AI off on this box, Ask switched off for the organisation, a space asked in
 *    that the asker cannot read or that Ask may not read, or the asker's per-minute rate (lib/ask/log.ts).
 * 2. A follow-up's search is one `fast` call over the earlier questions and the new one (never an answer).
 * 3. The pages are found (lib/ask/retrieve.ts), and read again as the asker into numbered passages
 *    (lib/ask/context.ts, the one door to the payload). `onReading` hears which pages it reads, and which it left out
 *    for a flagged credential, before the model is asked.
 * 4. One `best` call answers claims to a schema; each quote is checked against its passage (lib/ask/cite.ts).
 * 5. The log keeps ids and counts only: which versions were sent and cited, the tiers, the gateway's figures.
 *
 * Only lib/ask/** reaches `llmClient` (lib/ai/door.test.ts), and through it Admin's gateway by tier with the asker
 * named. Each call is made as the brain makes its own (lib/ai/complete.ts): low effort
 * through the gateway, a deadline that follows the ceiling, and a cut-off or empty answer asked once more with twice
 * the ceiling. Nothing of an answer has reached the reader by then (only the pages being read), so asking again
 * shows them nothing twice. A failure says which it was (`failure`, beside `reason`).
 */
import { llmClient } from "@/lib/ai/client";
import { completeAskingAgain, type AiFailure } from "@/lib/ai/complete";
import { AI_OFF } from "@/lib/ai/mode";
import { askLimits, env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import type { LinkEnd } from "@/lib/links/queries";
import { count } from "@/lib/ops/counters";
import { getSpace, type Viewer } from "@/lib/spaces/access";
import { ASK_READS_OFF_WORDS, askReads } from "@/lib/suite/settings";
import { checkClaims, readClaims, type Claim } from "./cite";
import { answerRequest, buildContext, searchRequest, type ModelRequest } from "./context";
import { ASK_FAILURE_WORDS, ASK_WORDS, askUnavailable } from "./limits";
import { beginAsk, finishAsk } from "./log";
import { retrieve } from "./retrieve";

/** The longest question, and the most earlier questions a follow-up carries. */
export const MAX_QUESTION_CHARS = 1000;
export const MAX_EARLIER = 5;

export interface AskInput {
  question: string;
  /** The conversation's earlier questions, oldest first. Never their answers. */
  earlier?: string[];
  /** Asked in one space; absent for every space the asker can read. */
  spaceId?: string | null;
}

export type Refusal = "ai-off" | "switched-off" | "space" | "space-off" | "too-many" | "limited" | "unavailable" | "invalid";

export type AskResult =
  | { type: "answer"; answerId: string; claims: Claim[]; reading: LinkEnd[]; flagged: LinkEnd[] }
  | { type: "nothing"; answerId: string; message: string; closest: LinkEnd[]; flagged: LinkEnd[] }
  /** `failure`, when the model call failed: why, finer than `reason` (which stays `limited` or `unavailable`). */
  | { type: "refused"; reason: Refusal; message: string; failure?: AiFailure };

export interface AskDeps {
  env?: Env;
  fetchImpl?: typeof fetch;
  /** Hears the pages being read, and those left out, before the model is asked. */
  onReading?: (reading: { pages: LinkEnd[]; flagged: LinkEnd[] }) => void;
}

const refused = (reason: Refusal, message: string): AskResult => ({ type: "refused", reason, message });

function readSearch(reply: string): string | null {
  try {
    const said = (JSON.parse(reply) as { search?: unknown }).search;
    return typeof said === "string" && said.trim() ? said.trim() : null;
  } catch {
    return null;
  }
}

export async function ask(db: DbOrTx, asker: Viewer, input: AskInput, deps: AskDeps = {}): Promise<AskResult> {
  const e = deps.env ?? env();
  const limits = askLimits(e);
  const question = input.question.trim();
  const earlier = (input.earlier ?? []).map((q) => q.trim().slice(0, MAX_QUESTION_CHARS)).filter(Boolean).slice(-MAX_EARLIER);
  if (!question || question.length > MAX_QUESTION_CHARS) return refused("invalid", `Ask a question of 1 to ${MAX_QUESTION_CHARS} characters.`);

  const off = await askUnavailable(db, asker.organisationId, e);
  if (off) return refused(off, off === "ai-off" ? AI_OFF : ASK_WORDS.switchedOff);
  const spaceId = input.spaceId ?? null;
  if (spaceId) {
    if (!(await getSpace(db, asker, { id: spaceId }))) return refused("space", "There is no space with that id that you can open.");
    if (!(await askReads(db, spaceId))) return refused("space-off", ASK_READS_OFF_WORDS);
  }

  const answerId = await beginAsk(db, { organisationId: asker.organisationId, askerId: asker.id, spaceId, followUp: earlier.length > 0 }, limits);
  if (!answerId) {
    count("ask.limited");
    return refused("too-many", ASK_WORDS.tooMany(limits.perMinute));
  }

  const ai = llmClient(asker, { env: e, fetchImpl: deps.fetchImpl });
  const spent = { tiers: [] as Array<"fast" | "best">, sent: [] as string[], inputTokens: 0, outputTokens: 0, latencyMs: 0 };
  // Every attempt's tokens are counted, as the gateway said them (a failed one's too, where it said), and its tier.
  const call = async (tier: "fast" | "best", request: ModelRequest, maxTokens: number) => {
    const done = await completeAskingAgain(ai, { tier, maxTokens, ...request }, {
      label: `[ask] answer ${answerId}`,
      after: (usage) => {
        spent.tiers.push(tier);
        spent.inputTokens += usage.inputTokens ?? 0;
        spent.outputTokens += usage.outputTokens ?? 0;
      },
    });
    if (done.ok) spent.latencyMs += done.answer.latencyMs;
    return done;
  };
  const failed = async (failure: AiFailure): Promise<AskResult> => {
    const outcome = failure === "limited" ? "limited" : "unavailable";
    count(outcome === "limited" ? "ask.limited" : "ask.unavailable");
    await finishAsk(db, answerId, { outcome, cited: [], ...spent });
    return { type: "refused", reason: outcome, message: ASK_FAILURE_WORDS[failure], failure };
  };

  let search = question;
  if (earlier.length) {
    const said = await call("fast", searchRequest(earlier, question), 200);
    if (!said.ok) return failed(said.failure);
    // A reply not of the shape asked for searches with the question as asked.
    const rewritten = readSearch(said.answer.text);
    if (rewritten) search = rewritten.slice(0, MAX_QUESTION_CHARS);
  }

  const scope = { spaceId };
  const context = await buildContext(db, asker, await retrieve(db, asker, search, scope, limits), search, scope, limits);
  const reading = context.passages.map((p) => p.page);
  if (context.flagged.length) count("ask.flagged_left_out", context.flagged.length);
  deps.onReading?.({ pages: reading, flagged: context.flagged });

  const nothing = async (): Promise<AskResult> => {
    count("ask.nothing");
    await finishAsk(db, answerId, { outcome: "nothing", cited: [], ...spent });
    return { type: "nothing", answerId, message: ASK_WORDS.nothing, closest: reading, flagged: context.flagged };
  };
  if (!context.passages.length) return nothing();

  spent.sent = context.passages.map((p) => p.versionId);
  const reply = await call("best", answerRequest(question, earlier, context.passages), limits.answerTokens);
  if (!reply.ok) return failed(reply.failure);
  const claims = checkClaims(readClaims(reply.answer.text) ?? [], context.passages);
  if (!claims.length) return nothing();
  count("ask.answered");
  await finishAsk(db, answerId, { outcome: "answered", cited: claims.flatMap((c) => c.citations.map((x) => x.versionId)), ...spent });
  return { type: "answer", answerId, claims, reading, flagged: context.flagged };
}
