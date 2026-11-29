import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";

/**
 * ES-16's supervisor worklist, read side: unresolved-execution records with
 * the command they are about and what the reconciler has seen. Read-only;
 * closing a record by a named person (`closed-by-operator`) is a later slice.
 *
 * `alert` restates RN-9 / ES-18 from the record's age, so a list consumer does
 * not need to know the schedule: `page` at 30 min for a chargeable effect,
 * `warn` from 5 min, otherwise `none`. A closed record carries no alert.
 */
export interface UnresolvedRow {
  id: string; disposition: string; commandId: string; operationId: string; interactionId: string | null;
  kind: string | null; commandState: string; failureReason: string | null; effectClass: string; chargeable: boolean;
  knowledgeState: string; submittedAt: string; lastEvidenceAt: string | null; ageMs: number;
  alert: "page" | "warn" | "none"; evidence: unknown[]; lookups: number;
}

export async function listUnresolved({ includeClosed = false, limit = 100 }: { includeClosed?: boolean; limit?: number } = {}): Promise<UnresolvedRow[]> {
  const rows = await db.execute<{ id: string; disposition: string; command_id: string; operation_id: string; interaction_id: string | null;
    kind: string | null; command_state: string; failure_reason: string | null; effect_class: string; chargeable: string; knowledge_state: string;
    submitted_at: Date; last_evidence_at: Date | null; age_ms: string; evidence: unknown[]; lookups: number }>(sql`
    SELECT u.id, u.disposition, u.command_id, u.operation_id, u.interaction_id, c.desired_effect->>'kind' AS kind, c.state AS command_state,
      c.failure_reason, u.effect_class, u.chargeable, u.knowledge_state, u.submitted_at, u.last_evidence_at, u.evidence,
      (extract(epoch FROM clock_timestamp() - u.submitted_at) * 1000)::bigint AS age_ms,
      (SELECT count(*)::int FROM reconciliation_lookups l WHERE l.command_id = u.command_id) AS lookups
    FROM unresolved_executions u JOIN commands c ON c.id = u.command_id
    WHERE ${includeClosed ? sql`TRUE` : sql`u.disposition = 'open'`}
    ORDER BY u.disposition = 'open' DESC, u.submitted_at LIMIT ${Math.max(1, Math.min(limit, 500))}`);
  return rows.map(r => {
    const ageMs = Number(r.age_ms), chargeable = r.chargeable === "yes", open = r.disposition === "open";
    return { id: r.id, disposition: r.disposition, commandId: r.command_id, operationId: r.operation_id, interactionId: r.interaction_id,
      kind: r.kind, commandState: r.command_state, failureReason: r.failure_reason, effectClass: r.effect_class, chargeable,
      knowledgeState: r.knowledge_state, submittedAt: new Date(r.submitted_at).toISOString(),
      lastEvidenceAt: r.last_evidence_at ? new Date(r.last_evidence_at).toISOString() : null, ageMs,
      alert: !open ? "none" : chargeable && ageMs >= 1_800_000 ? "page" : ageMs >= 300_000 ? "warn" : "none",
      evidence: r.evidence, lookups: r.lookups };
  });
}
