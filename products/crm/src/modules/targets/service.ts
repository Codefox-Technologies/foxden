import { and, eq, isNull, sql as dsql } from "drizzle-orm";
import { z } from "zod/v3";
import { businessDateString, businessDayBounds, businessWeekStart, isBusinessDay } from "@/common/business-days";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { salesTargets } from "@/db/schema";
import { OBJECTS, type ObjectKey } from "@/modules/data-model/catalog";
import { PRESETS, RATE_WIDGETS, presetByKey, type Preset } from "@/modules/dashboards/presets";
import { checkReport, reportFields, runReport } from "@/modules/reporting/aggregate";
import { ReportError } from "@/modules/reporting/errors";
import { parseReportQuery, type ReportQuery } from "@/modules/reporting/report-query";
import { getSettings, resolveCurrency } from "@/modules/settings/registry";

/**
 * Team target = null ownerId. The DB unique index (NULLS NOT DISTINCT, migration 0089) on owner, period,
 * start and currency makes `setTarget` an upsert. Money is bigint cents, a string at the boundary.
 */

/**
 * A day the calendar has. The snap below is month arithmetic, so "2026-13-01" would be stored as January
 * 2027 without a word.
 */
export const periodDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "periodStart must be YYYY-MM-DD")
  .refine((value) => {
    const [y, m, d] = value.split("-").map(Number) as [number, number, number];
    const day = new Date(Date.UTC(y, m - 1, d));
    return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d;
  }, "periodStart is not a date on the calendar");

const setTargetSchema = z
  .object({
    // Omit / null = the team-level target.
    ownerId: z.string().min(1).nullable().optional(),
    // Day and week for a measure target only: revenue is a month, quarter or year.
    period: z.enum(["day", "week", "month", "quarter", "year"]),
    // Normalized to the period's first day before storing. A measure target without one stands for every
    // period.
    periodStart: periodDate.optional(),
    targetValueCentimes: z
      .string()
      .regex(/^\d+$/, "targetValueCentimes must be a non-negative integer string (cents)")
      .optional(),
    // Shape only: the currencies are a setting, so `resolveCurrency` below is the guard. A target counts only
    // deals in its own currency, so one the instance does not bill in could never be met.
    currency: z.string().max(3).optional(),
    /**
     * A report preset's key ("outreach_calls"), or a report query whose dateRange names the date that puts a
     * record in the period.
     */
    measure: z.union([z.string().trim().min(1).max(64), z.record(z.unknown())]).optional(),
    /** The number to reach, in the measure's units (major units of its currency for money). 0 retires it. */
    targetValue: z.number().finite().min(0).max(1e12).optional(),
  })
  .superRefine((t, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
    if (t.measure !== undefined) {
      if (t.targetValue === undefined) issue("targetValue", "a measure target needs targetValue, in the measure's units");
      if (t.targetValueCentimes !== undefined) issue("targetValueCentimes", "send targetValue with a measure; targetValueCentimes is a revenue target's");
      if (t.periodStart !== undefined && (t.period === "day" || t.period === "week")) issue("periodStart", "a day or week target stands for every day or week: leave periodStart out");
      return;
    }
    if (t.period === "day" || t.period === "week") issue("period", "a revenue target is a month, quarter or year; for a day or a week, send a measure");
    if (t.periodStart === undefined) issue("periodStart", "a revenue target needs periodStart (YYYY-MM-DD)");
    if (t.targetValueCentimes === undefined) issue("targetValueCentimes", "send targetValueCentimes, or a measure with targetValue");
    if (t.targetValue !== undefined) issue("targetValue", "targetValue goes with a measure");
  });
type SetTargetInput = z.input<typeof setTargetSchema>;
type RevenuePeriod = "month" | "quarter" | "year";

/**
 * A year runs twelve months from setting `fiscal_year_start_month` (1 = the calendar year), and quarters
 * are three-month blocks counted from that same month: with 3 they start in March, June, September and
 * December.
 */
export function normalizePeriodStart(
  period: "month" | "quarter" | "year",
  date: string,
  fiscalYearStartMonth = 1,
): string {
  const [y, m] = date.split("-").map(Number) as [number, number];
  const span = period === "year" ? 12 : period === "quarter" ? 3 : 1;
  const index = y * 12 + (m - 1);
  const into = (((index - (fiscalYearStartMonth - 1)) % span) + span) % span;
  const start = index - into;
  return `${Math.floor(start / 12)}-${String((start % 12) + 1).padStart(2, "0")}-01`;
}

/**
 * On the business calendar, never the UTC clock, which names the wrong month for the first or last hours
 * of one.
 */
function currentPeriodStart(
  period: "month" | "quarter" | "year",
  now: Date = new Date(),
  fiscalYearStartMonth = 1,
): string {
  return normalizePeriodStart(period, businessDateString(now), fiscalYearStartMonth);
}

export async function setTarget(
  tx: DbOrTx,
  input: SetTargetInput,
): Promise<{ targetId: string; created: boolean }> {
  const data = setTargetSchema.parse(input);
  if (data.measure !== undefined) return setMeasureTarget(tx, data);
  const period = data.period as RevenuePeriod;
  // Stored under the financial-year window, which is the one `targetProgress` looks it up by.
  const { fiscalYearStartMonth } = await getSettings(tx);
  const periodStart = normalizePeriodStart(period, data.periodStart!, fiscalYearStartMonth);
  const value = BigInt(data.targetValueCentimes!);
  const currency = await resolveCurrency(tx, data.currency);
  const id = newId("tgt");
  const rows = await tx
    .insert(salesTargets)
    .values({
      id,
      ownerId: data.ownerId ?? null,
      period,
      periodStart,
      targetValueCentimes: value,
      currency,
    })
    .onConflictDoUpdate({
      // Currency is part of the key, not the SET: otherwise saving an AED target would overwrite the USD one and
      // re-denominate it.
      target: [salesTargets.ownerId, salesTargets.period, salesTargets.periodStart, salesTargets.currency, salesTargets.measureKey],
      set: { targetValueCentimes: value, updatedAt: dsql`now()` },
    })
    .returning({ id: salesTargets.id });
  const targetId = rows[0]!.id;
  return { targetId, created: targetId === id };
}

interface ListTargetsFilters {
  period?: "month" | "quarter" | "year";
  scope?: "team" | "rep";
  ownerId?: string;
  periodStart?: string;
}

interface SalesTargetRow {
  id: string;
  ownerId: string | null;
  period: "month" | "quarter" | "year";
  periodStart: string;
  targetValueCentimes: string;
  currency: string;
}

export async function listTargets(
  db: DbOrTx,
  filters: ListTargetsFilters = {},
): Promise<SalesTargetRow[]> {
  // Revenue targets: a measure target is `listMeasureTargets`'.
  const conds = [isNull(salesTargets.measure)];
  if (filters.period) conds.push(eq(salesTargets.period, filters.period));
  if (filters.scope === "team") conds.push(isNull(salesTargets.ownerId));
  if (filters.scope === "rep") conds.push(dsql`${salesTargets.ownerId} IS NOT NULL`);
  if (filters.ownerId) conds.push(eq(salesTargets.ownerId, filters.ownerId));
  if (filters.periodStart) conds.push(eq(salesTargets.periodStart, filters.periodStart));
  const rows = await db
    .select()
    .from(salesTargets)
    .where(and(...conds))
    // A period can hold a target per currency, so the start alone is no fixed order, and the settings page
    // pages through the groups.
    .orderBy(salesTargets.periodStart, salesTargets.period, salesTargets.currency);
  return rows.map((r) => ({
    id: r.id,
    ownerId: r.ownerId,
    period: r.period as RevenuePeriod,
    periodStart: r.periodStart!,
    targetValueCentimes: r.targetValueCentimes!.toString(),
    currency: r.currency,
  }));
}

/**
 * Parsed, so one measure has one form and one `measure_key`. Without an owner (the target's owner is whose
 * records count) and dated over all time, since the target's period is the window. Refused when it is not
 * one number in one currency.
 */
async function targetMeasure(db: DbOrTx, input: string | Record<string, unknown>): Promise<ReportQuery> {
  let raw: unknown = input;
  if (typeof input === "string") {
    const preset = presetByKey(input);
    if (!preset) throw new TargetError(`measure: no report preset “${input}”; send a preset's key from list_dashboards, or a report query.`);
    raw = preset.config.query;
  }
  const query = parseReportQuery(raw);
  if (query.groupBy || query.splitBy) throw new TargetError("measure: a target is one number, so leave out groupBy and splitBy.");
  if (!query.dateRange) throw new TargetError("measure: send dateRange.field, the date that puts a record in the target's period.");
  const field = reportFields(query.object as ObjectKey).find((f) => f.key === (query.measure as { field?: string }).field);
  if (field?.type === "money" && !(query.measure as { currency?: string }).currency) {
    throw new TargetError("measure: a target on money is in one currency: send measure.currency.");
  }
  const { owner: _owner, limit: _limit, sort: _sort, ...rest } = query;
  const stored = { ...rest, dateRange: { field: query.dateRange.field, preset: "all_time" as const } };
  // A calling target is allowed before the first call is made.
  await checkReport(db, stored).catch((err) => {
    if (!(err instanceof ReportError && err.unavailable === "call")) throw err;
  });
  return stored;
}

export class TargetError extends Error {}

const PERIOD_PRESET = { day: "today", week: "this_week", month: "this_month", quarter: "this_quarter", year: "this_year" } as const;
type TargetPeriod = keyof typeof PERIOD_PRESET;

function outreachCalls(): Record<string, unknown> {
  const query = presetByKey("outreach_calls")!.config.query;
  return { ...query, measure: { fn: "count" }, dateRange: { field: query.dateRange!.field, preset: "all_time" } };
}

async function setMeasureTarget(
  tx: DbOrTx,
  data: z.output<typeof setTargetSchema>,
): Promise<{ targetId: string; created: boolean }> {
  const measure = await targetMeasure(tx, data.measure!);
  const { fiscalYearStartMonth } = await getSettings(tx);
  const periodStart = data.periodStart ? normalizePeriodStart(data.period as RevenuePeriod, data.periodStart, fiscalYearStartMonth) : null;
  const value = String(data.targetValue!);
  const id = newId("tgt");
  const [row] = await tx
    .insert(salesTargets)
    .values({ id, ownerId: data.ownerId ?? null, period: data.period, periodStart, currency: "", measure, targetValue: value })
    .onConflictDoUpdate({
      target: [salesTargets.ownerId, salesTargets.period, salesTargets.periodStart, salesTargets.currency, salesTargets.measureKey],
      set: { targetValue: value, updatedAt: dsql`now()` },
    })
    .returning({ id: salesTargets.id });
  return { targetId: row!.id, created: row!.id === id };
}

const isOutreachCalls = (measure: unknown) => JSON.stringify(sorted(measure)) === JSON.stringify(sorted(outreachCalls()));
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sorted(v)]));
  return value;
}

interface MeasureTargetRow {
  id: string;
  ownerId: string | null;
  period: TargetPeriod;
  /** Null: it stands for every period. */
  periodStart: string | null;
  measure: Record<string, unknown>;
  label: string;
  /** The report preset it counts, when it is one: the card's "Add a target" picks by it. */
  preset: string | null;
  /** One of the calling targets, which the card shows on their own. */
  callTarget: boolean;
  targetValue: number;
}

/** The report preset a stored measure is, whatever currency it names, if it is one. */
function presetOf(measure: Record<string, unknown>): Preset | undefined {
  const plain = (q: Record<string, unknown>) => {
    const { currency: _currency, ...m } = (q.measure ?? { fn: "count" }) as Record<string, unknown>;
    return JSON.stringify(sorted({ ...q, measure: m, dateRange: { field: (q.dateRange as { field: string }).field } }));
  };
  return [...(PRESETS as readonly Preset[]), ...RATE_WIDGETS].find((p) => {
    const query = parseReportQuery(p.config.query);
    return !query.groupBy && query.dateRange !== undefined && plain(query) === plain(measure);
  });
}

function measureLabel(measure: Record<string, unknown>): string {
  const m = measure.measure as { fn: string; field?: string; currency?: string } | undefined;
  const currency = m?.currency ? ` (${m.currency})` : "";
  const preset = presetOf(measure);
  if (preset) return preset.title + currency;
  const object = OBJECTS[measure.object as ObjectKey]?.label ?? String(measure.object);
  return m && m.fn !== "count" ? `${object}: ${m.fn} of ${m.field ?? "a rate"}${currency}` : object;
}

export function targetPresetOptions(presets: ReadonlyArray<{ key: string; title: string; config: { query: unknown } }>): Array<{ key: string; title: string; money: boolean }> {
  return presets.flatMap((p) => {
    const query = parseReportQuery(p.config.query);
    if (query.groupBy || !query.dateRange) return [];
    const field = reportFields(query.object as ObjectKey).find((f) => f.key === (query.measure as { field?: string }).field);
    return [{ key: p.key, title: p.title, money: field?.type === "money" }];
  });
}

/** 0 is retired. The team's come first. */
export async function listMeasureTargets(db: DbOrTx, filters: { ownerId?: string | null } = {}): Promise<MeasureTargetRow[]> {
  const rows = await db
    .select()
    .from(salesTargets)
    .where(and(
      dsql`${salesTargets.measure} IS NOT NULL AND ${salesTargets.targetValue} > 0`,
      filters.ownerId === undefined ? undefined : filters.ownerId === null ? isNull(salesTargets.ownerId) : eq(salesTargets.ownerId, filters.ownerId),
    ))
    .orderBy(dsql`${salesTargets.ownerId} NULLS FIRST`, salesTargets.period, salesTargets.createdAt);
  return rows.map((r) => ({
    id: r.id,
    ownerId: r.ownerId,
    period: r.period,
    periodStart: r.periodStart,
    measure: r.measure!,
    label: measureLabel(r.measure!),
    preset: presetOf(r.measure!)?.key ?? null,
    callTarget: r.periodStart === null && (r.period === "day" || r.period === "week") && isOutreachCalls(r.measure),
    targetValue: Number(r.targetValue),
  }));
}

interface MeasureTargetProgress extends MeasureTargetRow {
  actual: number;
  left: number;
  met: boolean;
  /** The engine's dateRange the actual was counted over. */
  window: { preset: string } | { from: string; to: string };
}

/**
 * `ownerId` null is the team. Counted by the report engine, so the number is the one a report widget
 * shows. A target set for one dated period wins in that period over a standing one.
 */
export async function measureTargetProgress(
  db: DbOrTx,
  { ownerId = null, now = new Date() }: { ownerId?: string | null; now?: Date },
): Promise<MeasureTargetProgress[]> {
  const { fiscalYearStartMonth } = await getSettings(db);
  const current = (period: TargetPeriod) => (period === "day" || period === "week" ? null : currentPeriodStart(period, now, fiscalYearStartMonth));
  const rows = (await listMeasureTargets(db, { ownerId })).filter((t) => t.periodStart === null || t.periodStart === current(t.period));
  const kept = rows.filter((t) => t.periodStart !== null || !rows.some((o) => o !== t && o.periodStart !== null && o.period === t.period && sameMeasure(o.measure, t.measure)));
  return Promise.all(kept.map(async (t) => {
    const window = { preset: PERIOD_PRESET[t.period] };
    const actual = await measureValue(db, t.measure, ownerId, window, now);
    return { ...t, actual, left: Math.max(0, t.targetValue - actual), met: actual >= t.targetValue, window };
  }));
}

const sameMeasure = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** For `ownerId`, or anyone when null. */
async function measureValue(db: DbOrTx, measure: Record<string, unknown>, ownerId: string | null, window: { preset: string }, now: Date): Promise<number> {
  const result = await report(db, { ...measure, dateRange: { field: (measure.dateRange as { field: string }).field, ...window, toNow: true }, ...(ownerId ? { owner: ownerId } : {}) }, now);
  return result?.kind === "metric" ? (result.value ?? 0) : 0;
}

/** Null where the instance has no calls yet: nothing counted. */
async function report(db: DbOrTx, query: Record<string, unknown>, now: Date) {
  return runReport(db, query, { now }, db).catch((err) => {
    if (err instanceof ReportError && err.unavailable === "call") return null;
    throw err;
  });
}

/** One standing number per scope and period, so saving again replaces it; 0 retires it. */
const setCallTargetSchema = z.object({
  ownerId: z.string().min(1).nullable().optional(),
  period: z.enum(["day", "week"]),
  calls: z.number().int().min(0).max(10_000),
});
type SetCallTargetInput = z.infer<typeof setCallTargetSchema>;

export async function setCallTarget(
  tx: DbOrTx,
  input: SetCallTargetInput,
): Promise<{ targetId: string; created: boolean }> {
  const data = setCallTargetSchema.parse(input);
  return setMeasureTarget(tx, { ownerId: data.ownerId, period: data.period, measure: outreachCalls(), targetValue: data.calls });
}

interface CallTargetRow {
  ownerId: string | null;
  period: "day" | "week";
  calls: number;
}

/** Every calling target in force (0 is retired), the team's first: the measure targets on outreach calls. */
export async function listCallTargets(db: DbOrTx): Promise<CallTargetRow[]> {
  const rows = await db
    .select({ ownerId: salesTargets.ownerId, period: salesTargets.period, value: salesTargets.targetValue })
    .from(salesTargets)
    .where(dsql`${salesTargets.measure} = ${JSON.stringify(outreachCalls())}::jsonb AND ${salesTargets.periodStart} IS NULL
      AND ${salesTargets.period} IN ('day', 'week') AND ${salesTargets.targetValue} > 0`)
    .orderBy(dsql`${salesTargets.ownerId} NULLS FIRST`, salesTargets.period);
  return rows.map((r) => ({ ownerId: r.ownerId, period: r.period as "day" | "week", calls: Number(r.value) }));
}

export interface CallTargetPeriod {
  /** Calls to aim for; null when there is none (on a closed day, none for the day). */
  target: number | null;
  /** Outreach calls since the period began: `outboundCalls(...).made`, the Overview's Calls figure. */
  actual: number;
  /** Calls still to make, never below 0; null without a target. */
  left: number | null;
  from: string;
  to: string;
}

export interface CallTargetWeek extends CallTargetPeriod {
  /** "week" = a weekly target was set; "day" = the daily one × `workingDays`; null = neither. */
  targetFrom: "week" | "day" | null;
  /** The working days of this week (`business_week`), less public holidays. */
  workingDays: number;
  /** Working days from Monday up to and including today. */
  workingDaysSoFar: number;
  /** Of those, the days whose outreach calls reached the daily target; null without one. */
  daysMet: number | null;
}

export interface CallTargetProgress {
  ownerId: string | null;
  /** The standing targets as set, null where none is. */
  set: { day: number | null; week: number | null };
  /** Today is a working day. On a closed day the daily target does not apply. */
  workingDay: boolean;
  day: CallTargetPeriod;
  week: CallTargetWeek;
}

/** The seven days of the business week `now` falls in, Monday first, each [start, end) and whether it is worked. */
function businessWeekDays(now: Date): Array<{ start: Date; end: Date; working: boolean }> {
  const days: Array<{ start: Date; end: Date; working: boolean }> = [];
  // Each day starts where the last ended: a daylight-saving day is 23 or 25 hours, not 24.
  for (let at = businessWeekStart(now); days.length < 7; at = days.at(-1)!.end) {
    const { start, end } = businessDayBounds(at);
    days.push({ start, end, working: isBusinessDay(start) });
  }
  return days;
}

/**
 * Always returns the actuals: the Overview shows them before anybody sets a target. Without a weekly
 * target the week's is the daily one on every working day of it. Targets keep no history, so changing one
 * mid-week re-grades Monday.
 */
export async function callTargetProgress(
  db: DbOrTx,
  { ownerId = null, now = new Date() }: { ownerId?: string | null; now?: Date },
): Promise<CallTargetProgress> {
  const targets = (await listCallTargets(db)).filter((t) => t.ownerId === ownerId);
  const daily = targets.find((t) => t.period === "day")?.calls ?? null;
  const weekly = targets.find((t) => t.period === "week")?.calls ?? null;
  const week = businessWeekDays(now);
  const working = week.filter((d) => d.working);
  const soFar = working.filter((d) => d.start <= now);
  const today = businessDayBounds(now);
  const workingDay = isBusinessDay(now);
  // Counted as the Outreach calls preset counts: today, the week, and the week day by day for days met.
  const measure = outreachCalls();
  const field = (measure.dateRange as { field: string }).field;
  const [todayCalls, weekCalls, series] = await Promise.all([
    measureValue(db, measure, ownerId, { preset: "today" }, now),
    measureValue(db, measure, ownerId, { preset: "this_week" }, now),
    daily
      ? report(db, { ...measure, groupBy: { field, bucket: "day" }, dateRange: { field, preset: "this_week", toNow: true }, ...(ownerId ? { owner: ownerId } : {}) }, now)
      : null,
  ]);
  const byDay = new Map(series?.kind === "series" ? series.points.map((p) => [p.bucket, p.value]) : []);
  const days = soFar.map((d) => byDay.get(businessDateString(d.start)) ?? 0);
  const perDay = daily ? days : null;
  const dayTarget = workingDay ? daily : null;
  const weekTarget = weekly ?? (daily && working.length ? daily * working.length : null);
  const period = (target: number | null, actual: number, from: Date): CallTargetPeriod => ({
    target, actual, left: target === null ? null : Math.max(0, target - actual), from: from.toISOString(), to: now.toISOString(),
  });
  return {
    ownerId,
    set: { day: daily, week: weekly },
    workingDay,
    day: period(dayTarget, todayCalls, today.start),
    week: {
      ...period(weekTarget, weekCalls, week[0]!.start),
      targetFrom: weekly ? "week" : weekTarget ? "day" : null,
      workingDays: working.length,
      workingDaysSoFar: soFar.length,
      daysMet: perDay && daily ? perDay.filter((n) => n >= daily).length : null,
    },
  };
}
