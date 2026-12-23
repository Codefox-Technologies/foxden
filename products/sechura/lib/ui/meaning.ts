import { DEFAULT_NUMBER_LABEL, DEFAULT_TITLE_LABEL, defaultPlural, isMyWorkPersonType, notifiesOnAssign, rolesOf } from "@/lib/core/roles";
import type { FieldDef, ObjectTypeDef } from "@/lib/core/types";

/**
 * Client-safe. A choice that lands back on the default is stored as the default (`null`), so the type
 * keeps following it.
 */
type Op = Record<string, unknown>;
const typeOp = (defs: Pick<ObjectTypeDef, "key">, set: Record<string, unknown>): Op => ({ op: "update_object_type", key: defs.key, set });

export interface ColumnMeaning {
  mainStatus: boolean;
  deadline: boolean;
  /** When this column is the deadline. */
  trackedBy: FieldDef | null;
  myWork: boolean;
  notifies: boolean;
}

export function columnMeaning(defs: ObjectTypeDef, f: FieldDef): ColumnMeaning {
  const r = rolesOf(defs);
  return {
    mainStatus: r.status?.id === f.id,
    deadline: r.deadline.field?.id === f.id,
    trackedBy: r.deadline.field?.id === f.id ? r.deadline.status : null,
    myWork: r.myWorkPeople.some((x) => x.id === f.id),
    notifies: notifiesOnAssign(f),
  };
}

/** Live, in field order. */
export const statusFieldsOf = (defs: ObjectTypeDef) => defs.fields.filter((f) => !f.archivedAt && f.type === "status" && !!f.columnName);

export function mainStatusOp(defs: ObjectTypeDef, f: FieldDef): Op {
  return typeOp(defs, { roles: { status: f.key } });
}

/** Tracking it against the main status is stored as null, so it follows the main status if that changes. */
export function deadlineOp(defs: ObjectTypeDef, f: FieldDef, status?: FieldDef | null): Op {
  const main = rolesOf(defs).status;
  return typeOp(defs, { roles: { deadline: { field: f.key, status: !status || status.id === main?.id ? null : status.key } } });
}

/** Back to every person column: the default again. */
export function myWorkToggleOp(defs: ObjectTypeDef, f: FieldDef): Op {
  const counted = rolesOf(defs).myWorkPeople.map((x) => x.key);
  const on = counted.includes(f.key);
  const all = defs.fields.filter((x) => !x.archivedAt && isMyWorkPersonType(x)).map((x) => x.key);
  const next = all.filter((k) => (k === f.key ? !on : counted.includes(k)));
  return typeOp(defs, { roles: { myWorkPeople: next.length === all.length ? null : next } });
}

export function notifyToggleOp(defs: ObjectTypeDef, f: FieldDef): Op {
  return { op: "update_field", objectType: defs.key, key: f.key, set: { notifyOnAssign: !notifiesOnAssign(f) } };
}

/** Its default name stores the default. */
export function attrLabelOp(defs: ObjectTypeDef, attr: "title" | "number", name: string): Op {
  const n = name.trim();
  const dflt = attr === "title" ? DEFAULT_TITLE_LABEL : DEFAULT_NUMBER_LABEL;
  return typeOp(defs, { labels: { [attr]: n === dflt ? null : n } });
}

/** The name and "s" is the default plural. Null when nothing changes. */
export function nounsOp(defs: ObjectTypeDef, one: string, many: string): Op | null {
  const o = one.trim() || defs.name, m = many.trim();
  const set: Record<string, unknown> = {};
  if (o !== defs.name) set.name = o;
  const plural = !m || m === defaultPlural(o) ? null : m;
  if (plural !== (defs.settings?.plural ?? null)) set.plural = plural;
  return Object.keys(set).length ? typeOp(defs, set) : null;
}
