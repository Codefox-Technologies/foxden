import { loadAccessScope } from "@/lib/access/boards";
import { visibleDefs } from "@/lib/access/decision";
import type { Actor } from "@/lib/access/actor";
import { numericComputed } from "@/lib/dashboards/model";
import { loadTypeDefs } from "@/lib/core/defs";
import { fieldType } from "@/lib/core/fields/registry";
import type { FieldTypeKey } from "@/lib/core/types";
import type { Tx } from "@/lib/db/tx";

/** Only the boards the actor can READ. Client-safe shape. */
export interface CatalogField { key: string; name: string; type: FieldTypeKey; numeric?: boolean }
export interface CatalogBoard { id: string; name: string; typeId: string; typeName: string }
export interface BuilderCatalog { boards: CatalogBoard[]; fields: Record<string, CatalogField[]> }

export async function loadBuilderCatalog(tx: Tx, actor: Actor): Promise<BuilderCatalog> {
  const scope = await loadAccessScope(tx, actor);
  const boards = [...scope.boards.values()].filter((b) => scope.grants.has(b.id) && !b.archivedAt)
    .sort((a, b) => a.name.localeCompare(b.name, "en-GB"));
  const fields: Record<string, CatalogField[]> = {};
  const typeNames = new Map<string, string>();
  for (const b of boards) {
    if (typeNames.has(b.objectTypeId)) continue;
    // A hidden field isn't offered, nor its key, name or type.
    const defs = visibleDefs(scope, await loadTypeDefs(tx, b.objectTypeId));
    typeNames.set(b.objectTypeId, defs.name);
    fields[b.objectTypeId] = defs.fields
      .filter((f) => !f.archivedAt && !f.conversionId && fieldType(f.type).storage !== "none")
      .map((f) => ({ key: f.key, name: f.name, type: f.type, ...(numericComputed(f) ? { numeric: true } : {}) }));
  }
  const out = boards.map((b) => ({ id: b.id, name: b.name, typeId: b.objectTypeId, typeName: typeNames.get(b.objectTypeId)! }));
  return { boards: out, fields };
}
