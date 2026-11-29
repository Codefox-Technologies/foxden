import { sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/lib/db/client";
import { consultOnlyLegSql } from "@/lib/engine/consult";
import type { WrapupDraft } from "./draft-types";
import { hintOf } from "./summary";
import { outcomeSetByLogName } from "@/lib/campaigns/outcome-sets";
import { findOutcome } from "@/lib/campaigns/builtin";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";
import { prefillable } from "./acceptance";

/**
 * The wrap-up's AI draft (plan 05 A3), read on the busy console's existing status poll — never a poll of its own.
 * The agent never waits for it (D20: it often lands after a quick save, and the summary still lands on the call).
 *
 * Scoped like the wrap-up itself: only an agent who had a leg on the call (not one who only consulted) gets its draft.
 * `none` is "nothing is coming" — AI or summaries off, no recording, kept from AI, or failed — and the wrap-up then
 * shows nothing at all; `pending` is on its way, with how long it usually takes from hang-up on this tenant's calls.
 */

/** Hang-up to draft, the median of this tenant's last 50 summaries, to the nearest 5 s; null under 3 of them. */
export async function typicalDraftSeconds(q: DbOrTx, tenantId: string): Promise<number | null> {
  const [row] = await q.execute<{ n: number; p50: number | null }>(sql`SELECT count(*)::int AS n,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM a.created_at - i.closed_at)) AS p50
    FROM (SELECT * FROM call_analyses WHERE tenant_id = ${tenantId} ORDER BY created_at DESC LIMIT 50) a
    JOIN interactions i ON i.id = a.interaction_id WHERE i.closed_at IS NOT NULL AND a.created_at >= i.closed_at`);
  if (!row || row.n < 3 || row.p50 === null) return null;
  return Math.max(5, Math.round(Number(row.p50) / 5) * 5);
}

/**
 * A ready draft carries what AI wrote about the call, so serving it is access-logged (`call.ai_draft_view`, review 7c
 * M-7) like call detail's transcript read. The console stops asking once it has a ready draft, so it is one row per
 * wrap-up (another after a reload).
 */
export async function wrapupDraft(userId: string, interactionId: string, meta: RequestMeta = { ip: null, userAgent: null }): Promise<WrapupDraft> {
  const [f] = await db.execute<{ tenant_id: string; direction: string; mine: boolean; transcribe: boolean | null; summarise: boolean | null;
    recorded: boolean; segment_id: string | null; import_state: string | null; ai_state: string | null }>(sql`
    SELECT i.tenant_id, i.direction,
      EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id WHERE l.interaction_id = i.id AND l.role = 'agent'
        AND s.user_id = ${userId} AND NOT ${consultOnlyLegSql(sql`l.id`)}) AS mine,
      p.transcribe, p.summarise,
      EXISTS (SELECT 1 FROM recordings r WHERE r.interaction_id = i.id AND r.state IN ('capturing', 'paused', 'stopped', 'imported')) AS recorded,
      g.id AS segment_id, g.import_state, ca.state AS ai_state
    FROM interactions i LEFT JOIN ai_policies p ON p.tenant_id = i.tenant_id
      LEFT JOIN LATERAL (SELECT s.* FROM recordings r JOIN recording_segments s ON s.recording_id = r.id WHERE r.interaction_id = i.id
        ORDER BY s.created_at DESC LIMIT 1) g ON TRUE
      LEFT JOIN call_ai ca ON ca.segment_id = g.id
    WHERE i.id = ${interactionId}`);
  if (!f?.mine || !f.transcribe || !f.summarise) return { state: "none" };
  const pending = async (): Promise<WrapupDraft> => ({ state: "pending", typicalSeconds: await typicalDraftSeconds(db, f.tenant_id) });
  if (!f.segment_id) return f.recorded ? pending() : { state: "none" };
  if (!f.ai_state) return f.import_state === "pending" ? pending() : { state: "none" };
  if (["queued", "transcribing", "analysing"].includes(f.ai_state)) return pending();
  if (f.ai_state !== "ready") return { state: "none" };
  const [a] = await db.execute<{ id: string; model: string; summary: string[] | null; follow_up: string | null; suggested_outcome: string | null;
    outcome_confidence: string | null; flags: string[]; outcome_set: string; prompt_version: string }>(sql`
    SELECT a.id, a.model, a.summary, a.follow_up, a.suggested_outcome, a.outcome_confidence::text, a.flags, a.outcome_set, a.prompt_version
    FROM call_analyses a JOIN LATERAL (SELECT id FROM transcripts WHERE segment_id = ${f.segment_id} ORDER BY revision DESC LIMIT 1) t ON t.id = a.transcript_id
    WHERE a.deleted_at IS NULL`);
  if (!a?.summary) return { state: "none" };
  // The set the analysis was asked in (plan 03 P7: a campaign call's own), as the log named it.
  const set = await outcomeSetByLogName(db, a.outcome_set);
  const hint = hintOf(a, set ?? (f.direction === "outbound" ? "outbound" : "inbound"));
  // §2.5: pre-filled only where this outcome passed the acceptance script for this set, model and prompt — and never an
  // outcome that does something when saved (review 7c M-6), gate row or not.
  const def = hint && set ? findOutcome(set.definition, hint.outcome)?.def : null;
  const [gate] = hint && def && prefillable(def.flags) ? await db.execute<{ id: string }>(sql`SELECT id FROM outcome_prefill_gates WHERE tenant_id = ${f.tenant_id}
    AND outcome_set_version = ${a.outcome_set} AND outcome = ${hint.outcome} AND model = ${a.model} AND prompt_version = ${a.prompt_version} LIMIT 1`) : [];
  await logAccess(db, { userId, action: "call.ai_draft_view", subject: `call:${interactionId}`, meta, detail: { analysisId: a.id } });
  return { state: "ready", analysisId: a.id, summary: a.summary, followUp: a.follow_up, hint, prefill: !!gate, model: a.model };
}
