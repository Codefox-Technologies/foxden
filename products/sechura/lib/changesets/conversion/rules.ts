import { sql, type SQL } from "drizzle-orm";
import { DomainError } from "@/lib/core/errors";
import { fieldType, validateFieldOptions } from "@/lib/core/fields/registry";
import { normalise, normaliseForIndex } from "@/lib/core/normalise";
import { newId } from "@/lib/ids";
import type { FieldDef, FieldOptions, FieldTypeKey } from "@/lib/core/types";

/**
 * Conversion rules as SQL expressions over the OLD column. The dry run and the ALTER TABLE evaluate the
 * very same ones, so the preview a reviewer approves is exactly what apply does.
 * Every expression is LITERAL SQL (`lit()`): ALTER TABLE is a utility statement and can't take bind
 * parameters.
 * value: the new stored value, NULL = failed
 * status: 'ok', 'lossy' or 'failed'
 * reason: text for lossy / failed, else NULL
 */

export const TEXT_FAMILY: ReadonlyArray<FieldTypeKey> = ["text", "long_text", "email", "phone", "url"];
const CHOICE_TYPES: ReadonlyArray<FieldTypeKey> = ["select", "multi_select", "tags"];
const isText = (t: FieldTypeKey) => TEXT_FAMILY.includes(t);

/** A safe SQL string literal (standard_conforming_strings is on in Postgres ≥ 9.1). */
export function lit(s: string): SQL {
  if (s.includes("\u0000")) throw new Error("NUL in a SQL literal");
  return sql.raw(`'${s.replace(/'/g, "''")}'`);
}
const litJson = (v: unknown): SQL => sql`${lit(JSON.stringify(v))}::jsonb`;
const litInt = (n: number): SQL => {
  if (!Number.isInteger(n)) throw new Error("not an integer");
  return sql.raw(String(n));
};

/** Where a conversion moves the value: between real columns, or to/from record_multi. */
export type Shape = "column" | "to_multi" | "from_multi" | "multi";
export function shapeOf(from: FieldTypeKey, to: FieldTypeKey): Shape {
  const a = fieldType(from).storage === "multi";
  const b = fieldType(to).storage === "multi";
  return a && b ? "multi" : a ? "from_multi" : b ? "to_multi" : "column";
}

export const inMatrix = (from: FieldTypeKey, to: FieldTypeKey) => fieldType(from).convertsTo.includes(to);

/**
 * `restore` (a rollback) may target the source's previous type even where the matrix has no rule back: the
 * values then come only from history.
 */
export function planTarget(from: FieldDef, toType: FieldTypeKey, options: unknown, opts: { restore?: boolean } = {}): FieldOptions {
  if (from.type === toType) throw new DomainError("validation", `${from.name} is already a ${toType} field.`);
  const supported = (t: FieldTypeKey) => fieldType(t).convertsTo.length > 0 || CONVERSION_TARGETS.has(t);
  if (!inMatrix(from.type, toType) && !(opts.restore && supported(from.type) && supported(toType))) {
    throw new DomainError("validation", `A ${from.type} field can't be converted to ${toType}.`, { field: from.key, toType });
  }
  if (from.isUnique && fieldType(toType).storage !== "column") {
    throw new DomainError("validation", `${from.name} is unique, and a ${toType} field can't be. Make it not unique first.`, { field: from.key });
  }
  const people = (t: FieldTypeKey) => t === "person" || t === "people";
  const proposed = options ?? (
    CHOICE_TYPES.includes(from.type) && CHOICE_TYPES.includes(toType) ? { choices: from.options.choices ?? [] }
    // person ⇄ people keeps who can read the record as a participant (an access rule, not a value), and
    // whether naming someone tells them. A column converted INTO a person field from anything else starts with
    // neither: its values arrive in bulk, and nobody is told.
    : people(from.type) && people(toType) ? { ...(from.options.participant ? { participant: true } : {}), ...(from.options.notifyOnAssign !== undefined ? { notifyOnAssign: from.options.notifyOnAssign } : {}) }
    : {});
  if (toType === "select" && !(proposed as FieldOptions).choices?.length && !opts.restore) {
    throw new DomainError("validation", `Converting ${from.name} to a select field needs its options.`, { field: from.key });
  }
  const r = validateFieldOptions(toType, proposed, newId);
  if (!r.ok) throw new DomainError("validation", r.message, { field: from.key, toType });
  return r.value;
}
const CONVERSION_TARGETS = new Set<FieldTypeKey>(["text", "long_text", "email", "phone", "url", "number", "select", "multi_select", "tags", "date", "datetime", "person", "people"]);

/** Validation survives only inside the text family. */
export function targetDef(from: FieldDef, toType: FieldTypeKey, options: FieldOptions): FieldDef {
  return {
    ...from, type: toType, options, conversionId: null,
    validation: isText(from.type) && isText(toType) ? from.validation : null,
  };
}

// Must match what the record commands write to record_event_field: text, number, uuid string,
// "YYYY-MM-DD", ISO-8601 UTC.

export function storedJson(type: FieldTypeKey, e: SQL): SQL {
  switch (fieldType(type).kind) {
    case "text": return sql`to_jsonb(${e})`;
    case "number": case "integer": return sql`to_jsonb(trim_scale(${e}))`;
    case "ref": return sql`to_jsonb(${e}::text)`;
    case "date": return sql`to_jsonb(to_char(${e}, 'YYYY-MM-DD'))`;
    case "datetime": return sql`to_jsonb(to_char(${e} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`;
    default: throw new Error(`no stored JSON for ${type}`);
  }
}

/** Stored JSON back into a column value (rollback restores). */
export function fromStoredJson(type: FieldTypeKey, j: SQL): SQL {
  const t = sql`(${j} #>> '{}')`;
  switch (fieldType(type).kind) {
    case "text": return t;
    case "number": case "integer": return sql`${t}::numeric`;
    case "ref": return sql`${t}::uuid`;
    case "date": return sql`${t}::date`;
    case "datetime": return sql`${t}::timestamptz`;
    default: throw new Error(`no column value for ${type}`);
  }
}

export interface ColumnRule {
  value: SQL;
  status: SQL;
  reason: SQL;
  /** The normalised shadow column's new value, when it can be derived exactly in SQL. */
  norm: SQL | null;
  /** Text-family targets whose normalised value must be recomputed by `normalise()` in JS for changed rows. */
  normInJs: boolean;
}

interface RuleInput {
  c: SQL; n: SQL | null; timezone: string;
  /** Where the value was already computed once (a lateral column): status and reason read it instead of recomputing. */
  vRef?: SQL;
}

const EMAIL_RE = `^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$`;
const PHONE_RE = `^\\+?[0-9 ()./-]{3,32}$`;
const URL_RE = `^https?://[^\\s/?#]+[^\\s]*$`;

/** A NULL value is failed, or ok when the source is blank. */
function statusOf(value: SQL, blank: SQL, lossy: SQL | null): SQL {
  return sql`CASE WHEN ${value} IS NULL THEN (CASE WHEN ${blank} THEN 'ok' ELSE 'failed' END)
    ${lossy ? sql`WHEN ${lossy} THEN 'lossy'` : sql``} ELSE 'ok' END`;
}
function reasonOf(value: SQL, blank: SQL, failed: SQL, lossy: SQL | null, lossyWhy: SQL | null): SQL {
  return sql`CASE WHEN ${value} IS NULL THEN (CASE WHEN ${blank} THEN NULL ELSE ${failed} END)
    ${lossy ? sql`WHEN ${lossy} THEN ${lossyWhy!}` : sql``} ELSE NULL END`;
}

function maxLengthOf(to: FieldDef): number {
  return to.validation?.maxLength ?? (to.type === "long_text" ? 100_000 : 2_000);
}

export function columnRule(from: FieldDef, to: FieldDef, { c, n, timezone, vRef }: RuleInput): ColumnRule {
  const f = from.type;
  const t = to.type;
  const tz = lit(timezone);

  if (isText(f) && isText(t)) {
    const oneLine = t !== "long_text";
    const base = oneLine ? sql`work_conv_one_line(${c})` : c;
    const max = litInt(maxLengthOf(to));
    let v: SQL;
    let failed: SQL;
    if (t === "email") {
      v = sql`CASE WHEN lower(${base}) ~ ${lit(EMAIL_RE)} AND length(${base}) <= ${max} THEN lower(${base}) END`;
      failed = sql`'Not an email address'`;
    } else if (t === "phone") {
      v = sql`CASE WHEN ${base} ~ ${lit(PHONE_RE)} THEN ${base} END`;
      failed = sql`'Not a phone number'`;
    } else if (t === "url") {
      v = sql`CASE WHEN ${base} ~* ${lit(URL_RE)} AND length(${base}) <= ${max} THEN ${base} END`;
      failed = sql`'Not a web address (http:// or https://)'`;
    } else {
      v = sql`CASE WHEN length(${base}) <= ${max} THEN NULLIF(${base}, '') END`;
      failed = sql`${lit(`Longer than ${maxLengthOf(to)} characters`)}`;
    }
    const blank = sql`btrim(${c}, E' \\t\\r\\n') = ''`;
    const lossy = oneLine ? sql`${c} ~ '[\\r\\n]'` : null;
    return {
      value: v, status: statusOf(vRef ?? v, blank, lossy),
      reason: reasonOf(vRef ?? v, blank, failed, lossy, sql`'Line breaks were joined into one line'`),
      norm: null, normInJs: true,
    };
  }

  if ((f === "text" || f === "long_text") && t === "number") {
    const d = to.options.decimals;
    const v = sql`work_conv_to_number(${c}, ${d === undefined ? sql`NULL::int` : litInt(d)})`;
    const blank = sql`btrim(${c}) = ''`;
    const lossy = sql`${vRef ?? v} <> work_conv_number(${c})`;
    return {
      value: v, status: statusOf(vRef ?? v, blank, lossy),
      reason: reasonOf(vRef ?? v, blank, sql`'Not a number (write 1234.5 or 1,234.5)'`, lossy,
        d === undefined ? sql`'More digits than a number keeps; rounded'` : sql`${lit(`Rounded to ${d} decimal places`)}`),
      norm: null, normInJs: false,
    };
  }

  if (f === "number" && isText(t)) {
    const v = sql`trim_scale(${c})::text`;
    return { value: v, status: sql`'ok'`, reason: sql`NULL::text`, norm: v, normInJs: false };
  }

  // select → text / long text: the option's label
  if (f === "select" && isText(t)) {
    const choices = from.options.choices ?? [];
    const labels = litJson(Object.fromEntries(choices.map((x) => [x.id, x.label])));
    const norms = litJson(Object.fromEntries(choices.map((x) => [x.id, normaliseForIndex(x.label)])));
    const v = sql`(${labels} ->> ${c}::text)`;
    return {
      value: v, status: statusOf(vRef ?? v, sql`false`, null),
      reason: reasonOf(vRef ?? v, sql`false`, sql`'Unknown option'`, null, null),
      norm: sql`(${norms} ->> ${c}::text)`, normInJs: false,
    };
  }

  if (f === "text" && t === "select") {
    const byNorm = litJson(Object.fromEntries((to.options.choices ?? []).filter((x) => !x.archived).map((x) => [normalise(x.label.trim()), x.id])));
    if (!n) throw new Error("text field without its normalised column");
    const v = sql`(${byNorm} ->> btrim(${n}))::uuid`;
    return {
      value: v, status: statusOf(vRef ?? v, sql`false`, null),
      reason: reasonOf(vRef ?? v, sql`false`, sql`'No option with that label'`, null, null),
      norm: null, normInJs: false,
    };
  }

  if (f === "text" && t === "date") {
    const v = sql`work_conv_date(${c})`;
    const blank = sql`btrim(${c}) = ''`;
    return {
      value: v, status: statusOf(vRef ?? v, blank, null),
      reason: reasonOf(vRef ?? v, blank, sql`'Not a date (write 2026-09-29 or 29/09/2026)'`, null, null),
      norm: null, normInJs: false,
    };
  }

  // date → datetime: midnight in the workspace's timezone
  if (f === "date" && t === "datetime") {
    return { value: sql`(${c}::timestamp AT TIME ZONE ${tz})`, status: sql`'ok'`, reason: sql`NULL::text`, norm: null, normInJs: false };
  }
  if (f === "date" && isText(t)) {
    const v = sql`to_char(${c}, 'YYYY-MM-DD')`;
    return { value: v, status: sql`'ok'`, reason: sql`NULL::text`, norm: v, normInJs: false };
  }
  // datetime → date: the calendar day in the workspace's timezone; a time of day is lost
  if (f === "datetime" && t === "date") {
    const lossy = sql`(${c} AT TIME ZONE ${tz})::time <> time '00:00'`;
    return {
      value: sql`(${c} AT TIME ZONE ${tz})::date`,
      status: sql`CASE WHEN ${lossy} THEN 'lossy' ELSE 'ok' END`,
      reason: sql`CASE WHEN ${lossy} THEN 'Time of day dropped (' || to_char(${c} AT TIME ZONE ${tz}, 'HH24:MI') || ')' END`,
      norm: null, normInJs: false,
    };
  }
  if (f === "datetime" && isText(t)) {
    const v = sql`to_char(${c} AT TIME ZONE ${tz}, 'YYYY-MM-DD HH24:MI')`;
    const lossy = sql`date_trunc('minute', ${c}) <> ${c}`;
    return {
      value: v, status: sql`CASE WHEN ${lossy} THEN 'lossy' ELSE 'ok' END`,
      reason: sql`CASE WHEN ${lossy} THEN 'Seconds dropped' END`, norm: v, normInJs: false,
    };
  }
  throw new Error(`no column rule ${f} → ${t}`);
}

/** No rule back (a rollback outside the matrix): every value comes from history or is lost. */
export function nullRule(to: FieldDef): ColumnRule {
  const sqlType = fieldType(to.type).sqlType!;
  return {
    value: sql.raw(`NULL::${sqlType}`), status: sql`'failed'`, reason: sql`'No rule converts this value back'`,
    norm: null, normInJs: isText(to.type),
  };
}

/** The same id if the target keeps it, else the same label. */
export function choiceMap(from: FieldDef, to: FieldDef): Record<string, string> {
  const target = (to.options.choices ?? []).filter((x) => !x.archived);
  const out: Record<string, string> = {};
  for (const c of from.options.choices ?? []) {
    const same = target.find((x) => x.id === c.id) ?? target.find((x) => normalise(x.label) === normalise(c.label));
    if (same) out[c.id] = same.id;
  }
  return out;
}

/** `mapped(e)`: the target value for one source id (people: the id itself). */
export function mapper(from: FieldDef, to: FieldDef): (e: SQL) => SQL {
  if (from.type === "person" || from.type === "people") return (e) => sql`(${e})::uuid`;
  const m = litJson(choiceMap(from, to));
  return (e) => sql`(${m} ->> (${e})::text)::uuid`;
}
