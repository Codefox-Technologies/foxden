import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, deals, leads, partnerLeads, partners } from "@/db/schema";
import { formatCentimes } from "@/common/money";
import { relationNames } from "./service";
import { CustomFieldError, type CustomField } from "./values";

/**
 * A list filtered and sorted by its custom fields, from URL params a saved view keeps. Money:
 * `cf.<key>=USD` any amount in USD, `USD:1000` that or more (whole units), `USD:1000..5000`, `USD:..5000`.
 * Relation: a record id. Dropdown: an option's value or label. Yes/no: `true` / `false`. Number or date:
 * `10..20` (either side may be blank) or one value. Text: contains. `-` on any of them: nothing held.
 * `sort=cf.<key>` ranks money by currency, then amount, so two currencies are never ranked against each
 * other.
 */

export type CustomList = "leads" | "contacts" | "companies" | "deals" | "partners" | "partner_leads";
const TABLE = { leads, contacts, companies, deals, partners, partner_leads: partnerLeads } as const;

export const customParam = (key: string) => `cf.${key}`;
/** `cf.` is optional in an MCP tool's `fields`. */
export const customFieldParams = (fields: Readonly<Record<string, string>> = {}) =>
  Object.fromEntries(Object.entries(fields).map(([key, value]) => [customParam(key.replace(/^cf\./, "")), value]));
export const customSortKey = (key: string) => `cf.${key}`;
/** Money sorts by currency then amount. */
export const sortableField = (f: Pick<CustomField, "type">) => f.type === "money" || f.type === "number" || f.type === "date";
/** Every active one, each by its type. */
export const filterableFields = (fields: readonly CustomField[]) => fields.filter((f) => !f.archived);

const NUMBER = String.raw`-?\d{1,15}(?:\.\d{1,6})?`;
const DAY = String.raw`\d{4}-\d{2}-\d{2}`;
const NUMBER_RANGE = new RegExp(`^(${NUMBER})?\\.\\.(${NUMBER})?$`);
const DAY_RANGE = new RegExp(`^(${DAY})?\\.\\.(${DAY})?$`);
const MONEY = /^([A-Z]{3})(?::(\d{1,12})?(?:\.\.(\d{1,12})?)?)?$/;
/** Either end may be missing; one value is both. Null when it does not read. */
function rangeOf(said: string, one: RegExp, range: RegExp): [string | undefined, string | undefined] | null {
  if (one.test(said)) return [said, said];
  const m = range.exec(said);
  return m && (m[1] || m[2]) ? [m[1], m[2]] : null;
}
const likeText = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
/** A dropdown's option by its value or, as people and agents type it, its label. */
const optionOf = (field: CustomField, said: string) =>
  field.options.find((o) => o.value === said) ?? field.options.find((o) => o.label.toLowerCase() === said.toLowerCase());

/** Null when the value does not read for its type. */
function customCondition(column: AnyColumn | SQL, field: CustomField, said: string): SQL | null {
  const held = sql`${column} -> ${field.key}`;
  if (said === "-") return sql`NOT (${column} ? ${field.key})`;
  switch (field.type) {
    case "relation":
      return sql`${column} ->> ${field.key} = ${said}`;
    case "select": {
      const option = optionOf(field, said);
      return option ? sql`${column} ->> ${field.key} = ${option.value}` : null;
    }
    case "multiselect": {
      const option = optionOf(field, said);
      return option ? sql`${held} ? ${option.value}` : null;
    }
    case "checkbox":
      if (said !== "true" && said !== "false") return null;
      // A box never ticked is No as well.
      return said === "true" ? sql`${held} = 'true'::jsonb` : sql`coalesce(${held}, 'false'::jsonb) = 'false'::jsonb`;
    case "number": {
      const ends = rangeOf(said, new RegExp(`^${NUMBER}$`), NUMBER_RANGE);
      if (!ends) return null;
      // Only a stored number is cast, so a value of another type is no match rather than an error.
      const n = sql`(CASE WHEN jsonb_typeof(${held}) = 'number' THEN (${column} ->> ${field.key})::numeric END)`;
      return sql.join([ends[0] ? sql`${n} >= ${ends[0]}::numeric` : undefined, ends[1] ? sql`${n} <= ${ends[1]}::numeric` : undefined].filter((c): c is SQL => !!c), sql` AND `);
    }
    case "date": {
      const ends = rangeOf(said, new RegExp(`^${DAY}$`), DAY_RANGE);
      if (!ends) return null;
      // Stored YYYY-MM-DD, so text order is day order.
      const day = sql`${column} ->> ${field.key}`;
      return sql.join([ends[0] ? sql`${day} >= ${ends[0]}` : undefined, ends[1] ? sql`${day} <= ${ends[1]}` : undefined].filter((c): c is SQL => !!c), sql` AND `);
    }
    case "money": {
      const money = MONEY.exec(said.toUpperCase());
      if (!money) return null;
      const amount = sql`(${held} ->> 'amountCentimes')::numeric`;
      return sql.join(
        [
          sql`${held} ->> 'currency' = ${money[1]}`,
          money[2] ? sql`${amount} >= ${BigInt(money[2]) * 100n}::numeric` : undefined,
          money[3] ? sql`${amount} <= ${BigInt(money[3]) * 100n}::numeric` : undefined,
        ].filter((c): c is SQL => !!c),
        sql` AND `,
      );
    }
    default:
      return sql`${column} ->> ${field.key} ILIKE ${likeText(said)}`;
  }
}

const TAKES: Partial<Record<CustomField["type"], string>> = {
  money: "a currency (USD), USD:1000 (that many whole units or more) or USD:1000..5000",
  checkbox: "true or false",
  number: "a number or a range such as 10..20 (either end may be blank)",
  date: "a day (YYYY-MM-DD) or a range such as 2026-01-01..2026-03-31 (either end may be blank)",
  relation: "a linked record's id",
};

/**
 * The list pages read the address leniently (a value that does not read is no filter), but a tool or a
 * saved view must be refused, or a key nobody has would silently return everything.
 */
export function checkCustomFilters(fields: readonly CustomField[], params: Record<string, string | string[] | undefined>): void {
  const active = filterableFields(fields);
  for (const [name, raw] of Object.entries(params)) {
    if (!name.startsWith("cf.")) continue;
    const field = active.find((f) => customParam(f.key) === name);
    if (!field) {
      throw new CustomFieldError(
        active.length
          ? `${name}: no such field to filter by. Send one of ${active.map((f) => customParam(f.key)).join(", ")} (list_fields).`
          : `${name}: this record type has no fields of its own to filter by.`,
      );
    }
    const said = typeof raw === "string" ? raw.trim() : "";
    if (said && !customCondition(sql`custom_fields`, field, said)) {
      const takes = field.type === "select" || field.type === "multiselect" ? `one of ${field.options.map((o) => o.value).join(", ")}` : (TAKES[field.type] ?? "some text");
      throw new CustomFieldError(`${name}: “${said}” is not a ${field.label} filter. It takes ${takes}, or - for not set.`);
    }
  }
}

export interface CustomListQuery {
  where: SQL[];
  order?: SQL;
}

/** Values that do not parse are no filter. */
export function customListQuery(
  list: CustomList,
  fields: readonly CustomField[],
  params: Record<string, string | string[] | undefined>,
  sort: { key?: string; dir?: string; tiebreak: AnyColumn },
): CustomListQuery {
  const column = TABLE[list].customFields;
  const where: SQL[] = [];
  for (const field of filterableFields(fields)) {
    const raw = params[customParam(field.key)];
    const said = typeof raw === "string" ? raw.trim() : "";
    const condition = said ? customCondition(column, field, said) : null;
    if (condition) where.push(condition);
  }
  const field = fields.find((f) => !f.archived && sortableField(f) && customSortKey(f.key) === sort.key);
  const dir = sql.raw(sort.dir === "asc" ? "asc" : "desc");
  const by =
    field?.type === "money"
      ? sql`${column} -> ${field.key} ->> 'currency' asc nulls last, (${column} -> ${field.key} ->> 'amountCentimes')::numeric ${dir} nulls last`
      : field?.type === "number"
        ? sql`(CASE WHEN jsonb_typeof(${column} -> ${field.key}) = 'number' THEN (${column} ->> ${field.key})::numeric END) ${dir} nulls last`
        : field
          ? sql`${column} ->> ${field.key} ${dir} nulls last`
          : undefined;
  const order = by ? sql`${by}, ${sort.tiebreak} desc` : undefined;
  return { where, order };
}

/** "A to B", "A or more", "B or less", or the one value when both ends are it. */
const between = (from: string | undefined, to: string | undefined, show: (v: string) => string) =>
  from && to ? (from === to ? show(from) : `${show(from)} to ${show(to)}`) : from ? `${show(from)} or more` : `${show(to!)} or less`;
const dayShown = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;

/** A typed filter as the Filter menu's token reads it, or null for a value that is picked rather than typed. */
function typedLabel(field: CustomField, said: string): string | null {
  if (!said || said === "-") return null;
  if (field.type === "money") {
    const m = MONEY.exec(said.toUpperCase());
    if (!m || (!m[2] && !m[3])) return null;
    const shown = (whole: string) => formatCentimes(BigInt(whole) * 100n, m[1]!);
    return between(m[2], m[3], shown);
  }
  if (field.type === "number") {
    const ends = rangeOf(said, new RegExp(`^${NUMBER}$`), NUMBER_RANGE);
    return ends && between(ends[0], ends[1], (v) => Number(v).toLocaleString("en-GB", { maximumFractionDigits: 6 }));
  }
  if (field.type === "date") {
    const ends = rangeOf(said, new RegExp(`^${DAY}$`), DAY_RANGE);
    return ends && (ends[0] && ends[1] ? between(ends[0], ends[1], dayShown) : ends[0] ? `From ${dayShown(ends[0])}` : `Until ${dayShown(ends[1]!)}`);
  }
  if (["select", "multiselect", "checkbox", "relation"].includes(field.type)) return null;
  return `Contains “${said}”`;
}

/** A range on a number, a date and money; words on text. */
function entryOf(field: CustomField): { kind: "text" | "number" | "date"; units?: string[] } | undefined {
  if (field.type === "money") return { kind: "number", units: field.currencies ?? [] };
  if (field.type === "number" || field.type === "date") return { kind: field.type };
  if (["select", "multiselect", "checkbox", "relation"].includes(field.type)) return undefined;
  return { kind: "text" };
}

/**
 * A relation offers only records that some record links to now. A typed value on now is one more option,
 * so the menu shows it set.
 */
export async function customFacets(
  db: DbOrTx,
  list: CustomList,
  fields: readonly CustomField[],
  params: Record<string, string | string[] | undefined>,
) {
  const shown = filterableFields(fields);
  const column = TABLE[list].customFields;
  const facets = await Promise.all(
    shown.map(async (field) => {
      const name = customParam(field.key);
      const said = String(params[name] ?? "").trim();
      const base = { name, label: field.label, anyLabel: `Any ${field.label.toLowerCase()}` };
      let options: Array<{ value: string; label: string }> = [];
      if (field.type === "checkbox") {
        // No includes never ticked, so there is no Not set to add.
        return { ...base, options: [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] };
      } else if (field.type === "money") {
        options = (field.currencies ?? []).map((currency) => ({ value: currency, label: `Any amount in ${currency}` }));
      } else if (field.type === "select" || field.type === "multiselect") {
        options = field.options.filter((o) => !o.archived).map((o) => ({ value: o.value, label: o.label }));
      } else if (field.type === "relation") {
        // The first 200 records linked to; a search box past that.
        const held = await db
          .selectDistinct({ id: sql<string>`${column} ->> ${field.key}` })
          .from(TABLE[list])
          .where(sql`${column} ? ${field.key}`)
          .limit(200);
        const names = await relationNames(db, [field], held.map((r) => ({ [field.key]: r.id })));
        options = [...names].map(([id, r]) => ({ value: id, label: r.name })).sort((a, b) => a.label.localeCompare(b.label));
      }
      const typed = typedLabel(field, said);
      if (typed) options.push({ value: field.type === "money" ? said.toUpperCase() : said, label: typed });
      const entry = entryOf(field);
      return {
        ...base,
        options: [...options, { value: "-", label: "Not set" }],
        ...(entry ? { entry } : {}),
        ...(field.type === "money" ? { atLeast: field.currencies ?? [] } : {}),
      };
    }),
  );
  const values = Object.fromEntries(shown.map((f) => [customParam(f.key), String(params[customParam(f.key)] ?? "")]));
  return { facets, values };
}
