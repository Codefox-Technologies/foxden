import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { auditEvents, users } from "@/db/schema";

/**
 * Every stage a lead has been at, and what put it there.
 *
 * The timeline already shows stage lines, but it is keyed on the CONTACT, so a
 * person with two leads shows both leads' moves in one list with no way to tell
 * them apart — and it is the activity table, which a rep may delete. The audit
 * trail is the durable record the reports trust, it is indexed by
 * (entity_type, entity_id), and it is the only place that can answer "who set
 * this, and when" for a lead that has since converted.
 *
 * Three actions make up a lead's stage history: conversion and disqualification
 * are terminal moves and write their own action names, so reading only
 * `lead.stage_changed` would stop the story one move early.
 */
const STAGE_ACTIONS = ["lead.stage_changed", "lead.converted", "lead.disqualified"] as const;

export interface LeadStageMove {
  /** The audit row's id: what a later move back names in `detail.undoes`. */
  id: string;
  at: Date;
  /** The stage it came from; null when the writer did not record one. */
  from: string | null;
  to: string;
  /** Null for a move no human made — see `source`. */
  actorUserId: string | null;
  actorName: string | null;
  /**
   * What caused an automatic move (`calendar`, `arctic`), or null when a person
   * made it. This is the field that separates the two forever: it is written
   * into the audit row's `after` and nothing can rewrite it afterwards.
   */
  source: string | null;
  /** Whatever else the mover recorded — the event id, the meeting's time. */
  detail: Record<string, unknown>;
}

/** jsonb is whatever was written. Read it, never cast it. */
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
    // created_at alone is not a total order: one transaction writes several rows
    // at the same now(). The id breaks the tie.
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


/**
 * Every lead stage move Fennec made on its own, with its `source`, and whether
 * a human undid it: the calendar's ('calendar', 'arctic') and, since Bastian's
 * PRD of 5 October, the outreach moves (`leads/outreach.ts`: 'cloudtalk-call',
 * 'cape-call', 'manual-call', 'email-sent', 'logged-email', 'gmail-sync', 'gmail-import',
 * 'outlook-sync', 'outlook-import',
 * 'linkedin', and the Contacted check's 'contacted-check'). Read it per source.
 *
 * For the calendar it is week one's one direct piece of evidence that the
 * email match is picking the right lead: a rep who has to correct an automatic
 * move is telling you it was wrong. Near zero is healthy; anything else means
 * the matching is off, and that is worth knowing on the Tuesday rather than
 * from the Friday numbers.
 *
 * The reversal is the FIRST human `lead.stage_changed` on the same lead within
 * 48 hours after the automatic one. A human move is one with an actor and no
 * `source`: the two together are what separate the calendar's rows from a rep's
 * forever, and no migration can reach jsonb to blur them later.
 */
export interface AutomaticMove {
  at: Date;
  leadId: string;
  from: string | null;
  to: string;
  source: string;
  /** When a rep put it back, and who. Null while it stands. */
  reversedAt: Date | null;
  reversedTo: string | null;
  reversedBy: string | null;
}

export async function automaticStageMoves(
  db: DbOrTx,
  opts: { days?: number; reversedOnly?: boolean; limit?: number } = {},
): Promise<AutomaticMove[]> {
  const days = opts.days ?? 7;
  const limit = Math.min(opts.limit ?? 200, 500);
  const rows = await db.execute(sql`
    SELECT a.created_at            AS at,
           a.entity_id             AS lead_id,
           a.before->>'status'     AS from_status,
           a.after->>'status'      AS to_status,
           a.after->>'source'      AS source,
           r.created_at            AS reversed_at,
           r.after->>'status'      AS reversed_to,
           u.name                  AS reversed_by
      FROM audit_events a
      LEFT JOIN LATERAL (
        SELECT h.created_at, h.after, h.actor_user_id
          FROM audit_events h
         WHERE h.action = 'lead.stage_changed'
           AND h.entity_type = 'lead'
           AND h.entity_id = a.entity_id
           AND h.actor_user_id IS NOT NULL
           AND h.after->>'source' IS NULL
           AND h.created_at > a.created_at
           AND h.created_at <= a.created_at + interval '48 hours'
         ORDER BY h.created_at ASC, h.id ASC
         LIMIT 1
      ) r ON TRUE
      LEFT JOIN users u ON u.id = r.actor_user_id
     WHERE a.action = 'lead.stage_changed'
       AND a.entity_type = 'lead'
       AND a.after->>'source' IS NOT NULL
       AND a.created_at >= now() - make_interval(days => ${days})
       ${opts.reversedOnly ? sql`AND r.created_at IS NOT NULL` : sql``}
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT ${limit}
  `);

  return (rows as unknown as Array<Record<string, unknown>>).map((r) => ({
    at: new Date(String(r.at)),
    leadId: String(r.lead_id),
    from: asString(r.from_status),
    to: asString(r.to_status) ?? "",
    source: asString(r.source) ?? "",
    reversedAt: r.reversed_at ? new Date(String(r.reversed_at)) : null,
    reversedTo: asString(r.reversed_to),
    reversedBy: asString(r.reversed_by),
  }));
}
