import { and, eq, isNull, sql as dsql } from "drizzle-orm";
import { z } from "zod/v3";
import { businessDateString, businessDayBounds, businessWeekStart, isBusinessDay } from "@/common/business-days";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { callTargets, salesTargets } from "@/db/schema";
import { OBJECTS, type ObjectKey } from "@/modules/data-model/catalog";
import { PRESETS, RATE_WIDGETS, presetByKey, type Preset } from "@/modules/dashboards/presets";
import { checkReport, reportFields, runReport } from "@/modules/reporting/aggregate";
import { ReportError } from "@/modules/reporting/errors";
import { parseReportQuery, type ReportQuery } from "@/modules/reporting/report-query";
import { getSettings, resolveCurrency } from "@/modules/settings/registry";

/**
 * Sales targets (brief §21-23). Team target = null ownerId; rep target = set
 * ownerId. One target per (owner-or-team, period, periodStart, currency) — the
 * DB unique index (NULLS NOT DISTINCT, migration 0089) makes `setTarget` an
 * upsert. Money is bigint cents, carried as a string at the boundary (house rule).
 */

/**
 * A day somebody typed into a period — `set_target`, `target_progress` or the
 * form — that the calendar actually has. The snap below is month arithmetic, so
 * "2026-13-01" would land and "2026-00-15"
 * and be stored there without a word.
 */
export const periodDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "periodStart must be YYYY-MM-DD")
  .refine((value) => {
    const [y, m, d] = value.split("-").map(Number) as [number, number, number];
    const day = new Date(Date.UTC(y, m - 1, d));
    return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d;
  }, "periodStart is not a date on the calendar");

export const setTargetSchema = z
  .object({
    // Omit / null = the team-level target.
    ownerId: z.string().min(1).nullable().optional(),
    // Day and week for a measure target only: revenue is a month, quarter or year.
    period: z.enum(["day", "week", "month", "quarter", "year"]),
    // Any date in the window; normalized to the period's first day before storing.
    // A measure target without one stands for every period.
    periodStart: periodDate.optional(),
    targetValueCentimes: z
      .string()
      .regex(/^\d+$/, "targetValueCentimes must be a non-negative integer string (cents)")
      .optional(),
    // Shape only. Attainment measures a target against deals in the SAME currency
    // (see `targetProgress`), so a target in a currency the instance does not bill
    // in is unattainable by construction — it would read 0% forever with no deal
    // able to count towards it. That list is a setting now rather than a literal
    // union, so a `z.enum` cannot express it; `resolveCurrency` below is the guard,
    // which is also the one the deal writer runs through.
    currency: z.string().max(3).optional(),
    /**
     * Any number the report engine counts (configuration plan, Day 3, REP-06):
     * a report preset's key ("outreach_calls") or a report query whose dateRange
     * names the date that puts a record in the period.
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
 * First day of the period `date` (YYYY-MM-DD) falls in.
 *
 * A year runs twelve months from the month the financial year starts in
 * (setting `fiscal_year_start_month`; 1 = January, which is the calendar year)
 * and a quarter is a three-month block counted from that same month, so with 3
 * the quarters start in March, June, September and December. A month is a
 * month whatever the financial year. Counting in months since year 0 makes it
 * one sum for all three, with the year boundary falling out of the division.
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
 * First day of the period `now` falls in, on the business calendar — the one
 * `targetProgress` counts attainment between. Picked on the UTC clock, the
 * dashboard showed the month that had just ended until 04:00 on the 1st in
 * Dubai, and the next one for the last hours of every month in Los Angeles.
 */
export function currentPeriodStart(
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
  // Stored under the window the workspace's financial year puts the date in,
  // which is the window `targetProgress` looks it up by.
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
      // Currency is part of the key, not the payload. With it in the SET, a
      // team selling in USD and AED saved its AED target over the USD one and
      // re-denominated it; now that is a second target, and re-saving the same
      // currency still updates in place.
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
    // A period can hold a target per currency, so the start alone left those
    // in no fixed order — and the settings page pages through the groups.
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
 * A measure target's query as it is stored: parsed (so one measure has one
 * form, and one `measure_key`), without an owner (the target's owner is whose
 * records count), and dated by its own field over all time, since the period
 * the target is set for is the window it is counted in. A preset's key reads
 * as its query. Refused when it is not one number in one currency.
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
  // Calls before the first call is made (a fresh instance's calling target) are a target still.
  await checkReport(db, stored).catch((err) => {
    if (!(err instanceof ReportError && err.unavailable === "call")) throw err;
  });
  return stored;
}

/** A target that cannot be saved as sent: the message names what to change. */
export class TargetError extends Error {}

/** Each period's window as the report engine names it: the current day, week, month, quarter or year. */
const PERIOD_PRESET = { day: "today", week: "this_week", month: "this_month", quarter: "this_quarter", year: "this_year" } as const;
type TargetPeriod = keyof typeof PERIOD_PRESET;

/** The measure the calling targets count: the "Outreach calls" report preset, stored as a measure target stores it. */
export function outreachCalls(): Record<string, unknown> {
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
  // The calling targets' old table, kept in step for one release (migration 0165).
  if (!periodStart && (data.period === "day" || data.period === "week") && isOutreachCalls(measure)) {
    await writeCallTarget(tx, data.ownerId ?? null, data.period, Math.round(data.targetValue!));
  }
  return { targetId: row!.id, created: row!.id === id };
}

const isOutreachCalls = (measure: unknown) => JSON.stringify(sorted(measure)) === JSON.stringify(sorted(outreachCalls()));
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sorted(v)]));
  return value;
}

/** A measure target as list_targets and the targets card read it. */
interface MeasureTargetRow {
  id: string;
  ownerId: string | null;
  period: TargetPeriod;
  /** Null: it stands for every period. */
  periodStart: string | null;
  measure: Record<string, unknown>;
  /** What the measure is called: its preset's title, else what it counts. */
  label: string;
  /** The report preset it counts, when it is one: the card's "Add a target" picks by it. */
  preset: string | null;
  /** One of the calling targets (outreach calls a day or a week), which the card shows on their own. */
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

/** What a measure is called on the card: its report preset's title (and currency), else what it counts. */
function measureLabel(measure: Record<string, unknown>): string {
  const m = measure.measure as { fn: string; field?: string; currency?: string } | undefined;
  const currency = m?.currency ? ` (${m.currency})` : "";
  const preset = presetOf(measure);
  if (preset) return preset.title + currency;
  const object = OBJECTS[measure.object as ObjectKey]?.label ?? String(measure.object);
  return m && m.fn !== "count" ? `${object}: ${m.fn} of ${m.field ?? "a rate"}${currency}` : object;
}

/** The report presets a target can count on the card: one number with a date of its own; money ones say so. */
export function targetPresetOptions(presets: ReadonlyArray<{ key: string; title: string; config: { query: unknown } }>): Array<{ key: string; title: string; money: boolean }> {
  return presets.flatMap((p) => {
    const query = parseReportQuery(p.config.query);
    if (query.groupBy || !query.dateRange) return [];
    const field = reportFields(query.object as ObjectKey).find((f) => f.key === (query.measure as { field?: string }).field);
    return [{ key: p.key, title: p.title, money: field?.type === "money" }];
  });
}

/** Every measure target in force (0 is retired), the team's first, for one owner when named. */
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

/** One measure target's progress in the period `now` falls in. */
interface MeasureTargetProgress extends MeasureTargetRow {
  actual: number;
  left: number;
  met: boolean;
  /** The engine's dateRange the actual was counted over. */
  window: { preset: string } | { from: string; to: string };
}

/**
 * Each measure target of the team (`ownerId` null) or one rep against the
 * period it is set for, counted by the report engine (`runReport`), so the
 * number is the one a report widget on the same measure shows. A target set
 * for one dated period applies in that period, over a standing one.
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

/** The engine's one number for a stored measure over `window`, for `ownerId` or anyone. */
async function measureValue(db: DbOrTx, measure: Record<string, unknown>, ownerId: string | null, window: { preset: string }, now: Date): Promise<number> {
  const result = await report(db, { ...measure, dateRange: { field: (measure.dateRange as { field: string }).field, ...window, toNow: true }, ...(ownerId ? { owner: ownerId } : {}) }, now);
  return result?.kind === "metric" ? (result.value ?? 0) : 0;
}

/** `runReport` on the caller's connection, null where the instance has nothing of the kind yet (no calls): nothing counted. */
async function report(db: DbOrTx, query: Record<string, unknown>, now: Date) {
  return runReport(db, query, { now }, db).catch((err) => {
    if (err instanceof ReportError && err.unavailable === "call") return null;
    throw err;
  });
}

/**
 * Calling targets (Bastian's review): outreach calls a day and a
 * week, for the team (no owner) or a rep. One standing number per scope and
 * period, so saving again replaces it; 0 retires it. Since migration 0165 a
 * measure target on the Outreach calls preset; `call_targets` is written
 * beside it for one release.
 */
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

async function writeCallTarget(tx: DbOrTx, ownerId: string | null, period: "day" | "week", calls: number): Promise<void> {
  await tx
    .insert(callTargets)
    .values({ id: newId("ctgt"), ownerId, period, calls })
    .onConflictDoUpdate({ target: [callTargets.ownerId, callTargets.period], set: { calls, updatedAt: dsql`now()` } });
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
export function businessWeekDays(now: Date): Array<{ start: Date; end: Date; working: boolean }> {
  const days: Array<{ start: Date; end: Date; working: boolean }> = [];
  // Each day starts where the last ended, so a daylight-saving day is 23 or 25 hours, not 24.
  for (let at = businessWeekStart(now); days.length < 7; at = days.at(-1)!.end) {
    const { start, end } = businessDayBounds(at);
    days.push({ start, end, working: isBusinessDay(start) });
  }
  return days;
}

/**
 * Today's and this week's outreach calls against the calling targets of the
 * team (`ownerId` null) or one rep, counted live by `outboundCalls`, so each
 * actual is the Overview's Calls figure for the same range. Days and weeks are
 * the business calendar's, the week from Monday. Always returns the actuals:
 * the Overview shows them before anybody sets a target. Without a weekly
 * target the week's is the daily one on every working day of it.
 *
 * ponytail: days met reads today's daily target back over the whole week, as
 * targets keep no history; a target changed mid-week re-grades Monday.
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
  // Counted by the report engine, as the Outreach calls preset counts, up to
  // now: today, the week, and the week day by day for days met.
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
