import { and, desc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { auditEvents, users } from "@/db/schema";

/**
 * Read from the audit trail, not the timeline, which is keyed on the contact and which a rep may delete.
 * Conversion and disqualification write their own action names, so all three are needed.
 */
const STAGE_ACTIONS = ["lead.stage_changed", "lead.converted", "lead.disqualified"] as const;

export interface LeadStageMove {
  /** What a later move back names in `detail.undoes`. */
  id: string;
  at: Date;
  /** null when the writer did not record one. */
  from: string | null;
  to: string;
  /** Null for a move no human made; see `source`. */
  actorUserId: string | null;
  actorName: string | null;
  /** What caused an automatic move (`calendar`, `arctic`); null when a person made it. */
  source: string | null;
  /** Whatever else the mover recorded. */
  detail: Record<string, unknown>;
}

/** jsonb is whatever was written: read it, never cast it. */
function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export async function leadStageHistory(
  db: DbOrTx,
  leadId: string,
  limit = 50,
): Promise<LeadStageMove[]> {
  const rows = await db
    .select({ event: auditEvents, actorName: users.name })
    .from(auditEvents)
    .leftJoin(users, eq(users.id, auditEvents.actorUserId))
    .where(
      and(
        eq(auditEvents.entityType, "lead"),
        eq(auditEvents.entityId, leadId),
        inArray(auditEvents.action, STAGE_ACTIONS as unknown as string[]),
      ),
    )
    // created_at alone is not a total order: one transaction writes several rows at the same now().
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(limit);

  return rows.map(({ event, actorName }) => {
    const after = asObject(event.after);
    const { status, source, ...detail } = after;
    return {
      id: event.id,
      at: event.createdAt,
      from: asString(asObject(event.before).status),
      to: asString(status) ?? "",
      actorUserId: event.actorUserId,
      actorName: actorName ?? null,
      source: asString(source),
      detail,
    };
  });
}
