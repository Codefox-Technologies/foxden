import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import type { TranscriptChannel } from "@/lib/db/schema/ai";
import { outcomeLabels } from "@/lib/db/schema/ai";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { newId } from "@/lib/ids";
import { callOutcomeSet } from "@/lib/campaigns/outcome-sets";
import { outcomeCodes } from "@/lib/campaigns/builtin";
import { lanesOf } from "@/lib/calls/transcript";
import type { LabelCall } from "./draft-types";

/**
 * Blind outcome labels (plan 05 A2/A4, §2.5): a lead reads a call's transcript — and only that — and says how it
 * ended. Nothing that could anchor them is sent: not the AI's summary or suggestion, not the outcome the agent saved,
 * not who took the call. A lead never labels a call they took (they saw the hint), and labels each call once. These
 * labels are what `scripts/ai-eval/outcome-acceptance.ts` measures the hint against; agents' saved outcomes never are.
 *
 * The calls offered are ones with a live transcript and a summary to measure, in a fixed order per lead that is not
 * the order they happened in (so a lead does not label one afternoon's run of similar calls).
 */
export const UNCLEAR = "unclear";

export async function nextToLabel(lead: { id: string }, tenantId: string, meta: RequestMeta): Promise<{ call: LabelCall | null; done: { mine: number; total: number } }> {
  const [r] = await db.execute<{ interaction_id: string; direction: string; started_at: Date; closed_at: Date | null; segment_id: string;
    transcript_id: string; channels: TranscriptChannel[] }>(sql`
    SELECT i.id AS interaction_id, i.direction, i.started_at, i.closed_at, t.segment_id, t.id AS transcript_id, t.channels
    FROM call_analyses a JOIN transcripts t ON t.id = a.transcript_id JOIN interactions i ON i.id = a.interaction_id
    WHERE a.tenant_id = ${tenantId} AND a.deleted_at IS NULL AND t.deleted_at IS NULL
      AND t.revision = (SELECT max(revision) FROM transcripts WHERE segment_id = t.segment_id)
      AND NOT EXISTS (SELECT 1 FROM outcome_labels l WHERE l.interaction_id = i.id AND l.labelled_by = ${lead.id})
      AND NOT EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id WHERE l.interaction_id = i.id AND s.user_id = ${lead.id})
    ORDER BY md5(i.id || ${lead.id}) LIMIT 1`);
  const [counts] = await db.execute<{ mine: number; total: number }>(sql`SELECT count(*) FILTER (WHERE labelled_by = ${lead.id})::int AS mine,
    count(*)::int AS total FROM outcome_labels WHERE tenant_id = ${tenantId}`);
  const done = { mine: counts?.mine ?? 0, total: counts?.total ?? 0 };
  if (!r) return { call: null, done };
  const set = r.direction === "outbound" ? "outbound" : "inbound";
  // Plan 03 P7: the call's own outcome set (a campaign call's, in the version it was dialled under).
  const outcomes = await callOutcomeSet(db, { id: r.interaction_id, direction: r.direction });
  // Reading the transcript to label it is a transcript view (`03` §4).
  await logAccess(db, { userId: lead.id, action: "call.transcript_view", subject: `call:${r.interaction_id}`, meta, detail: { transcriptId: r.transcript_id, blind: true } });
  return { done, call: { interactionId: r.interaction_id, transcriptId: r.transcript_id, segmentId: r.segment_id, startedAt: new Date(r.started_at).toISOString(),
    durationMs: r.closed_at ? new Date(r.closed_at).getTime() - new Date(r.started_at).getTime() : null, direction: set, outcomeSet: outcomes.logName,
    outcomes: outcomes.definition.groups.flatMap(g => g.outcomes.map(o => ({ value: o.code, label: o.label }))), lanes: lanesOf(r.channels) } };
}

export type SaveLabelResult = { status: "saved"; id: string } | { status: "refused"; reason: "not_found" | "took_the_call" | "wrong_outcome_set" | "already_labelled" };

export async function saveLabel(lead: { id: string }, tenantId: string, input: { interactionId: string; transcriptId: string; outcome: string },
  meta: RequestMeta): Promise<SaveLabelResult> {
  return db.transaction(async tx => {
    const [r] = await tx.execute<{ direction: string; segment_id: string; took: boolean }>(sql`
      SELECT i.direction, t.segment_id,
        EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id WHERE l.interaction_id = i.id AND s.user_id = ${lead.id}) AS took
      FROM transcripts t JOIN interactions i ON i.id = t.interaction_id
      WHERE t.id = ${input.transcriptId} AND t.interaction_id = ${input.interactionId} AND t.tenant_id = ${tenantId} AND t.deleted_at IS NULL`);
    if (!r) return { status: "refused", reason: "not_found" } as const;
    if (r.took) return { status: "refused", reason: "took_the_call" } as const;
    const set = await callOutcomeSet(tx, { id: input.interactionId, direction: r.direction });
    if (input.outcome !== UNCLEAR && !outcomeCodes(set.definition).includes(input.outcome)) return { status: "refused", reason: "wrong_outcome_set" } as const;
    const id = newId("olb");
    const inserted = await tx.insert(outcomeLabels).values({ id, tenantId, interactionId: input.interactionId, segmentId: r.segment_id,
      transcriptId: input.transcriptId, outcomeSetVersion: set.logName, outcome: input.outcome, labelledBy: lead.id }).onConflictDoNothing().returning({ id: outcomeLabels.id });
    if (!inserted.length) return { status: "refused", reason: "already_labelled" } as const;
    // The label itself is an outcome value, never text; the access log says who labelled which call.
    await logAccess(tx, { userId: lead.id, action: "lead.outcome_label", subject: `call:${input.interactionId}`, meta, detail: { labelId: id } });
    return { status: "saved", id } as const;
  });
}
