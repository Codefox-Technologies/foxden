import type { FieldDef, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { holdsValue } from "@/lib/ui/field-kinds";
import { attrLabels } from "@/lib/core/roles";

/** A view column: an attribute ("number", "title", "created_at", "updated_at", "client_account") or a field by key. */
export interface Column { key: string; label: string; field: FieldDef | null }

export const ATTR_LABELS: Record<string, string> = {
  number: "ID", title: "Title", created_at: "Created", updated_at: "Updated", client_account: "Client account",
  created_by: "Created by", updated_by: "Updated by",
};
/**
 * These two were added after boards could already have a field of that key: there the field keeps the column.
 * New fields can't take the key.
 */
const LATER_ATTRS = new Set(["created_by", "updated_by"]);
const fieldOfKey = (defs: ObjectTypeDef, key: string) => defs.fields.find((f) => f.key === key && !f.archivedAt && holdsValue(f));

export function attrLabel(defs: Pick<ObjectTypeDef, "settings">, key: string): string {
  if (key === "title" || key === "number") return attrLabels(defs)[key];
  return ATTR_LABELS[key] ?? key;
}

/** A later attribute whose key a field already holds is that field's. */
export function attrColumnKeys(defs: ObjectTypeDef): string[] {
  return Object.keys(ATTR_LABELS).filter((k) => !(LATER_ATTRS.has(k) && fieldOfKey(defs, k)));
}

/** Whether a view column names a record attribute here (not a field): its sort and filter operand is `{ attr }`. */
export const isAttrColumn = (defs: ObjectTypeDef, key: string) => attrColumnKeys(defs).includes(key);

export function resolveColumns(defs: ObjectTypeDef, keys: readonly string[]): Column[] {
  const out = keys.flatMap((key): Column[] => {
    if (ATTR_LABELS[key] && !(LATER_ATTRS.has(key) && fieldOfKey(defs, key))) return [{ key, label: attrLabel(defs, key), field: null }];
    const field = fieldOfKey(defs, key);
    return field ? [{ key, label: field.name, field }] : [];
  });
  // The title is how a row is opened; a view without it still shows it.
  return out.some((c) => c.key === "title") ? out : [{ key: "title", label: attrLabel(defs, "title"), field: null }, ...out];
}

export function cellValue(r: RecordRow, c: Column): unknown {
  if (c.field) return r.values[c.field.key] ?? null;
  switch (c.key) {
    case "number": return r.displayId;
    case "title": return r.title;
    case "created_at": return r.createdAt;
    case "updated_at": return r.updatedAt;
    case "created_by": return r.createdBy;
    case "updated_by": return r.updatedBy;
    case "client_account": return r.clientAccountId;
    default: return null;
  }
}
