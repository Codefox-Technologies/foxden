import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import type { AiEvaluationRecord } from "./types";

// Bumped whenever a change to evals/assistance-cases.json alters what an
// existing case measures; purely additive cases whose new behaviour is off by
// default (e.g. the conversation-policy cases, version 2) do not bump it, so a
// recorded evaluation stays valid for inboxes that leave the flags off. Cases
// for behaviour that is on by default do bump it, since an older record never
// measured what every inbox now does: version 3 adds the non-English cases,
// whose query rewrite runs on every instance. The evaluation CLI refuses a
// corpus at any other version, and only a record at this version gates.
export const ASSISTANCE_CORPUS_VERSION = 3;

// The gate for auto mode is a recorded live evaluation on this instance. Only
// the evaluation CLI writes here, and only in live mode; fixture runs never do.
// `model` is the model that served the evaluation's reply calls, null when the
// completions named none: the evidence an Admin owner marks that model evaluated
// on (Admin → AI), since Admin's answer, not this row, decides which model
// may reply to visitors.
export async function recordEvaluation(db: Database, input: { provider: "admin"; model?: string | null; cases: number; passed: number; providerCalls: number; corpusVersion: number; reportPath: string | null }): Promise<AiEvaluationRecord> {
  const id = randomUUID();
  const rows = await db.execute(sql`
    insert into ai_evaluations (id, mode, provider, model, cases, passed, provider_calls, corpus_version, report_path)
    values (${id}, 'live', ${input.provider}, ${input.model ?? null}, ${input.cases}, ${input.passed}, ${input.providerCalls}, ${input.corpusVersion}, ${input.reportPath})
    returning id, ran_at, provider, model, cases, passed`);
  return record(rows[0]);
}

export async function latestPassingEvaluation(db: Database, provider: string, windowDays = 30): Promise<AiEvaluationRecord | null> {
  const rows = await db.execute(sql`
    select id, ran_at, provider, model, cases, passed from ai_evaluations
    where provider = ${provider} and passed = cases and corpus_version = ${ASSISTANCE_CORPUS_VERSION}
      and ran_at >= now() - (${windowDays} || ' days')::interval
    order by ran_at desc limit 1`);
  return rows[0] ? record(rows[0]) : null;
}

function record(row: Record<string, unknown>): AiEvaluationRecord {
  return { id: String(row.id), ranAt: new Date(row.ran_at as string).toISOString(), provider: String(row.provider), model: row.model == null ? null : String(row.model), cases: Number(row.cases), passed: Number(row.passed) };
}
