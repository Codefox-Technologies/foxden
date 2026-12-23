import {
  businessDateString,
  businessDayBounds,
  businessWallClock,
} from "@/common/business-days";
import { PERIOD_PRESETS } from "@/modules/reporting/report-query";
import { dateLocale } from "@/common/date-format";

/**
 * Links go through {@link reportsHref} and forms render {@link hiddenParams}, so changing one filter never
 * resets the others.
 */

/** The Overview's own dates: `overview-window.ts` reads them, and its cookie remembers them on both pages. */
export const RANGES = [...PERIOD_PRESETS, "custom"] as const;

/** Older names that links and remembered dates still carry. */
export function rangeName(raw: unknown): unknown {
  return raw === "week" ? "this_week" : raw === "month" ? "this_month" : raw;
}

/**
 * The list behind a number (/overview/detail) in the same dates, or undefined where it would show a
 * different list. That page shows members their own records only, so a team-wide number links for a
 * manager, and a rep's for that rep.
 */
export type Drill = (metric: string, extra?: Record<string, string | undefined>) => string | undefined;

export interface ReportScope {
  window: { from: Date; to: Date };
  drill: Drill;
}

/**
 * "1 Oct to 13 Oct", one day as "13 Oct", and the year once the dates leave this one. The window's end is
 * exclusive.
 */
export function datesLabel(window: { from: Date; to: Date }, now: Date): string {
  const fromDate = businessDateString(window.from);
  const toDate = businessDateString(new Date(Math.max(window.from.getTime(), window.to.getTime() - 1)));
  const year = businessDateString(now).slice(0, 4);
  const withYear = [fromDate, toDate].some((date) => date.slice(0, 4) !== year);
  const day = (date: string) =>
    new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "short", year: withYear ? "numeric" : undefined, timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
  return fromDate === toDate ? day(fromDate) : `${day(fromDate)} to ${day(toDate)}`;
}

/** A yyyy-mm-dd input as a business-day boundary; null if it is not a real date. */
export function businessDay(value: unknown, endOfDay = false): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [y, m, d] = value.split("-").map(Number);
  const probe = new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== (m ?? 1) - 1 || probe.getUTCDate() !== d) {
    return null;
  }
  const base = businessWallClock(value, "00:00");
  if (Number.isNaN(base.getTime())) return null;
  return endOfDay ? businessDayBounds(base).end : base;
}

export interface ReportParams {
  /** The dates, as the Overview names them; absent, the remembered ones apply. */
  range?: string;
  from?: string;
  to?: string;
  callOutcome?: string;
  callMine?: string;
  callRep?: string;
  callQ?: string;
  callDir?: string;
  callPage?: string;
}

/** An override of `undefined` clears that param. Anything that narrows the list sends it back to page 1. */
export function reportsHref(current: ReportParams, overrides: Partial<ReportParams> = {}): string {
  const reset = Object.keys(overrides).length > 0 && !("callPage" in overrides) ? { callPage: undefined } : {};
  const sp = new URLSearchParams({ tab: "calls" });
  for (const [k, v] of Object.entries({ ...current, ...reset, ...overrides })) if (v) sp.set(k, v);
  return `/reports?${sp.toString()}`;
}

/** At least one, even when there are no rows. */
export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

export function clampPage(page: number, total: number, pageSize: number): number {
  return Math.min(page, pageCount(total, pageSize));
}

export function hiddenParams(current: ReportParams, drop: ReadonlyArray<keyof ReportParams> = []): Array<[string, string]> {
  const skip = new Set<string>(drop);
  return [["tab", "calls"], ...Object.entries(current).filter((e): e is [string, string] => Boolean(e[1]) && !skip.has(e[0]))];
}

export interface ParsedReportParams {
  /** Empty when the URL names no dates. */
  dates: { range?: string; from?: string; to?: string };
  callOutcome?: string;
  callMine: boolean;
  /** A rep's user id, unvalidated: the page checks it against the roster. */
  callRep: string;
  callQ: string;
  callDir?: string;
  callPage: number;
  current: ReportParams;
}

const str = (v: unknown, cap = 120): string => (typeof v === "string" ? v.slice(0, cap) : "");

/** Small enough that Postgres takes the offset. */
const page = (v: unknown): number => Math.min(Math.max(1, Math.floor(Number(v ?? 1) || 1)), 1e6);

/** A yyyy-mm-dd param, or "": it goes back out in a date input, so junk never survives. */
const dateStr = (v: unknown): string => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "");

/** It names the call log, or carries one of its filters (older links). */
export const isCallLog = (raw: Record<string, string | string[] | undefined>): boolean =>
  raw.tab === "calls" || (raw.tab === undefined && Object.keys(raw).some((k) => k.startsWith("call") && raw[k]));

export function parseReportParams(
  raw: Record<string, string | string[] | undefined>,
  validOutcomes: readonly string[],
): ParsedReportParams {
  const legacy = raw.range === undefined && raw.callRange !== undefined;
  const range = RANGES.find((r) => r === rangeName(legacy ? raw.callRange : raw.range));
  const custom = range === "custom";
  const dates = {
    range,
    from: custom ? dateStr(legacy ? raw.callFrom : raw.from) || undefined : undefined,
    to: custom ? dateStr(legacy ? raw.callTo : raw.to) || undefined : undefined,
  };
  const callOutcome = validOutcomes.includes(raw.callOutcome as string) ? (raw.callOutcome as string) : undefined;
  const callMine = raw.callMine === "1";
  const callRep = str(raw.callRep, 40);
  const callQ = str(raw.callQ);
  const callDir = raw.callDir === "inbound" || raw.callDir === "outbound" ? raw.callDir : undefined;
  const callPage = page(raw.callPage);
  return {
    dates,
    callOutcome,
    callMine,
    callRep,
    callQ,
    callDir,
    callPage,
    current: {
      ...dates,
      callOutcome,
      callMine: callMine ? "1" : undefined,
      callRep: callRep || undefined,
      callQ: callQ || undefined,
      callDir,
      callPage: callPage > 1 ? String(callPage) : undefined,
    },
  };
}
