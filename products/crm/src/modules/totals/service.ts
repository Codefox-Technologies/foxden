import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, leads } from "@/db/schema";
import { companyGroupTotals, companyTotals, contactCountSql, openDealsSql } from "@/modules/companies/repository";
import { contactGroupTotals, contactOpenDealsSql, contactOwnerSql, contactTotals, type ContactListFilters } from "@/modules/contacts/repository";
import { activeCustomFields } from "@/modules/custom-fields/service";
import type { CustomEntity, CustomField } from "@/modules/custom-fields/values";
import { listBoardDeals, type BoardFilters } from "@/modules/deals/repository";
import { lastContactedAt, leadGroupTotals, leadTotals, type ListLeadsFilters } from "@/modules/leads/repository";
import type { CompanyListFilters } from "@/modules/companies/repository";
import { CUSTOM_PREFIX } from "@/modules/settings/column-choice";
import { EMPTY } from "@/modules/boards/columns";
import { CALC_LABELS, DEAL_TOTAL_COLUMNS, aggregate, calcsFor, dealTotals, type Calc, type TotalKind, type TotalResult } from "./calc";

/**
 * Totals under a list's columns (Corwin, Twenty's "Calculate"): one
 * query of aggregates over every record the list's filters match, not the
 * page on screen. Leads, Contacts and Companies are counted in SQL through
 * each repository's own WHERE; Opportunities over the rows `listBoardDeals`
 * returns, as its page holds them (`dealTotals`). The list pages and the
 * `column_totals` tool both come here.
 */

export const TOTAL_LISTS = ["leads", "contacts", "companies", "deals"] as const;
export type TotalList = (typeof TOTAL_LISTS)[number];

/** A refusal written for whoever asked: the pages never send one, `column_totals` passes it through (mcp/errors.ts). */
export class TotalsError extends Error {}

type Column = { kind: TotalKind; expr: SQL };
const MONEY_CALCS: readonly Calc[] = ["sum", "average", "min", "max"];
const text = (expr: SQL | SQL.Aliased | unknown): Column => ({ kind: "text", expr: sql`${expr}` });
/** An instant as ISO text, so the earliest and the latest are a text min and max. */
const instant = (expr: unknown): Column => ({ kind: "date", expr: sql`to_char((${expr}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')` });
const number = (expr: unknown): Column => ({ kind: "number", expr: sql`(${expr})::numeric` });

/** Each list's built-in columns, keyed as `modules/settings/columns.ts` names them. */
const BUILTIN: Record<Exclude<TotalList, "deals">, Record<string, Column>> = {
  leads: {
    name: text(contacts.firstName),
    jobTitle: text(contacts.jobTitle),
    company: text(companies.name),
    leadSource: text(leads.leadSource),
    source: text(leads.source),
    status: text(leads.status),
    location: text(leads.location),
    owner: text(leads.ownerId),
    createdAt: instant(leads.createdAt),
    lastContacted: instant(lastContactedAt(leads.contactId)),
  },
  contacts: {
    name: text(contacts.firstName),
    company: text(sql`(SELECT c.name FROM companies c WHERE c.id = ${contacts.companyId})`),
    location: text(contacts.location),
    emailPhone: text(sql`coalesce(nullif(btrim(${contacts.email}), ''), ${contacts.phone})`),
    source: text(contacts.source),
    deals: number(contactOpenDealsSql),
    owner: text(contactOwnerSql),
    createdAt: instant(contacts.createdAt),
  },
  companies: {
    name: text(companies.name),
    website: text(companies.website),
    contacts: number(contactCountSql),
    openDeals: number(openDealsSql),
    location: text(companies.location),
    createdAt: instant(companies.createdAt),
  },
};

const ENTITY: Record<Exclude<TotalList, "deals">, CustomEntity> = { leads: "lead", contacts: "contact", companies: "company" };
const TABLE = { leads, contacts, companies } as const;

/** An admin's own field as a column: numbers, dates and money by their type, everything else counted as text. */
function customColumn(list: Exclude<TotalList, "deals">, field: CustomField): Column {
  const raw = sql`(${TABLE[list].customFields} ->> ${field.key})`;
  if (field.type === "money") {
    // `{ amountCentimes, currency }` (custom-fields/values.ts) as "USD 1250000", one per record, for `moneyTotals`.
    const held = sql`(${TABLE[list].customFields} -> ${field.key})`;
    return {
      kind: "money",
      expr: sql`CASE WHEN jsonb_typeof(${held}) = 'object' AND (${held} ->> 'amountCentimes') ~ '^-?[0-9]+$' AND (${held} ->> 'currency') ~ '^[A-Z]{3}$' THEN (${held} ->> 'currency') || ' ' || (${held} ->> 'amountCentimes') END`,
    };
  }
  if (field.type === "number") return { kind: "number", expr: sql`CASE WHEN ${raw} ~ '^\\s*-?[0-9]+(\\.[0-9]+)?\\s*$' THEN ${raw}::numeric END` };
  if (field.type === "date") return { kind: "date", expr: sql`CASE WHEN ${raw} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN ${raw} END` };
  // A multi-select emptied of every option holds [].
  if (field.type === "multiselect") return text(sql`nullif(${raw}, '[]')`);
  return text(raw);
}

/** One aggregate, as text so nothing is rounded on the way (`TotalResult.value`). */
function aggregateSql(col: Column, calc: Calc): SQL {
  const v = col.kind === "text" ? sql`nullif(btrim((${col.expr})::text), '')` : col.expr;
  // ponytail: money brings its amounts back and sums them per currency in `moneyTotals`
  // (one text per record); a GROUP BY currency per column if a list ever holds millions.
  if (col.kind === "money" && MONEY_CALCS.includes(calc)) return sql`string_agg(${v}, ',')`;
  switch (calc) {
    case "count":
      return sql`count(*)::text`;
    case "empty":
      return sql`(count(*) FILTER (WHERE ${v} IS NULL))::text`;
    case "notEmpty":
      return sql`count(${v})::text`;
    case "percentEmpty":
      return sql`round(100.0 * count(*) FILTER (WHERE ${v} IS NULL) / nullif(count(*), 0), 1)::text`;
    case "sum":
      return sql`sum(${v})::text`;
    case "average":
      return sql`round(avg(${v}), 2)::text`;
    case "min":
    case "earliest":
      return sql`min(${v})::text`;
    case "max":
    case "latest":
      return sql`max(${v})::text`;
  }
}

/** A column a list can total: its kind, for the footer menu. */
interface TotalColumn {
  key: string;
  kind: TotalKind;
}

/** The columns `list` totals and the kind of each, custom fields (`cf.` keys) included. */
export async function totalColumns(db: DbOrTx, list: TotalList): Promise<TotalColumn[]> {
  if (list === "deals") return Object.entries(DEAL_TOTAL_COLUMNS).map(([key, c]) => ({ key, kind: c.kind }));
  const custom = await activeCustomFields(db, ENTITY[list]);
  return [
    ...Object.entries(BUILTIN[list]).map(([key, c]) => ({ key, kind: c.kind })),
    ...custom.map((f) => ({ key: `${CUSTOM_PREFIX}${f.key}`, kind: customColumn(list, f).kind })),
  ];
}

type TotalsFilters =
  | { list: "leads"; filters: ListLeadsFilters }
  | { list: "contacts"; filters: ContactListFilters }
  | { list: "companies"; filters: CompanyListFilters }
  | { list: "deals"; filters: BoardFilters };

/**
 * The totals `calcs` asks for, under the list's filters. `strict` refuses a
 * column the list does not have or a calculation its kind does not offer (the
 * tool); without it they are left out (a page read from a hand-edited address).
 */
export async function columnTotals(
  db: DbOrTx,
  input: TotalsFilters,
  calcs: Record<string, Calc>,
  { strict = false }: { strict?: boolean } = {},
): Promise<TotalResult[]> {
  const wanted = Object.entries(calcs);
  if (!wanted.length) return [];
  if (input.list === "deals") {
    for (const [column, calc] of wanted) check(input.list, column, calc, DEAL_TOTAL_COLUMNS[column]?.kind, strict);
    const rows = await listBoardDeals(db, input.filters);
    return dealTotals(
      rows.map((d) => ({
        companyName: d.companyName,
        stageName: d.stageName,
        valueCentimes: d.valueCentimes?.toString() ?? null,
        currency: d.currency,
        expectedClose: d.expectedClose,
        ownerId: d.ownerId,
        lastActivityAt: d.lastActivityAt?.toISOString() ?? null,
      })),
      calcs,
    );
  }
  const list = input.list;
  const custom = await activeCustomFields(db, ENTITY[list]);
  const columnOf = (key: string): Column | undefined => {
    if (!key.startsWith(CUSTOM_PREFIX)) return BUILTIN[list][key];
    const field = custom.find((f) => f.key === key.slice(CUSTOM_PREFIX.length));
    return field ? customColumn(list, field) : undefined;
  };
  const asked = wanted.flatMap(([column, calc]) => {
    const col = columnOf(column);
    return check(list, column, calc, col?.kind, strict) ? [{ column, calc, col: col! }] : [];
  });
  if (!asked.length) return [];
  // Aliases by position: a column key is a bound name, never SQL.
  const select = Object.fromEntries(asked.map((a, i) => [`t${i}`, aggregateSql(a.col, a.calc)]));
  const row =
    input.list === "leads"
      ? await leadTotals(db, input.filters, select)
      : input.list === "contacts"
        ? await contactTotals(db, input.filters, select)
        : await companyTotals(db, input.filters, select);
  return asked.map((a, i) => {
    const value = (row[`t${i}`] as string | null | undefined) ?? null;
    if (a.col.kind === "money" && MONEY_CALCS.includes(a.calc)) return { column: a.column, calc: a.calc, ...moneyTotals(a.calc, value) };
    return { column: a.column, calc: a.calc, value };
  });
}

/**
 * A board's total under each column (Corwin: "a total under each
 * column"): one money or number column summed per value of the field the board
 * groups by (`key`, the board's group expression), under the list's filters,
 * so a column's total counts every card it holds and not only the ones loaded.
 * Keyed by the column's value, `EMPTY` for none, as the board's counts are. A
 * column the list does not have, or one that does not add up, is no total.
 */
export async function boardTotals(db: DbOrTx, input: Exclude<TotalsFilters, { list: "deals" }>, key: SQL, column: string): Promise<Record<string, TotalResult>> {
  const list = input.list;
  const custom = await activeCustomFields(db, ENTITY[list]);
  const field = column.startsWith(CUSTOM_PREFIX) ? custom.find((f) => f.key === column.slice(CUSTOM_PREFIX.length)) : undefined;
  const col = field ? customColumn(list, field) : BUILTIN[list][column];
  if (!col || (col.kind !== "money" && col.kind !== "number")) return {};
  const select = { t: aggregateSql(col, "sum") };
  const rows =
    input.list === "leads"
      ? await leadGroupTotals(db, input.filters, select, key)
      : input.list === "contacts"
        ? await contactGroupTotals(db, input.filters, select, key)
        : await companyGroupTotals(db, input.filters, select, key);
  return Object.fromEntries(
    rows.map((row) => {
      const value = (row.t as string | null | undefined) ?? null;
      const result: TotalResult = col.kind === "money" ? { column, calc: "sum", ...moneyTotals("sum", value) } : { column, calc: "sum", value };
      return [(row.g as string | null) ?? EMPTY, result];
    }),
  );
}

/** The columns a board can total: those that add up, money and numbers. */
async function boardTotalColumns(db: DbOrTx, list: Exclude<TotalList, "deals">): Promise<string[]> {
  return (await totalColumns(db, list)).filter((c) => c.kind === "money" || c.kind === "number").map((c) => c.key);
}

/**
 * What a list page hands its board (Corwin): the columns Edit offers to
 * add up, with their labels, and the one the address asks for (`total`)
 * summed per board column. A `total` the list cannot add up is none.
 */
export async function boardTotalsSetup(
  db: DbOrTx,
  input: Exclude<TotalsFilters, { list: "deals" }>,
  key: SQL,
  total: string | undefined,
  labelOf: (column: string) => string,
) {
  const addable = await boardTotalColumns(db, input.list);
  const options = addable.map((column) => ({ key: column, label: labelOf(column) }));
  if (!total || !addable.includes(total)) return { options };
  return { options, column: total, label: labelOf(total), byColumn: await boardTotals(db, input, key, total) };
}

/** "USD 1250000,EUR 300" from `string_agg` as one answer per currency, never across two (Corwin). */
function moneyTotals(calc: Calc, joined: string | null): Pick<TotalResult, "value" | "currencies"> {
  const values = (joined ? joined.split(",") : []).map((one) => {
    const [currency = "", centimes = ""] = one.split(" ");
    return { currency, centimes };
  });
  return aggregate("money", calc, values);
}

function check(list: TotalList, column: string, calc: Calc, kind: TotalKind | undefined, strict: boolean): boolean {
  if (!kind) {
    if (strict) throw new TotalsError(`${list} have no column “${column}”: send a list_fields key (a manager's own field as cf.<key>).`);
    return false;
  }
  if (!calcsFor(kind).includes(calc)) {
    if (strict) throw new TotalsError(`“${column}” offers ${calcsFor(kind).map((c) => `${c} (${CALC_LABELS[c]})`).join(", ")}, not ${calc}.`);
    return false;
  }
  return true;
}
