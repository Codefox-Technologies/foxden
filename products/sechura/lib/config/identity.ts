import { sql, type SQL } from "drizzle-orm";
import { DomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";

/**
 * A key, once given to an entity, names that entity and no other: archiving keeps it, and even a purged
 * field's key is never handed to a new field, so history never silently reattaches. Synced inside the
 * apply and the preview, so a proposal that would reuse a key is refused before anyone approves it.
 */

/**
 * A purged field's key stays its own. `dropped` is recorded after the live ones, so a key already reused
 * before 0040 names the live field.
 */
const dropped = (ws: Id): SQL => sql`
  SELECT 'field'::text AS kind, t.key || '/' || f.key AS key, f.id FROM field f JOIN object_type t ON t.id = f.object_type_id
  WHERE f.workspace_id = ${ws} AND f.dropped_at IS NOT NULL`;
const live = (ws: Id): SQL => sql`
  SELECT 'object_type'::text AS kind, t.key, t.id FROM object_type t WHERE t.workspace_id = ${ws}
  UNION ALL SELECT 'field', t.key || '/' || f.key, f.id FROM field f JOIN object_type t ON t.id = f.object_type_id WHERE f.workspace_id = ${ws} AND f.dropped_at IS NULL
  UNION ALL SELECT 'stage', t.key || '/' || f.key || '/' || s.key, s.id FROM stage s JOIN field f ON f.id = s.field_id JOIN object_type t ON t.id = f.object_type_id WHERE s.workspace_id = ${ws}
  UNION ALL SELECT 'board', b.key, b.id FROM board b WHERE b.workspace_id = ${ws}
  UNION ALL SELECT 'view', b.key || '/' || v.key, v.id FROM board_view v JOIN board b ON b.id = v.board_id WHERE v.workspace_id = ${ws} AND v.owner_id IS NULL
  UNION ALL SELECT 'automation', a.key, a.id FROM automation a WHERE a.workspace_id = ${ws}
  UNION ALL SELECT 'approval_policy', p.key, p.id FROM approval_policy p WHERE p.workspace_id = ${ws}
  UNION ALL SELECT 'sla_policy', p.key, p.id FROM sla_policy p WHERE p.workspace_id = ${ws}
  UNION ALL SELECT 'calendar', c.key, c.id FROM business_calendar c WHERE c.workspace_id = ${ws}
  UNION ALL SELECT 'recurrence_rule', r.key, r.id FROM recurrence_rule r WHERE r.workspace_id = ${ws} AND r.key IS NOT NULL
  UNION ALL SELECT 'document_template', d.key, d.id FROM document_template d WHERE d.workspace_id = ${ws}
  UNION ALL SELECT 'email_template', e.key, e.id FROM email_template e WHERE e.workspace_id = ${ws}
  UNION ALL SELECT 'dashboard', d.key, d.id FROM dashboard d WHERE d.workspace_id = ${ws} AND d.key IS NOT NULL`;

/**
 * Refuses (`key_retired`) when a key is now held by another entity. Call it inside the transaction that
 * made the entities, so the refusal rolls them back.
 */
export async function syncIdentityMap(tx: Tx, ws: Id): Promise<void> {
  const reused = await rows<{ kind: string; key: string }>(tx, sql`
    SELECT l.kind, l.key FROM (${live(ws)}) l
    JOIN identity_map m ON m.workspace_id = ${ws} AND m.kind = l.kind AND m.key = l.key AND m.entity_id <> l.id
    ORDER BY l.kind, l.key LIMIT 5`);
  if (reused.length) {
    const what = reused.map((r) => `${r.kind.replace("_", " ")} "${r.key}"`).join(", ");
    throw new DomainError("validation", `The key${reused.length === 1 ? "" : "s"} ${what} belonged to something removed for good; a key is never given to anything else (it would take over its history). Use another key.`, {
      code: "key_retired", issues: reused.map((r) => ({ path: ["operations"], code: "key_retired", message: `${r.kind} "${r.key}" is retired.` })),
    });
  }
  await tx.execute(sql`
    INSERT INTO identity_map (workspace_id, kind, key, entity_id)
    SELECT ${ws}, l.kind, l.key, l.id FROM (${live(ws)}) l
    ON CONFLICT DO NOTHING`);
  await tx.execute(sql`
    INSERT INTO identity_map (workspace_id, kind, key, entity_id)
    SELECT ${ws}, d.kind, d.key, d.id FROM (${dropped(ws)}) d
    ON CONFLICT DO NOTHING`);
}
