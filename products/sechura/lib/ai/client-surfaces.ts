import { isComputed } from "@/lib/core/fields/registry";
import type { FieldDef, Id } from "@/lib/core/types";
import type { Tx } from "@/lib/db/tx";
import { aiPortalValues } from "./columns/read";
import { aiValuesBlankForClients } from "./step/marks";

/**
 * Which shown values a client surface shows blank, keyed `${recordId}:${fieldId}`. Everything a client, an
 * outside approver or a public visitor reads asks here, so they can't drift apart.
 * A value is blank unless EVERY AI origin behind it came from an evaluated model. Either half blanks it:
 * - a field that is an AI column's or is calculated from one (aiPortalValues). The source check is the
 * caller's and runs first;
 * - a value carrying an AI step's mark, directly or through a computed field, until a person edits it.
 */
export async function aiBlankOnClientSurfaces(tx: Tx, workspaceId: Id, values: ReadonlyArray<{ recordId: Id; field: FieldDef }>): Promise<Set<string>> {
  const out = new Set<string>();
  if (!values.length) return out;
  const may = await aiPortalValues(tx, workspaceId, values.filter((v) => isComputed(v.field)).map((v) => ({ recordId: v.recordId, fieldId: v.field.id, everyInputExposed: true })));
  const marked = await aiValuesBlankForClients(tx, workspaceId, values.map((v) => ({ recordId: v.recordId, fieldKey: v.field.key })));
  for (const { recordId, field } of values)
    if (may.get(`${recordId}:${field.id}`) === false || marked.has(`${recordId}:${field.key}`)) out.add(`${recordId}:${field.id}`);
  return out;
}
