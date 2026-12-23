import { and, isNull, sql } from "drizzle-orm";
import { logAccessDecision } from "@codefox/shared/auth/grants.ts";
import { GROWTH_CALL_NOTE_MAX, type GrowthCallsRequest, type GrowthCallsResponse } from "@codefox/shared/contracts/growth-cape.ts";
import { decideAccess } from "@/lib/access/feed";
import { logAccess } from "@/lib/admin/access-log";
import { visibleSql, type Viewer } from "@/lib/calls/query";
import { durationSec } from "@/lib/calls/suite-facts";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { ownerWrapUpFirstSql } from "@/lib/engine/consult";

/**
 * What Cape tells Growth about the calls it made from Growth's rows (`@codefox/shared/contracts/growth-cape.ts`,
 * `call.facts`;). Growth shows a call's length and the caller's note beside its outcome.
 *
 * - **Only a call Cape made from a row Growth fed under that reference**: the call's newest attempt is a list dial of a
 *   Growth list's row (`lists.source = 'growth'`) whose reference is the one asked about. Any other call, or a reference
 *   that does not match, is left out of the answer, as if there were none.
 * - **Its length** to anyone the link lets ask: whole seconds from start to close (null while it is open), the
 *   number `cape.call.ended` carries too.
 * - **Its note only as Cape would show it**: the owner's wrap-up note (call detail's reading: the latest wrap-up of the
 *   agent who owned the call), given only when `viewerEmail` names a person of Cape's, active and allowed by the access
 *   feed, who may open the call (`visibleSql`: a manager or team lead every call, anyone else a call they had an agent
 *   leg on). To anyone else, Growth itself included, it says only that a note exists. A note retention has cleared is
 *   no note. Each note given is in the access log under the reader (`call.suite_read`), as call detail's view is.
 */

/** A person of Cape's by address, as call detail's viewer, or null: unknown, switched off, or denied by the access feed. */
async function viewerByEmail(email: string): Promise<Viewer | null> {
  const [row] = await db.select({ id: users.id, role: users.role, teamLead: users.teamLead }).from(users)
    .where(and(sql`lower(${users.email}) = ${email.toLowerCase()}`, isNull(users.deactivatedAt))).limit(1);
  if (!row || !logAccessDecision(row.id, await decideAccess(row.id))) return null;
  return { id: row.id, role: row.role, teamLead: row.teamLead };
}

export async function growthCalls(input: GrowthCallsRequest, req?: Request): Promise<GrowthCallsResponse> {
  const viewer = input.viewerEmail ? await viewerByEmail(input.viewerEmail) : null;
  const ids = [...new Set(input.calls.map((c) => c.callId))];
  const rows = await db.execute<{ id: string; started_at: Date; closed_at: Date | null; ref: string | null; note: string | null; visible: boolean }>(sql`
    SELECT i.id, i.started_at, i.closed_at, l.reference AS ref, wr.note,
      ${viewer ? visibleSql(viewer) : sql`FALSE`} AS visible
    FROM interactions i
    JOIN LATERAL (SELECT a.source, a.source_ref FROM outbound_attempts a WHERE a.interaction_id = i.id ORDER BY a.created_at DESC LIMIT 1) att ON att.source = 'list'
    JOIN leads l ON l.id = att.source_ref AND l.tenant_id = i.tenant_id AND l.fennec_contact_id IS NOT NULL
    JOIN lists ls ON ls.id = l.list_id AND ls.source = 'growth'
    LEFT JOIN LATERAL (SELECT (SELECT NULLIF(btrim(n.note), '') FROM wrapup_notes n WHERE n.event_id = e.id) AS note FROM call_events e
      WHERE e.interaction_id = i.id AND e.type = 'wrapup.recorded' ORDER BY ${ownerWrapUpFirstSql(sql`e`, sql`i`)}, e.log_position DESC LIMIT 1) wr ON TRUE
    WHERE i.id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)})`);
  const asked = new Map(input.calls.map((c) => [c.callId, c.ref]));
  const out: GrowthCallsResponse["calls"] = [];
  for (const r of rows) {
    if (!r.ref || asked.get(r.id) !== r.ref) continue;
    const shown = r.note && r.visible ? r.note.slice(0, GROWTH_CALL_NOTE_MAX) : null;
    out.push({
      callId: r.id,
      durationSec: r.closed_at ? durationSec({ startedAt: new Date(r.started_at), closedAt: new Date(r.closed_at) }) : null,
      note: shown,
      noteHidden: Boolean(r.note) && !shown,
    });
    // Before the words leave, as call detail's view is logged: who read which call's note, through which product.
    if (shown && viewer) await logAccess(db, { userId: viewer.id, action: "call.suite_read", subject: `call:${r.id}`, req, detail: { app: "growth", note: true } });
  }
  return { calls: out };
}
