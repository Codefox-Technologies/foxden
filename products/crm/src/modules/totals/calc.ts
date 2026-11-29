/**
 * Totals under a list's columns (Corwin, after Twenty's "Calculate"):
 * what each column's footer can work out, which of those suit its kind of
 * value, the address that keeps the choice (`calc`, so a saved view keeps it,
 * as it keeps `sort` and `group`), and the same sums worked out over rows the
 * page already holds (Opportunities, whose filters run in the page).
 *
 * Pure and client-safe: the footer menu reads it in the browser, the service
 * and the MCP tool on the server.
 */

export const CALCS = ["count", "empty", "notEmpty", "percentEmpty", "sum", "average", "min", "max", "earliest", "latest"] as const;
export type Calc = (typeof CALCS)[number];

/** What a column holds: money is an amount beside its currency, never added across two. */
export type TotalKind = "text" | "number" | "date" | "money";

export const CALC_LABELS: Record<Calc, string> = {
  count: "Count",
  empty: "Empty",
  notEmpty: "Not empty",
  percentEmpty: "% empty",
  sum: "Sum",
  average: "Average",
  min: "Min",
  max: "Max",
  earliest: "Earliest",
  latest: "Latest",
};

const BASE: readonly Calc[] = ["count", "empty", "notEmpty", "percentEmpty"];

/** The calculations a column of `kind` offers, in the footer menu's order. */
export function calcsFor(kind: TotalKind): readonly Calc[] {
  if (kind === "number" || kind === "money") return [...BASE, "sum", "average", "min", "max"];
  if (kind === "date") return [...BASE, "earliest", "latest"];
  return BASE;
}

/** The address param that holds every column's choice. */
export const CALC_PARAM = "calc";

const KEY = /^[A-Za-z0-9_.]{1,80}$/;

/** `calc=location:empty,cf.budget:sum` as `{ location: "empty", "cf.budget": "sum" }`. Anything unreadable is dropped. */
export function parseCalcParam(raw: string | string[] | undefined | null): Record<string, Calc> {
  const text = Array.isArray(raw) ? raw[0] : raw;
  const out: Record<string, Calc> = {};
  for (const pair of (text ?? "").split(",")) {
    const at = pair.lastIndexOf(":");
    const key = pair.slice(0, at);
    const calc = pair.slice(at + 1);
    if (at > 0 && KEY.test(key) && (CALCS as readonly string[]).includes(calc)) out[key] = calc as Calc;
  }
  return out;
}

export function serializeCalcs(calcs: Record<string, Calc>): string {
  return Object.entries(calcs)
    .map(([key, calc]) => `${key}:${calc}`)
    .join(",");
}

/**
 * One column's answer. `value` is text so nothing is lost on the way: a count,
 * a percentage to one place, a decimal, an ISO date or instant. Money answers
 * in `currencies` instead, one line per currency in minor units.
 */
export interface TotalResult {
  column: string;
  calc: Calc;
  value: string | null;
  currencies?: { currency: string; value: string }[];
}

type MoneyValue = { centimes: string; currency: string };

const isEmpty = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

/**
 * The same answer as the SQL in `service.ts`, over values already in hand:
 * a number column's values as numbers or numeric text, a date column's as ISO
 * text, a money column's as `MoneyValue`.
 */
export function aggregate(kind: TotalKind, calc: Calc, values: readonly unknown[]): Pick<TotalResult, "value" | "currencies"> {
  const held = values.filter((v) => !isEmpty(v));
  const empty = values.length - held.length;
  switch (calc) {
    case "count":
      return { value: String(values.length) };
    case "empty":
      return { value: String(empty) };
    case "notEmpty":
      return { value: String(held.length) };
    case "percentEmpty":
      return { value: values.length ? (Math.round((1000 * empty) / values.length) / 10).toString() : null };
  }
  if (kind === "money") {
    const by = new Map<string, bigint[]>();
    for (const v of held as MoneyValue[]) by.set(v.currency, [...(by.get(v.currency) ?? []), BigInt(v.centimes)]);
    const currencies = [...by.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([currency, amounts]) => {
        const sum = amounts.reduce((a, b) => a + b, 0n);
        const pick = (better: (a: bigint, b: bigint) => boolean) => amounts.reduce((a, b) => (better(b, a) ? b : a));
        const value =
          calc === "sum" ? sum
          : calc === "average" ? divideRounded(sum, BigInt(amounts.length))
          : calc === "min" ? pick((a, b) => a < b)
          : calc === "max" ? pick((a, b) => a > b)
          : null;
        return value === null ? [] : [{ currency, value: value.toString() }];
      });
    return { value: null, currencies };
  }
  if (kind === "number") {
    const nums = held.map(Number).filter(Number.isFinite);
    if (!nums.length) return { value: null };
    const sum = nums.reduce((a, b) => a + b, 0);
    const value =
      calc === "sum" ? sum
      : calc === "average" ? Math.round((100 * sum) / nums.length) / 100
      : calc === "min" ? Math.min(...nums)
      : calc === "max" ? Math.max(...nums)
      : null;
    return { value: value === null ? null : String(value) };
  }
  if (kind === "date" && (calc === "earliest" || calc === "latest")) {
    const sorted = (held as string[]).map(String).sort();
    return { value: (calc === "earliest" ? sorted[0] : sorted.at(-1)) ?? null };
  }
  return { value: null };
}

/** Half away from zero, as money is rounded everywhere else. */
function divideRounded(a: bigint, b: bigint): bigint {
  const q = a / b;
  const r = a % b;
  return 2n * (r < 0n ? -r : r) >= b ? q + (a < 0n ? -1n : 1n) : q;
}

/** What an opportunity's totals read: the table's row as the page serialises it. */
export interface DealTotalsRow {
  companyName: string | null;
  stageName: string;
  valueCentimes: string | null;
  currency: string;
  expectedClose: string | null;
  ownerId: string | null;
  lastActivityAt: string | null;
}

/** The Opportunities table's columns, by its sort keys. */
export const DEAL_TOTAL_COLUMNS: Record<string, { kind: TotalKind; get: (row: DealTotalsRow) => unknown }> = {
  company: { kind: "text", get: (r) => r.companyName },
  stage: { kind: "text", get: (r) => r.stageName },
  value: { kind: "money", get: (r) => (r.valueCentimes === null ? null : { centimes: r.valueCentimes, currency: r.currency }) },
  expectedClose: { kind: "date", get: (r) => r.expectedClose },
  owner: { kind: "text", get: (r) => r.ownerId },
  lastActivity: { kind: "date", get: (r) => r.lastActivityAt },
};

/**
 * The Opportunities totals over every row the page holds (its filters run in
 * the page, so the set is already whole), and over the same rows for the MCP
 * tool. A choice a column does not offer is left out.
 */
export function dealTotals(rows: readonly DealTotalsRow[], calcs: Record<string, Calc>): TotalResult[] {
  return Object.entries(calcs).flatMap(([column, calc]) => {
    const col = DEAL_TOTAL_COLUMNS[column];
    if (!col || !calcsFor(col.kind).includes(calc)) return [];
    return [{ column, calc, ...aggregate(col.kind, calc, rows.map(col.get)) }];
  });
}
