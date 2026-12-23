import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { renameRecords } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";
import { customReportFields, listCustomFields } from "@/modules/custom-fields/service";
import type { CustomField, CustomOption } from "@/modules/custom-fields/values";
import {
  builtinFields,
  noteCallColumns,
  CUSTOMIZABLE,
  OBJECT_KEYS,
  OBJECTS,
  objectOn,
  type BuiltinField,
  type FieldType,
  type ObjectKey,
} from "./catalog";
import { fieldShown } from "./hidden-fields";
import { rulesFor } from "./required-fields";
import { stageLabel } from "@/modules/leads/stage-labels";
import { pipelineStages } from "@/db/schema";

export interface ListedField {
  key: string;
  label: string;
  type: FieldType;
  /** Shipped with Fennec: its key, type and label cannot change. False for an admin's own field. */
  builtin: boolean;
  list?: string;
  /** The fixed values of a dropdown that has no list. */
  values?: readonly string[];
  note?: string;
  /** What `run_report` may do with it: group by it, filter by it, sum it, or range and bucket by it. */
  report?: BuiltinField["report"];
  /** With usage: how many of the type's records hold a value. */
  filled?: number;
  options?: CustomOption[];
  inList?: boolean;
  /** A custom relation's record type. */
  target?: string;
  /** A custom money field's currencies, the default first. */
  currencies?: string[];
  /** A custom field archived: hidden everywhere, its values kept until it is restored. */
  archived?: boolean;
  /** A built-in field an admin may hide (Settings → Customize, `hidden_fields`). */
  hideable?: true;
  /** Off the record pages, forms and lists; its values are kept and still read and written over MCP. */
  hidden?: true;
  /** A built-in field an admin may require. Every custom field may be. */
  requirable?: true;
  /** `from` null on every record, else the stage it holds from, with `stage` its name. */
  required?: { from: string | null; stage?: string };
}

export interface ListedObject {
  object: ObjectKey;
  label: string;
  customizable: boolean;
  /** With usage: how many records there are (contacts: not archived). */
  total?: number;
  fields: ListedField[];
}

/**
 * In this instance's words for a lead, an opportunity and a partner. A switched-off module's fields are
 * left out. `withUsage` adds one scan per record type.
 */
export async function listFields(
  db: DbOrTx,
  opts: { object?: ObjectKey; withUsage?: boolean } = {},
): Promise<ListedObject[]> {
  const nouns = await getSettings(db);
  await noteCallColumns(db);
  const listed: ListedObject[] = [];
  const custom = await listCustomFields(db);
  const stageNames = new Map(
    (await db.select({ id: pipelineStages.id, name: pipelineStages.name }).from(pipelineStages)).map((s) => [s.id, s.name]),
  );
  const ruleOf = (object: ObjectKey, key: string): Pick<ListedField, "required"> => {
    const rule = rulesFor(nouns.requiredFields, object).get(key);
    if (!rule) return {};
    if (!rule.from) return { required: { from: null } };
    const stage = object === "lead" ? stageLabel(nouns.leadStageLabels, rule.from) : stageNames.get(rule.from);
    return { required: { from: rule.from, ...(stage ? { stage } : {}) } };
  };
  // One at a time: with usage each is a scan, and all at once would hold several of the pool's connections.
  for (const object of (opts.object ? [opts.object] : OBJECT_KEYS).filter(objectOn)) {
    const fields = builtinFields(object);
    // An admin's own fields follow the built-in ones, archived ones last.
    const own = custom.filter((f) => f.entity === object);
    const usage = opts.withUsage ? await fillCounts(db, object, fields, own) : null;
    listed.push({
      object,
      label: renameRecords(OBJECTS[object].label, nouns),
      customizable: (CUSTOMIZABLE as readonly string[]).includes(object),
      ...(usage ? { total: usage.total ?? 0 } : {}),
      fields: fields.map((field) => ({
        key: field.key,
        label: renameRecords(field.label, nouns),
        type: field.type,
        builtin: true as const,
        ...(field.list ? { list: field.list } : {}),
        ...(field.closed ? { values: field.closed } : {}),
        ...(field.note ? { note: renameRecords(field.note, nouns) } : {}),
        ...(field.report ? { report: field.report } : {}),
        ...(field.hideable ? { hideable: true as const } : {}),
        ...(fieldShown(nouns.hiddenFields, object, field.key) ? {} : { hidden: true as const }),
        ...(field.requirable ? { requirable: true as const } : {}),
        ...ruleOf(object, field.key),
        ...(usage ? { filled: usage[`f_${field.key}`] ?? 0 } : {}),
      })),
    });
    listed.at(-1)!.fields.push(...own.map((field) => ({ ...customListed(field, usage), ...ruleOf(object, field.key) })));
  }
  return listed;
}

/**
 * NULL is empty and anything else is filled, so a blank string counts; telling "" apart needs a cast per
 * column type.
 */
async function fillCounts(db: DbOrTx, object: ObjectKey, fields: BuiltinField[], own: CustomField[]) {
  const def = OBJECTS[object];
  const column = sql.identifier("custom_fields");
  const [row] = await db
    .select({
      total: sql<number>`count(*)::int`,
      ...Object.fromEntries(fields.map((field) => [`f_${field.key}`, sql<number>`count(${field.column})::int`])),
      // Clearing a custom value removes its key, so a key that is there is filled.
      ...Object.fromEntries(own.map((field) => [`c_${field.key}`, sql<number>`count(*) FILTER (WHERE ${column} ? ${field.key})::int`])),
    })
    .from(def.table)
    .where(def.base);
  return (row ?? {}) as Record<string, number | undefined>;
}

/** With what the report engine may do with it. */
function customListed(field: CustomField, usage: Record<string, number | undefined> | null): ListedField {
  const report = field.archived ? undefined : customReportFields([field])[0]?.report;
  return {
    key: field.key,
    label: field.label,
    type: field.type,
    builtin: false,
    ...(field.options.length ? { options: field.options } : {}),
    ...(field.target ? { target: field.target } : {}),
    ...(field.currencies ? { currencies: field.currencies } : {}),
    inList: field.inList,
    ...(field.archived ? { archived: true } : {}),
    ...(report ? { report } : {}),
    ...(usage ? { filled: usage[`c_${field.key}`] ?? 0 } : {}),
  };
}
