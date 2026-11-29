import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, deals, leads, partnerLeads, partners } from "@/db/schema";
import { formatCentimes } from "@/common/money";
import { relationNames } from "./service";
import { CustomFieldError, type CustomField } from "./values";

/**
 * The Leads, Contacts and Companies lists filtered and sorted by an admin's
 * money and relation fields (Corwin), and by their
 * dropdowns and yes/no fields too (PLAT-08), from the Filter menu or the
 * column's heading. Each is a URL param, so a saved view keeps it like any
 * other filter:
 *
 * - `cf.<key>=USD` any amount in USD, `cf.<key>=USD:1000` 1 000 USD or more
 *   (whole units), `USD:1000..5000` between the two, `USD:..5000` up to it,
 *   on a money field;
 * - `cf.<key>=cmp_…` the records linking to that one, on a relation;
 * - `cf.<key>=<option>` the records holding that option, on a dropdown
 *   (one of them, on a multi-select), by its value or its label;
 * - `cf.<key>=true` / `false` on a yes/no field;
 * - `cf.<key>=10..20` (either side may be blank) or `10`, on a number, and
 *   `2026-01-01..2026-03-31` or one day, on a date (smoke test);
 * - `cf.<key>=<text>` the records whose text contains it, on the text fields;
 * - `cf.<key>=-` the records holding nothing in it, on any of them;
 * - `sort=cf.<key>` a money column: by currency, then by amount, so two
 *   currencies are never ranked against each other; a number or a date column by it.
 *
 * The Partners and Partnership leads lists (K2), and their
 * list_partners / list_partner_leads `fields`; Opportunities
 * and every list_* tool's `fields`.
 */

export type CustomList = "leads" | "contacts" | "companies" | "deals" | "partners" | "partner_leads";
const TABLE = { leads, contacts, companies, deals, partners, partner_leads: partnerLeads } as const;

/** The URL param a field filters by. */
export const customParam = (key: string) => `cf.${key}`;
/** An MCP tool's `fields` ({key: value}, `cf.` optional) as the address's params (K2). */
export const customFieldParams = (fields: Readonly<Record<string, string>> = {}) =>
  Object.fromEntries(Object.entries(fields).map(([key, value]) => [customParam(key.replace(/^cf\./, "")), value]));
/** The sort key of a money, number or date column. */
export const customSortKey = (key: string) => `cf.${key}`;
/** The columns a list sorts by on the server: money by currency then amount, a number, a date. */
export const sortableField = (f: Pick<CustomField, "type">) => f.type === "money" || f.type === "number" || f.type === "date";
/** The fields a list filters by: every active one, each by its type. */
export const filterableFields = (fields: readonly CustomField[]) => fields.filter((f) => !f.archived);

const NUMBER = String.raw`-?\d{1,15}(?:\.\d{1,6})?`;
const DAY = String.raw`\d{4}-\d{2}-\d{2}`;
const NUMBER_RANGE = new RegExp(`^(${NUMBER})?\\.\\.(${NUMBER})?$`);
const DAY_RANGE = new RegExp(`^(${DAY})?\\.\\.(${DAY})?$`);
const MONEY = /^([A-Z]{3})(?::(\d{1,12})?(?:\.\.(\d{1,12})?)?)?$/;
/** A typed range as its two ends, either missing; one value is both. Null when it does not read. */
function rangeOf(said: string, one: RegExp, range: RegExp): [string | undefined, string | undefined] | null {
  if (one.test(said)) return [said, said];
  const m = range.exec(said);
  return m && (m[1] || m[2]) ? [m[1], m[2]] : null;
}
const likeText = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
/** A dropdown's option by its value or, as people and agents type it, its label. */
const optionOf = (field: CustomField, said: string) =>
  field.options.find((o) => o.value === said) ?? field.options.find((o) => o.label.toLowerCase() === said.toLowerCase());

/** One field's filter as SQL over `column`, or null when the value does not read for its type. */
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
      // The text fields: contains, any case.
      return sql`${column} ->> ${field.key} ILIKE ${likeText(said)}`;
  }
}

/** What a filter on each type takes, for a refusal. */
const TAKES: Partial<Record<CustomField["type"], string>> = {
  money: "a currency (USD), USD:1000 (that many whole units or more) or USD:1000..5000",
  checkbox: "true or false",
  number: "a number or a range such as 10..20 (either end may be blank)",
  date: "a day (YYYY-MM-DD) or a range such as 2026-01-01..2026-03-31 (either end may be blank)",
  relation: "a linked record's id",
};

/**
 * The `cf.<key>` params of a query checked against the record type's active
 * fields (smoke test: `save_view` refused `cf.emergency`, and a tool
 * sent a key nobody has silently got everything back). Throws the first
 * problem in words for whoever sent it; the list pages read the address
 * leniently instead, a value that does not read being no filter.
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
  /** Conditions to AND onto the list's own. */
  where: SQL[];
  /** The list's ORDER BY when it is sorted by a money column, its tiebreak included. */
  order?: SQL;
}

/** What the list's address asks of its custom fields, as SQL over the list's own table. Values that do not parse are no filter. */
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

/** What a facet types rather than picks (`FilterFacet.entry`): a range on a number, a date and money, words on text. */
function entryOf(field: CustomField): { kind: "text" | "number" | "date"; units?: string[] } | undefined {
  if (field.type === "money") return { kind: "number", units: field.currencies ?? [] };
  if (field.type === "number" || field.type === "date") return { kind: field.type };
  if (["select", "multiselect", "checkbox", "relation"].includes(field.type)) return undefined;
  return { kind: "text" };
}

/**
 * The Filter menu's facets for the list's own fields: a money field's
 * currencies, then a From and To in one of them (any amount, never a
 * fixed ladder of steps; ranges); a dropdown's options; Yes and No; a
 * relation's records that some record links to now, by name; a From and To
 * on a number or a date, and a box on text. Each ends with Not set, and a
 * typed value on now is one more option, so the menu shows it set.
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
        // ponytail: the first 200 records linked to, which is every one on a CRM this size; a search box past that.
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
        // The money heading's At least.
        ...(field.type === "money" ? { atLeast: field.currencies ?? [] } : {}),
      };
    }),
  );
  const values = Object.fromEntries(shown.map((f) => [customParam(f.key), String(params[customParam(f.key)] ?? "")]));
  return { facets, values };
}
