import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadTypeDefs } from "@/lib/core/defs";
import type { Operand } from "@/lib/core/query/ast";
import { validateCondition, type TypeDefsLookup } from "@/lib/core/query/compile";
import type { FieldTypeKey, Id, ObjectTypeDef } from "@/lib/core/types";
import { validateViewDefinition } from "@/lib/core/views/commands";
import { definitionSettingFields, type ViewDefinition, type ViewKind } from "@/lib/core/views/types";
import { rows, type Tx } from "@/lib/db/tx";

/**
 * What a conversion must bring along in the same change set: views and stored conditions that name the
 * field.
 */

async function lookupFor(tx: Tx, defs: ObjectTypeDef): Promise<TypeDefsLookup> {
  const m = new Map<Id, ObjectTypeDef>([[defs.id, defs]]);
  for (const f of defs.fields) {
    const t = f.options.targetObjectTypeId;
    if (t && !m.has(t)) m.set(t, await loadTypeDefs(tx, t));
  }
  return (id) => m.get(id);
}

/** Directly, or through a link. */
export function conditionNames(c: unknown, defs: ObjectTypeDef, targetTypeId: Id, fieldKey: string): boolean {
  if (!c || typeof c !== "object") return false;
  const x = c as Record<string, unknown>;
  if (Array.isArray(x.all)) return x.all.some((y) => conditionNames(y, defs, targetTypeId, fieldKey));
  if (Array.isArray(x.any)) return x.any.some((y) => conditionNames(y, defs, targetTypeId, fieldKey));
  if (x.not) return conditionNames(x.not, defs, targetTypeId, fieldKey);
  if (x.linked && typeof x.linked === "object") {
    const l = x.linked as { field: string; where?: unknown };
    if (defs.id === targetTypeId && l.field === fieldKey) return true;
    const lf = defs.fields.find((f) => f.key === l.field);
    return !!(l.where && lf?.options.targetObjectTypeId === targetTypeId && conditionNames(l.where, { ...defs, id: targetTypeId }, targetTypeId, fieldKey));
  }
  const left = x.left as { field?: string } | undefined;
  return defs.id === targetTypeId && left?.field === fieldKey;
}

function definitionNames(def: ViewDefinition, defs: ObjectTypeDef, targetTypeId: Id, fieldKey: string): boolean {
  if (conditionNames(def.filter, defs, targetTypeId, fieldKey)) return true;
  if (defs.id !== targetTypeId) return false;
  const named = (o?: Operand) => !!o && "field" in o && o.field === fieldKey;
  return (def.sort ?? []).some((s) => named(s.operand)) || named(def.groupBy ?? undefined) || definitionSettingFields(def).includes(fieldKey);
}

export interface Dependent { kind: "view" | "entry_rule"; id: Id; label: string; objectTypeId: Id; boardId?: Id }

export async function dependentsOf(tx: Tx, workspaceId: Id, typeId: Id, fieldKey: string): Promise<Dependent[]> {
  // Candidate types: the type itself and every type with a link field targeting it.
  const types = await rows<{ id: Id }>(tx, sql`
    SELECT DISTINCT object_type_id AS id FROM field
    WHERE workspace_id = ${workspaceId} AND dropped_at IS NULL AND options->>'targetObjectTypeId' = ${typeId}
    UNION SELECT ${typeId}::uuid`);
  const out: Dependent[] = [];
  for (const { id } of types) {
    const defs = await loadTypeDefs(tx, id);
    const views = await rows<{ id: Id; key: string; board: string; board_id: Id; definition: ViewDefinition }>(tx, sql`
      SELECT v.id, v.key, b.key AS board, b.id AS board_id, v.definition FROM board_view v JOIN board b ON b.id = v.board_id
      WHERE b.object_type_id = ${id} AND v.archived_at IS NULL AND v.owner_id IS NULL`);
    for (const v of views) if (definitionNames(v.definition ?? { filter: null, sort: [], groupBy: null, columns: [] }, defs, typeId, fieldKey)) out.push({ kind: "view", id: v.id, label: `view ${v.board}:${v.key}`, objectTypeId: id, boardId: v.board_id });
    for (const [fid, stages] of defs.stages) {
      const f = defs.fields.find((x) => x.id === fid)!;
      for (const s of stages) {
        if (!s.archivedAt && s.entryRule && conditionNames(s.entryRule, defs, typeId, fieldKey)) {
          out.push({ kind: "entry_rule", id: s.id, label: `entry rule of ${defs.key}.${f.key}.${s.key}`, objectTypeId: id });
        }
      }
    }
  }
  return out;
}

/** A stored condition over a field survives a conversion only within one family. */
export function familyOf(t: FieldTypeKey): string {
  if (["text", "long_text", "email", "phone", "url"].includes(t)) return "text";
  if (t === "multi_select" || t === "tags") return "choices";
  return t;
}

/** Against the post-change definitions. Returns a problem, or null. */
export async function revalidateDependent(tx: Tx, system: Actor, d: Dependent): Promise<string | null> {
  const defs = await loadTypeDefs(tx, d.objectTypeId);
  const lookup = await lookupFor(tx, defs);
  try {
    if (d.kind === "view") {
      const v = (await rows<{ kind: ViewKind; definition: ViewDefinition }>(tx, sql`SELECT CASE kind WHEN 'map' THEN 'table' ELSE kind END AS kind, definition - 'map' AS definition FROM board_view WHERE id = ${d.id}`))[0];
      if (v) await validateViewDefinition(tx, system, defs, v.kind, v.definition ?? {});
    } else {
      for (const stages of defs.stages.values()) {
        const s = stages.find((x) => x.id === d.id);
        if (s?.entryRule) validateCondition(s.entryRule, defs, "state", lookup);
      }
    }
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
