import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { businessDateString, businessWallClock } from "@/common/business-days";
import { businessTimeZone } from "@/config/env";
import { OBJECTS, type BuiltinField } from "@/modules/data-model/catalog";
import { activeCustomFields, customReportFields } from "@/modules/custom-fields/service";
import type { CustomEntity } from "@/modules/custom-fields/values";
import { renameLead } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";
import { addDays } from "@/common/date-math";
import { calendarRange, isDay, type CalendarRange } from "./days";

/**
 * The calendar view of a list (Corwin): which date fields a list can be
 * laid out on, the condition that keeps a list's rows to the days on screen,
 * and the day a record lands on. The fields are the field catalogue's dates
 * and an admin's own date fields, so a field `list_fields` names is one the
 * calendar offers. A list reads its rows through its own repository (`within`
 * on each list's filters), so every filter and search on screen applies.
 */

export const CALENDAR_LISTS = ["leads", "contacts", "companies", "deals", "tasks"] as const;
export type CalendarList = (typeof CALENDAR_LISTS)[number];
export const isCalendarList = (value: unknown): value is CalendarList =>
  typeof value === "string" && (CALENDAR_LISTS as readonly string[]).includes(value);

const ENTITY = { leads: "lead", contacts: "contact", companies: "company", deals: "deal", tasks: "task" } as const;

/** The date each list opens on: the one somebody plans by, else when the record arrived. */
const DEFAULT: Record<CalendarList, string> = {
  leads: "createdAt",
  contacts: "createdAt",
  companies: "createdAt",
  deals: "expectedClose",
  tasks: "dueAt",
};

/** The built-in dates a drop may change, through the record page's own save. The rest are stamped by what happened. */
const EDITABLE: Record<CalendarList, readonly string[]> = {
  leads: [],
  contacts: [],
  companies: [],
  deals: ["expectedClose"],
  tasks: ["dueAt"],
};

/** Rows a calendar loads at most; the rest are said, not dropped silently. */
export const CALENDAR_CAP = 1000;

interface CalendarField {
  key: string;
  label: string;
  /** A `date` has no time of day; a `datetime` is an instant, placed on the business clock. */
  type: "date" | "datetime";
  /** A drop on another day changes it. */
  editable: boolean;
  /** An admin's own field, read from the record's `customFields`. */
  custom: boolean;
  column: BuiltinField["column"];
}

/** The dates `list` can be laid out on: the built-in ones, then an admin's date fields. */
export async function calendarFields(db: DbOrTx, list: CalendarList): Promise<CalendarField[]> {
  const entity = ENTITY[list];
  const [settings, custom] = await Promise.all([
    getSettings(db),
    entity === "task" ? Promise.resolve([]) : activeCustomFields(db, entity as CustomEntity),
  ]);
  const builtin = OBJECTS[entity].fields
    .filter((f) => (f.type === "date" || f.type === "datetime") && (!f.gate || f.gate()))
    .map((f): CalendarField => ({
      key: f.key,
      label: renameLead(f.label, settings.leadNoun),
      type: f.type as "date" | "datetime",
      editable: EDITABLE[list].includes(f.key),
      custom: false,
      column: f.column,
    }));
  const own = customReportFields(custom)
    .filter((f) => f.type === "date")
    .map((f): CalendarField => ({ key: f.key, label: f.label, type: "date", editable: true, custom: true, column: f.column }));
  // The default first, so the Date menu opens on it.
  return [...builtin, ...own].sort((a, b) => Number(b.key === DEFAULT[list]) - Number(a.key === DEFAULT[list]));
}

/** Midnight starting a business day, in the field's own type (as the report engine bounds a day). */
function dayStart(field: Pick<CalendarField, "type">, day: string, zone: string): SQL {
  return field.type === "date" ? sql`${day}::date` : sql`${businessWallClock(day, "00:00", zone).toISOString()}::timestamptz`;
}

/** The rows whose `field` falls on a day from `from` to `to`, both whole on the business clock. */
export function calendarWithin(field: Pick<CalendarField, "type" | "column">, from: string, to: string, zone = businessTimeZone()): SQL {
  return sql`${field.column} >= ${dayStart(field, from, zone)} AND ${field.column} < ${dayStart(field, addDays(to, 1), zone)}`;
}

/**
 * The day a record's value lands on: an instant on the business clock (an
 * enquiry at 23:30 UTC is the next morning in Dubai), a date as it is. No
 * value, or one that is not a day, is no day.
 */
export function recordDay(value: unknown, zone = businessTimeZone()): string | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : businessDateString(value, zone);
  return isDay(value) ? value : null;
}

/** A field's value on a row: its own column's key, or an admin field's stored value. */
export function fieldValue(field: Pick<CalendarField, "key" | "custom">, row: object, custom?: Record<string, unknown>): unknown {
  return field.custom ? custom?.[field.key] : (row as Record<string, unknown>)[field.key];
}

interface CalendarSetup {
  range: CalendarRange;
  fields: CalendarField[];
  field: CalendarField;
  today: string;
  /** The list's rows on the days drawn; goes on its filters as `within`. */
  within: SQL;
}

/** What a list page needs for its calendar: the field in the URL's `date` (else the list's default), and the days the URL's `month` or `week` draws. */
export async function calendarSetup(
  db: DbOrTx,
  list: CalendarList,
  params: { date?: unknown; month?: unknown; week?: unknown },
  now = new Date(),
): Promise<CalendarSetup> {
  const fields = await calendarFields(db, list);
  const field = fields.find((f) => f.key === params.date) ?? fields[0]!;
  const today = businessDateString(now);
  const range = calendarRange(params, today);
  return { range, fields, field, today, within: calendarWithin(field, range.from, range.to) };
}

/** What `RecordCalendar` takes from a setup: plain data, never a column or a condition, which cannot cross to the browser. */
export function calendarProps({ range, fields, field, today }: CalendarSetup) {
  return {
    range,
    today,
    field: { key: field.key, label: field.label, editable: field.editable },
    fields: fields.map((f) => ({ key: f.key, label: f.label })),
  };
}

/** A refusal written for whoever asked; `mcp/errors.ts` passes it through. */
export class CalendarError extends Error {}

/**
 * The list tools' date range (`dateField`, `dateFrom`, `dateTo`): the rows
 * whose date falls between two days, both included, on the business clock.
 * Undefined when none is asked for.
 */
export interface DateRangeInput {
  dateField?: string;
  dateFrom?: string;
  dateTo?: string;
}

export async function dateRangeFilter(db: DbOrTx, list: CalendarList, input: DateRangeInput): Promise<SQL | undefined> {
  if (!input.dateField && !input.dateFrom && !input.dateTo) return undefined;
  const fields = await calendarFields(db, list);
  const field = input.dateField === undefined ? fields[0]! : fields.find((f) => f.key === input.dateField);
  if (!field) throw new CalendarError(`${list} have no date “${input.dateField}”: send one of ${fields.map((f) => f.key).join(", ")}.`);
  for (const day of [input.dateFrom, input.dateTo]) {
    if (day !== undefined && !isDay(day)) throw new CalendarError(`Send dateFrom and dateTo as days, YYYY-MM-DD (“${day}” is not one).`);
  }
  if (input.dateFrom && input.dateTo && input.dateFrom > input.dateTo) throw new CalendarError(`dateTo (${input.dateTo}) is before dateFrom (${input.dateFrom}).`);
  const zone = businessTimeZone();
  const from = input.dateFrom ? sql`${field.column} >= ${dayStart(field, input.dateFrom, zone)}` : sql`${field.column} IS NOT NULL`;
  return input.dateTo ? sql`${from} AND ${field.column} < ${dayStart(field, addDays(input.dateTo, 1), zone)}` : from;
}
