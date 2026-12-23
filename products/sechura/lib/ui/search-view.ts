import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { canReadRecord, recordAccessView } from "@/lib/access/decision";
import { loadTypeDefs } from "@/lib/core/defs";
import { rolesOf } from "@/lib/core/roles";
import { loadRecords } from "@/lib/core/records/rows";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { uuidArray } from "@/lib/core/time/readable";

/**
 * Checked again here on the record as it is now: one the reader can't read gets no details, and a name is
 * looked up only for a person a readable record holds.
 */
export interface HitDetail { stage: { label: string; colour: string } | null; person: string | null }

export async function hitDetails(tx: Tx, actor: Actor, hits: ReadonlyArray<{ recordId: Id; typeId: Id }>): Promise<Map<Id, HitDetail>> {
  const out = new Map<Id, HitDetail>();
  if (!hits.length) return out;
  const scope = await loadAccessScope(tx, actor);
  const byType = new Map<Id, Id[]>();
  for (const h of hits) byType.set(h.typeId, [...(byType.get(h.typeId) ?? []), h.recordId]);
  const people = new Map<Id, Id>();
  for (const [typeId, ids] of byType) {
    const defs = await loadTypeDefs(tx, typeId);
    // Never one a field rule hides from the reader.
    const status = rolesOf(defs, scope.rules.hidden).status;
    const person = defs.fields.find((f) => !f.archivedAt && f.type === "person" && f.columnName && !scope.rules.hidden.has(f.id));
    for (const rec of await loadRecords(tx, defs, ids)) {
      if (!canReadRecord(scope, recordAccessView(defs, rec.row))) continue;
      const st = status ? defs.stages.get(status.id)?.find((s) => s.key === rec.row.values[status.key]) : undefined;
      const who = person ? rec.row.values[person.key] : null;
      if (typeof who === "string") people.set(rec.row.id, who);
      out.set(rec.row.id, { stage: st ? { label: st.label, colour: st.colour } : null, person: null });
    }
  }
  if (people.size) {
    const names = new Map((await rows<{ id: Id; name: string }>(tx, sql`
      SELECT id, name FROM principal WHERE workspace_id = ${actor.principal.workspaceId} AND id = ANY(${uuidArray([...new Set(people.values())])})`))
      .map((p) => [p.id, p.name]));
    for (const [rid, pid] of people) out.get(rid)!.person = names.get(pid) ?? null;
  }
  return out;
}
