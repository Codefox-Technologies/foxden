/**
 * Ask's log (0040, `ask_answers`): ids and counts, never a question or an answer (question 7).
 *
 * - **Begun** before anything is read or sent, as `working`, under a transaction lock on the asker, so the per-minute
 *   limit counts asks still in flight: ten asks sent at once get `LIBRARY_ASK_PER_MINUTE` rows, and the rest are
 *   refused before they reach the model. A refused ask writes no row.
 * - **Finished** with the outcome, the tiers used, the versions sent and those the answer cited, and the gateway's
 *   token and latency figures.
 * - **Kept** for `LIBRARY_ASK_LOG_DAYS`: each new row removes the organisation's rows older than that.
 */
import { randomId } from "@codefox/shared/ids/index.ts";
import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { askAnswers, type AskOutcome } from "@/lib/db/schema";
import { alphabet } from "@/lib/ids";

/** An answer's id, `ans_` and sixteen of Library's id characters (lib/ids.ts's shape). */
const answerId = () => `ans_${randomId(16, alphabet)}`;

export interface Begin {
  organisationId: string;
  askerId: string;
  spaceId: string | null;
  followUp: boolean;
}

/** Starts an ask: its row, or null when the asker has asked `perMinute` times in the last minute. */
export async function beginAsk(db: DbOrTx, ask: Begin, limits: { perMinute: number; logDays: number }): Promise<string | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`ask:${ask.askerId}`}))`);
    const [recent] = (await tx.execute(sql`
      SELECT count(*)::int AS n FROM ask_answers
       WHERE organisation_id = ${ask.organisationId} AND asker_id = ${ask.askerId} AND asked_at > now() - interval '1 minute'`)) as unknown as Array<{ n: number }>;
    if ((recent?.n ?? 0) >= limits.perMinute) return null;
    await tx.execute(sql`DELETE FROM ask_answers WHERE organisation_id = ${ask.organisationId} AND asked_at < now() - make_interval(days => ${limits.logDays})`);
    const id = answerId();
    await tx.insert(askAnswers).values({ id, organisationId: ask.organisationId, askerId: ask.askerId, spaceId: ask.spaceId, followUp: ask.followUp, outcome: "working" });
    return id;
  });
}

export interface Finish {
  outcome: Exclude<AskOutcome, "working">;
  tiers: Array<"fast" | "best">;
  sent: string[];
  cited: string[];
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
}

export async function finishAsk(db: DbOrTx, id: string, f: Finish): Promise<void> {
  await db
    .update(askAnswers)
    .set({
      outcome: f.outcome,
      tiers: [...new Set(f.tiers)],
      sentVersionIds: [...new Set(f.sent)],
      citedVersionIds: [...new Set(f.cited)],
      inputTokens: f.inputTokens,
      outputTokens: f.outputTokens,
      latencyMs: Math.round(f.latencyMs),
    })
    .where(eq(askAnswers.id, id));
}

/** One of the asker's own answers, or null: nobody else's is ever found. */
export async function ownAnswer(db: DbOrTx, asker: { id: string; organisationId: string }, id: string, opts: { lock?: boolean } = {}) {
  const q = db
    .select()
    .from(askAnswers)
    .where(and(eq(askAnswers.id, id), eq(askAnswers.organisationId, asker.organisationId), eq(askAnswers.askerId, asker.id)));
  const [row] = opts.lock ? await q.for("update") : await q;
  return row ?? null;
}
