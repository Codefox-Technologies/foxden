import type { DbOrTx } from "@/lib/db/client";
import { defineSpaceType, listSpaceTypes, requireAdmin, SpaceTypeRefusal } from "@/lib/spaces/types";

/**
 * Puts the company's space types in a new order, a manager's (Settings, Space types: the list is dragged, or a row
 * moved up or down). `keys` is every type's key in the order wanted; the sidebar's sections follow it. Each type
 * whose place changes is saved through `defineSpaceType`, so who may and the audit trail are the editor's own, and
 * all of it happens or none does. A list that is not exactly the company's types (one was added or deleted since the
 * screen was drawn) is refused, and nothing moves. Answers how many types moved. Who is asking is checked before the
 * list is: anyone but a manager is told only that, whatever they sent, never whether their list matched the types.
 */
export async function reorderSpaceTypes(db: DbOrTx, viewer: { id: string; organisationId: string }, keys: readonly string[]): Promise<number> {
  return db.transaction(async (tx) => {
    await requireAdmin(tx, viewer, "orders space types");
    const types = await listSpaceTypes(tx, viewer.organisationId);
    const known = new Set(types.map((t) => t.key));
    if (keys.length !== types.length || new Set(keys).size !== keys.length || keys.some((key) => !known.has(key))) {
      throw new SpaceTypeRefusal("The space types changed while you were ordering them. Reload the page and try again.");
    }
    let moved = 0;
    for (const [index, key] of keys.entries()) {
      const position = index + 1;
      if (types.find((t) => t.key === key)!.position === position) continue;
      await defineSpaceType(tx, viewer, { key, position });
      moved += 1;
    }
    return moved;
  });
}
