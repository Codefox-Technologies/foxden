import { sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/lib/db/client";
import { consultOnlyLegSql } from "@/lib/engine/consult";
import type { WrapupDraft } from "./draft-types";
import { hintOf } from "./summary";
import { outcomeSetByLogName } from "@/lib/campaigns/outcome-sets";
import { logAccess, type RequestMeta } from "@/lib/admin/access-log";

/** Never a poll of its own. Only an agent who had a leg on the call gets its draft, not one who only consulted. */

async function typicalDraftSeconds(q: DbOrTx, tenantId: string): Promise<number | null> {
  const [row] = await q.execute<{ n: number; p50: number | null }>(sql`SELECT count(*)::int AS n,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM a.created_at - i.closed_at)) AS p50
    FROM (SELECT * FROM call_analyses WHERE tenant_id = ${tenantId} ORDER BY created_at DESC LIMIT 50) a
    JOIN interactions i ON i.id = a.interaction_id WHERE i.closed_at IS NOT NULL AND a.created_at >= i.closed_at`);
  if (!row || row.n < 3 || row.p50 === null) return null;
  return Math.max(5, Math.round(Number(row.p50) / 5) * 5);
}

/** Serving a ready draft is access-logged: it carries what AI wrote about the call. */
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
  // The set the analysis was asked in, as the log named it.
  const set = await outcomeSetByLogName(db, a.outcome_set);
  const hint = hintOf(a, set ?? (f.direction === "outbound" ? "outbound" : "inbound"));
  await logAccess(db, { userId, action: "call.ai_draft_view", subject: `call:${interactionId}`, meta, detail: { analysisId: a.id } });
  return { state: "ready", analysisId: a.id, summary: a.summary, followUp: a.follow_up, hint, model: a.model };
}
