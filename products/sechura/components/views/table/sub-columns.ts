import type { ObjectTypeDef } from "@/lib/core/types";
import type { Column } from "./columns";

/**
 * Attributes are the sub-item's own. A field column shows the sub-item's field of the same key and type; with
 * the view's `subColumns`, the n-th field column of the board shows the n-th chosen field. Null: an empty
 * cell.
 */
export interface SubColumns { keys: readonly string[]; at: ReadonlyMap<string, number> }

export function subColumnsOf(columns: readonly Column[], keys: readonly string[] | undefined): SubColumns | null {
  if (!keys) return null;
  return { keys, at: new Map(columns.filter((c) => c.field).map((c, i) => [c.key, i])) };
}

export function subItemColumn(col: Column, childDefs: ObjectTypeDef, sub: SubColumns | null): Column | null {
  if (!col.field) return col;
  const live = (key: string, type?: string) => childDefs.fields.find((x) => x.key === key && (!type || x.type === type) && !x.archivedAt);
  if (!sub) {
    const f = live(col.field.key, col.field.type);
    return f ? { ...col, field: f } : null;
  }
  const key = sub.keys[sub.at.get(col.key) ?? -1];
  const f = key ? live(key) : undefined;
  return f ? { key: col.key, label: f.name, field: f } : null;
}
