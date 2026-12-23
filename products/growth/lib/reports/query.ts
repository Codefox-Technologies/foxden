import { sql, type SQL } from "drizzle-orm";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { compareRange, periodRange, readCompare, readPeriod, type Compare, type Period, type Range } from "@/lib/analytics/period";
import { columnOf, datasetOf, DATASETS, periodCondition, type Agg, type ColumnDef, type ColumnType, type DatasetDef } from "./datasets";
import { REPORT_LIMITS, REPORT_REFUSE, REPORT_WORDS, ROW_LIMITS } from "./words";

/**
 * The report engine: a typed question over one dataset becomes one SQL statement (two for a list), every identifier
 * and expression from the registry, every value bound.
 * - No grouping: a list, paged by key.
 * - One or two groupings: at most 200 groups, the rest folded into one Other row, and a totals row over every row,
 * folded ones included.
 * - Money is grouped by currency as well, so a sum or an average is never added across currencies.
 */

export const FILTER_OPS = ["is", "is_not", "contains", "not_contains", "before", "after", "between", "empty", "not_empty"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];
export const TIME_GROUPS = ["day", "week", "month"] as const;
export type TimeGroup = (typeof TIME_GROUPS)[number];

export interface ReportFilter {
  column: string;
  op: FilterOp;
  values: string[];
}
export interface Sort {
  by: string;
  dir: "asc" | "desc";
}
export interface Question {
  dataset: string;
  columns: string[];
  filters: ReportFilter[];
  groupBy: string[];
  measures: string[];
  sort: Sort | null;
  limit: (typeof ROW_LIMITS)[number];
  period: Period;
  compare: Compare;
}
type Refused = { error: string };

export const OPS_BY_TYPE: Readonly<Record<ColumnType, readonly FilterOp[]>> = {
  text: ["is", "is_not", "contains", "not_contains", "empty", "not_empty"],
  number: ["is", "is_not", "before", "after", "between", "empty", "not_empty"],
  money: ["before", "after", "between", "empty", "not_empty"],
  day: ["is", "before", "after", "between", "empty", "not_empty"],
  bool: ["is", "empty", "not_empty"],
};
const VALUE_SHAPE: Readonly<Record<ColumnType, RegExp>> = {
  text: /^[\s\S]*$/,
  number: /^-?\d{1,15}(\.\d{1,6})?$/,
  money: /^-?\d{1,15}$/,
  day: /^\d{4}-\d{2}-\d{2}$/,
  bool: /^(true|false)$/,
};
const AGGS: readonly Agg[] = ["sum", "avg", "min", "max"];
/** A page marker's sort value as the list statement wrote it (`::text`), by its column's type. */
const CURSOR_SHAPE: Readonly<Record<ColumnType, RegExp>> = {
  text: /^[\s\S]*$/,
  number: /^-?\d{1,20}(\.\d{1,30})?$/,
  money: /^-?\d{1,20}(\.\d{1,30})?$/,
  day: /^\d{4}-\d{2}-\d{2}$/,
  bool: /^(true|false)$/,
};
const cursorValueOk = (type: ColumnType, v: string): boolean => {
  if (!CURSOR_SHAPE[type].test(v)) return false;
  if (type !== "day") return true;
  const at = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === v;
};

const strings = (v: unknown): string[] | null => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null);

/** A measure's column and aggregate (`count`, or `sum:opens`), or null. */
function measureOf(d: DatasetDef, id: string): { agg: Agg | "count"; col: ColumnDef | null } | null {
  if (id === "count") return { agg: "count", col: null };
  const [agg, colId] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
  const col = columnOf(d, colId);
  if (!col || !AGGS.includes(agg as Agg) || !col.aggs?.includes(agg as Agg)) return null;
  return { agg: agg as Agg, col };
}

/** The day, for day, week and month; null when it cannot be one. */
export function groupOf(d: DatasetDef, id: string): ColumnDef | null {
  const col = columnOf(d, (TIME_GROUPS as readonly string[]).includes(id) ? "day" : id);
  return col && col.group ? col : null;
}

export function readQuestion(raw: Record<string, unknown>): Question | Refused {
  const d = datasetOf(raw.dataset);
  if (!d) return { error: REPORT_REFUSE.dataset(String(raw.dataset ?? ""), DATASETS.map((x) => x.id)) };
  const groupBy = raw.group_by === undefined || raw.group_by === null ? [] : strings(raw.group_by);
  if (!groupBy) return { error: REPORT_REFUSE.tooManyGroups };
  if (groupBy.length > REPORT_LIMITS.groupBy) return { error: REPORT_REFUSE.tooManyGroups };
  if (new Set(groupBy).size !== groupBy.length) return { error: REPORT_REFUSE.sameGroup };
  for (const g of groupBy) if (!groupOf(d, g)) return { error: REPORT_REFUSE.groupBy(g) };
  const grouped = groupBy.length > 0;
  let measures = raw.measures === undefined || raw.measures === null ? ["count"] : strings(raw.measures);
  if (!measures) return { error: REPORT_REFUSE.measure(String(raw.measures)) };
  measures = ["count", ...measures.filter((m) => m !== "count")];
  if (measures.length > REPORT_LIMITS.measures) return { error: REPORT_REFUSE.tooManyMeasures };
  for (const m of measures) if (!measureOf(d, m)) return { error: REPORT_REFUSE.measure(m) };
  if (!grouped && measures.length > 1) return { error: REPORT_REFUSE.measureNoGroup };
  let columns = raw.columns === undefined || raw.columns === null ? null : strings(raw.columns);
  if (raw.columns !== undefined && raw.columns !== null && !columns) return { error: REPORT_REFUSE.noColumn };
  if (grouped) {
    columns = columns?.length ? columns : [...groupBy, ...measures];
    for (const c of columns) if (!groupBy.includes(c) && !measures.includes(c)) return { error: REPORT_REFUSE.columnNotGrouped(columnOf(d, c)?.label ?? c) };
  } else {
    if (!columns?.length) return { error: REPORT_REFUSE.noColumn };
    for (const c of columns) if (!columnOf(d, c)) return { error: REPORT_REFUSE.column(c, d.name) };
  }
  if (columns.length > REPORT_LIMITS.columns) return { error: REPORT_REFUSE.tooManyColumns };
  const filters = readFilters(d, raw.filters);
  if ("error" in filters) return filters;
  let sort: Sort | null = null;
  if (raw.sort !== undefined && raw.sort !== null && raw.sort !== "") {
    const s = raw.sort as { by?: unknown; dir?: unknown };
    const by = typeof raw.sort === "string" ? raw.sort : String(s.by ?? "");
    const shown = grouped ? [...groupBy, ...measures] : columns;
    if (!shown.includes(by)) return { error: REPORT_REFUSE.sort(by) };
    sort = { by, dir: s.dir === "asc" ? "asc" : "desc" };
  }
  const limit = raw.limit === undefined || raw.limit === null ? 50 : Number(raw.limit);
  if (!(ROW_LIMITS as readonly number[]).includes(limit)) return { error: REPORT_REFUSE.limit };
  const period = readPeriod(raw.period, raw.from, raw.to);
  if (typeof period === "object" && "error" in period) return { error: REPORT_REFUSE.period };
  const compare = readCompare(raw.compare);
  if (typeof compare === "object") return compare;
  const q: Question = { dataset: d.id, columns, filters, groupBy, measures, sort, limit: limit as Question["limit"], period, compare };
  const why = d.check?.(q);
  return why ? { error: why } : q;
}

/** Whether a question needs the revenue eye: a managers-only dataset, or a managers-only column shown, grouped, measured or filtered on. */
export function needsRevenueEye(q: Pick<Question, "dataset" | "columns" | "groupBy" | "measures" | "filters">): boolean {
  const d = datasetOf(q.dataset);
  if (!d) return true;
  if (d.manageOnly) return true;
  const ids = [...q.columns, ...q.groupBy, ...q.filters.map((f) => f.column)];
  return ids.some((c) => groupOf(d, c)?.manageOnly || columnOf(d, c)?.manageOnly) || q.measures.some((m) => measureOf(d, m)?.col?.manageOnly);
}

export function readFilters(d: DatasetDef, raw: unknown): ReportFilter[] | Refused {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return { error: REPORT_REFUSE.filter };
  if (raw.length > REPORT_LIMITS.filters) return { error: REPORT_REFUSE.tooManyFilters };
  const out: ReportFilter[] = [];
  for (const f of raw as Array<Record<string, unknown>>) {
    if (!f || typeof f !== "object" || typeof f.column !== "string" || !(FILTER_OPS as readonly unknown[]).includes(f.op)) return { error: REPORT_REFUSE.filter };
    const col = columnOf(d, f.column);
    if (!col) return { error: REPORT_REFUSE.column(f.column, d.name) };
    const op = f.op as FilterOp;
    if (!OPS_BY_TYPE[col.type].includes(op)) return { error: REPORT_REFUSE.filterOp(op, col.label) };
    const values = f.values === undefined ? [] : strings(f.values);
    if (!values || values.length > REPORT_LIMITS.values || values.some((v) => v.length > REPORT_LIMITS.value)) return { error: REPORT_REFUSE.tooManyFilters };
    const need = op === "between" ? 2 : op === "before" || op === "after" ? 1 : op === "empty" || op === "not_empty" ? 0 : -1;
    if ((need >= 0 && values.length !== need) || (need < 0 && values.length === 0)) return { error: REPORT_REFUSE.filterValues(col.label) };
    if (values.some((v) => !VALUE_SHAPE[col.type].test(v))) return { error: REPORT_REFUSE.filterValues(col.label) };
    out.push({ column: f.column, op, values });
  }
  return out;
}

const cast = (type: ColumnType, v: string): SQL =>
  type === "number" || type === "money" ? sql`${v}::numeric` : type === "day" ? sql`${v}::date` : type === "bool" ? sql`${v}::boolean` : sql`${v}`;
const list = (xs: SQL[]): SQL => sql.join(xs, sql`, `);
const likeOf = (v: string) => `%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function filterCondition(col: ColumnDef, f: ReportFilter): SQL {
  const e = col.expr;
  const vals = f.values.map((v) => cast(col.type, v));
  switch (f.op) {
    case "is":
      return col.key ? sql`((${col.key})::text IN (${list(vals)}) OR (${e})::text IN (${list(vals)}))` : sql`(${e}) IN (${list(vals)})`;
    case "is_not":
      return col.key
        ? sql`NOT coalesce((${col.key})::text IN (${list(vals)}) OR (${e})::text IN (${list(vals)}), false)`
        : sql`((${e}) IS NULL OR (${e}) NOT IN (${list(vals)}))`;
    case "contains":
      return sql`(${e}) ILIKE ANY (ARRAY[${list(f.values.map((v) => sql`${likeOf(v)}`))}]::text[])`;
    case "not_contains":
      return sql`((${e}) IS NULL OR NOT ((${e}) ILIKE ANY (ARRAY[${list(f.values.map((v) => sql`${likeOf(v)}`))}]::text[])))`;
    case "before":
      return sql`(${e}) < ${vals[0]!}`;
    case "after":
      return sql`(${e}) > ${vals[0]!}`;
    case "between":
      return sql`(${e}) BETWEEN ${vals[0]!} AND ${vals[1]!}`;
    case "empty":
      return col.type === "text" ? sql`coalesce((${e}), '') = ''` : sql`(${e}) IS NULL`;
    case "not_empty":
      return col.type === "text" ? sql`coalesce((${e}), '') <> ''` : sql`(${e}) IS NOT NULL`;
  }
}

function whereOf(d: DatasetDef, q: Question, range: Range): SQL {
  const parts = [periodCondition(d, range), ...(d.where ? [d.where] : []), ...q.filters.map((f) => filterCondition(columnOf(d, f.column)!, f))];
  return sql.join(parts.map((p) => sql`(${p})`), sql` AND `);
}

const groupKey = (d: DatasetDef, id: string): { key: SQL; label: SQL; col: ColumnDef } => {
  const col = groupOf(d, id)!;
  if (id === "week" || id === "month") {
    const k = sql`date_trunc(${id}, ${col.expr})::date`;
    return { key: k, label: sql`(${k})::text`, col };
  }
  return { key: col.key ?? col.expr, label: sql`(${col.expr})::text`, col };
};
const aggSql = (agg: Agg | "count", x: SQL): SQL =>
  agg === "count" ? sql`count(*)::bigint` : agg === "avg" ? sql`round(avg(${x})::numeric, 2)` : agg === "sum" ? sql`sum(${x})::numeric` : sql`${sql.raw(agg)}(${x})::numeric`;

/** Then rows, the Other row and the totals are each per currency. */
const moneyOf = (d: DatasetDef, q: Question): SQL | null => {
  const money = q.measures.map((m) => measureOf(d, m)!).find((m) => m.col?.type === "money");
  return money?.col?.currency ?? null;
};

export function groupedStatement(q: Question, range: Range, def?: DatasetDef): SQL {
  const d = def ?? datasetOf(q.dataset)!;
  const groups = q.groupBy.map((g) => groupKey(d, g));
  const ms = q.measures.map((m) => measureOf(d, m)!);
  const cur = moneyOf(d, q) ?? sql`NULL::text`;
  const ks = groups.map((_, i) => sql.raw(`k${i}`));
  // `gk`, every key in one text, lets the Other row find its groups by a hash join: a join on each key IS NOT DISTINCT
  // FROM is a nested loop.
  const gk = sql`json_build_array(${list([...groups.map((g) => g.key), cur])})::text`;
  const base = sql`SELECT ${list([...groups.flatMap((g, i) => [sql`${g.key} AS ${ks[i]!}`, sql`${g.label} AS ${sql.raw(`l${i}`)}`]), sql`(${cur})::text AS cur`, sql`${gk} AS gk`, ...ms.map((m, i) => sql`${m.col ? m.col.expr : sql`NULL::numeric`} AS ${sql.raw(`x${i}`)}`)])} FROM ${d.from} WHERE ${whereOf(d, q, range)}`;
  const aggs = (alias: string) => list(ms.map((m, i) => sql`${aggSql(m.agg, sql.raw(`${alias}.x${i}`))} AS ${sql.raw(`m${i}`)}`));
  const grouped = sql`SELECT ${list([...groups.flatMap((_, i) => [sql.raw(`b.k${i}`), sql.raw(`min(b.l${i}) AS l${i}`)]), sql`b.cur`, sql`b.gk`])}, ${aggs("b")} FROM base b GROUP BY ${list([...ks.map((k) => sql`b.${k}`), sql`b.cur`, sql`b.gk`])}`;
  const time = (TIME_GROUPS as readonly string[]).includes(q.groupBy[0]!);
  const sortSql = (): SQL => {
    const s = q.sort;
    if (s) {
      const gi = q.groupBy.indexOf(s.by);
      const target = gi >= 0 ? sql.raw(`k${gi}`) : sql.raw(`m${q.measures.indexOf(s.by)}`);
      return sql`${target} ${sql.raw(s.dir === "asc" ? "ASC" : "DESC")} NULLS LAST`;
    }
    return time ? sql`k0 ASC NULLS LAST` : sql`m0 DESC`;
  };
  const tie = list([...ks.map((k) => sql`${k} ASC NULLS LAST`), sql`cur ASC NULLS LAST`]);
  const ranked = sql`SELECT g.*, row_number() OVER (ORDER BY ${sortSql()}, ${tie}) AS rn FROM grouped g`;
  const nulls = (n: number) => groups.flatMap((_, i) => [sql`NULL::text AS ${sql.raw(`k${i}`)}`, sql`NULL::text AS ${sql.raw(`l${i}`)}`]).slice(0, n);
  // The Rows choice is the number of groups shown, the rest folded into Other.
  const shownGroups = Math.min(q.limit, REPORT_LIMITS.groups);
  return sql`WITH base AS (${base}), grouped AS (${grouped}), ranked AS (${ranked})
    SELECT 'row' AS part, ${list(groups.flatMap((_, i) => [sql.raw(`(k${i})::text AS k${i}`), sql.raw(`l${i}`)]))}, cur, ${list(ms.map((_, i) => sql.raw(`m${i}`)))}, NULL::bigint AS folded, rn FROM ranked WHERE rn <= ${shownGroups}
    UNION ALL
    SELECT 'other', ${list(nulls(groups.length * 2))}, b.cur, ${aggs("b")}, count(DISTINCT r.rn)::bigint, NULL FROM base b JOIN ranked r ON r.gk = b.gk AND r.rn > ${shownGroups} GROUP BY b.cur
    UNION ALL
    SELECT 'total', ${list(nulls(groups.length * 2))}, b.cur, ${aggs("b")}, NULL, NULL FROM base b GROUP BY b.cur`;
}

/** One row more than the page, to know there is a next. */
export function listStatement(q: Question, range: Range, after: [string | null, string] | null, def?: DatasetDef, rows: number = q.limit + 1): SQL {
  const d = def ?? datasetOf(q.dataset)!;
  const cols = q.columns.map((c) => columnOf(d, c)!);
  const sortCol = columnOf(d, q.sort?.by ?? (q.columns.includes(d.starts.sort) ? d.starts.sort : q.columns[0]!))!;
  const desc = (q.sort?.dir ?? "desc") === "desc";
  const s = sortCol.expr;
  let keyset = sql`true`;
  if (after) {
    const [v, k] = after;
    const lt = desc ? sql`<` : sql`>`;
    keyset = v === null ? sql`(${s}) IS NULL AND (${d.key}) ${lt} ${k}` : sql`((${s}) ${lt} ${cast(sortCol.type, v)} OR ((${s}) = ${cast(sortCol.type, v)} AND (${d.key}) ${lt} ${k}) OR (${s}) IS NULL)`;
  }
  const out = cols.map((c, i) => sql`${c.type === "day" ? sql`(${c.expr})::text` : c.expr} AS ${sql.raw(`c${i}`)}`);
  const dir = sql.raw(desc ? "DESC" : "ASC");
  return sql`SELECT ${list(out)}, (${d.key}) AS k, (${s})::text AS s FROM ${d.from} WHERE ${whereOf(d, q, range)} AND ${keyset}
    ORDER BY (${s}) ${dir} NULLS LAST, (${d.key}) ${dir} LIMIT ${rows}`;
}

export function countStatement(q: Question, range: Range, def?: DatasetDef): SQL {
  const d = def ?? datasetOf(q.dataset)!;
  return sql`SELECT count(*)::bigint AS n FROM ${d.from} WHERE ${whereOf(d, q, range)}`;
}

export type Cell = string | number | boolean | null;
export interface AnswerColumn {
  id: string;
  label: string;
  type: ColumnType | "count";
  role: "group" | "measure" | "column" | "currency";
}
export interface AnswerRow {
  cells: Cell[];
  /** The comparison's measures for the same group, or null where it had none. */
  before?: Array<number | null>;
  keys?: Array<string | null>;
}
export interface Answer {
  dataset: string;
  rowWords: string;
  range: Range;
  compareRange: Range | null;
  columns: AnswerColumn[];
  rows: AnswerRow[];
  /** One row per currency, saying how many. */
  other: Array<AnswerRow & { groups: number }>;
  totals: AnswerRow[];
  /** A list's next page, or null. */
  next: string | null;
  money: boolean;
  words?: string[];
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const encode = (v: [string | null, string]) => Buffer.from(JSON.stringify(v)).toString("base64url");
export function decodeCursor(c: string): [string | null, string] | null {
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as unknown;
    if (Array.isArray(v) && v.length === 2 && (v[0] === null || typeof v[0] === "string") && typeof v[1] === "string") return v as [string | null, string];
  } catch {}
  return null;
}

export function answerColumns(q: Question): AnswerColumn[] {
  const d = datasetOf(q.dataset)!;
  if (!q.groupBy.length) return q.columns.map((c) => columnOf(d, c)!).map((c) => ({ id: c.id, label: c.label, type: c.type, role: "column" as const }));
  const groups = q.groupBy.map((g) => {
    const col = groupOf(d, g)!;
    return { id: g, label: g === "week" ? `${col.label}, by week` : g === "month" ? `${col.label}, by month` : col.label, type: (TIME_GROUPS as readonly string[]).includes(g) ? ("day" as const) : col.type, role: "group" as const };
  });
  const money = moneyOf(d, q) ? [{ id: "currency", label: "Currency", type: "text" as const, role: "currency" as const }] : [];
  const measures = q.measures.map((m) => {
    const x = measureOf(d, m)!;
    const label = x.agg === "count" ? "Count" : `${{ sum: "Sum", avg: "Average", min: "Lowest", max: "Highest" }[x.agg]} of ${x.col!.label.toLowerCase()}`;
    return { id: m, label, type: x.agg === "count" ? ("count" as const) : x.col!.type, role: "measure" as const };
  });
  return [...groups, ...money, ...measures];
}

type GroupedRow = Record<string, unknown> & { part: "row" | "other" | "total"; cur: string | null; folded: string | null; rn: string | null };

async function runGrouped(dbx: DbOrTx, q: Question, range: Range, d: DatasetDef): Promise<GroupedRow[]> {
  return [...(await dbx.execute<GroupedRow>(groupedStatement(q, range, d)))];
}

/** `query_canceled`, however the driver wrapped it. */
export function isTimedOut(e: unknown): boolean {
  for (let x = e as { code?: unknown; cause?: unknown } | undefined, i = 0; x && i < 4; x = x.cause as typeof x, i++) if (x.code === "57014") return true;
  return false;
}

/** Each statement stops after `seconds`, and a cut is answered with a sentence instead of a held connection. */
export async function bounded<T>(dbx: DbOrTx, run: (tx: DbOrTx) => Promise<T>, seconds: number = REPORT_LIMITS.seconds): Promise<T | Refused> {
  try {
    return await dbx.transaction(async (tx) => {
      const [was] = [...(await tx.execute<{ was: string }>(sql`SELECT current_setting('statement_timeout') AS was, set_config('statement_timeout', ${`${seconds * 1000}`}, true)`))];
      const out = await run(tx);
      await tx.execute(sql`SELECT set_config('statement_timeout', ${was!.was}, true)`);
      return out;
    });
  } catch (e) {
    if (isTimedOut(e)) return { error: REPORT_REFUSE.slow };
    throw e;
  }
}

/**
 * Answer a question: a list's page, or the grouped table, compared when asked. One that needs the revenue eye is
 * refused here, on the asker's own right at the moment they ask (`viewer`; none given is no eye), whoever saved the
 * report.
 */
export async function answerQuestion(dbx: DbOrTx, q: Question, opts: { now?: Date; after?: string | null; viewer?: User } = {}): Promise<Answer | Refused> {
  if (needsRevenueEye(q) && !(opts.viewer && (await mayReadRevenue(dbx, opts.viewer)))) return { error: REPORT_REFUSE.revenue };
  const out = await bounded(dbx, (tx) => answerBounded(tx, q, opts));
  return "error" in out ? { error: out.error } : out;
}

async function answerBounded(dbx: DbOrTx, q: Question, opts: { now?: Date; after?: string | null }): Promise<Answer | Refused> {
  const entry = datasetOf(q.dataset)!;
  const at = opts.now ?? new Date();
  const range = periodRange(q.period, at);
  const before = compareRange(range, q.compare);
  if (entry.answer) return entry.answer(dbx, q, { range, before, now: at });
  const d = entry.prepare ? await entry.prepare(dbx, q) : entry;
  const columns = answerColumns(q);
  const money = moneyOf(d, q) !== null;
  const base = { dataset: d.id, rowWords: d.rowWords, range, compareRange: before, columns, money };
  if (!q.groupBy.length) {
    const after = opts.after ? decodeCursor(opts.after) : null;
    if (opts.after && !after) return { error: REPORT_REFUSE.cursor };
    // A marker of another shape is one this report never gave: refused in words rather than a cast failing.
    const sortType = columnOf(d, q.sort?.by ?? (q.columns.includes(d.starts.sort) ? d.starts.sort : q.columns[0]!))!.type;
    if (after && after[0] !== null && !cursorValueOk(sortType, after[0])) return { error: REPORT_REFUSE.cursor };
    const page = [...(await dbx.execute<Record<string, unknown>>(listStatement(q, range, after, d)))];
    const more = page.length > q.limit;
    const shown = page.slice(0, q.limit);
    const [n] = [...(await dbx.execute<{ n: string }>(countStatement(q, range, d)))];
    const [m] = before ? [...(await dbx.execute<{ n: string }>(countStatement(q, before, d)))] : [];
    const last = shown.at(-1);
    return {
      ...base,
      rows: shown.map((r) => ({ cells: q.columns.map((c, i) => cellOf(columnOf(d, c)!.type, r[`c${i}`])) })),
      other: [],
      totals: [{ cells: [Number(n?.n ?? 0)], ...(before ? { before: [Number(m?.n ?? 0)] } : {}) }],
      next: more && last ? encode([(last.s as string | null) ?? null, String(last.k)]) : null,
    };
  }
  const now = await runGrouped(dbx, q, range, d);
  const then = before ? await runGrouped(dbx, q, before, d) : null;
  const ng = q.groupBy.length;
  const keyOf = (r: GroupedRow) => JSON.stringify([...Array.from({ length: ng }, (_, i) => r[`k${i}`] ?? null), r.cur]);
  const measuresOf = (r: GroupedRow | undefined) => (r ? q.measures.map((_, i) => num(r[`m${i}`])) : q.measures.map(() => null));
  // The earlier period's first day meets this one's first.
  const time = (TIME_GROUPS as readonly string[]).includes(q.groupBy[0]!) ? (q.groupBy[0] as TimeGroup) : null;
  const moved = (r: GroupedRow): GroupedRow => (time && before && r.part === "row" && typeof r.k0 === "string" ? { ...r, k0: alignBucket(time, r.k0, before.from, range.from) } : r);
  const thenBy = new Map((then ?? []).map((r) => [`${r.part}:${keyOf(moved(r))}`, r]));
  const shape = (r: GroupedRow): AnswerRow => ({
    cells: [...Array.from({ length: ng }, (_, i) => (r.part === "row" ? ((r[`l${i}`] as string | null) ?? null) : null)), ...(money ? [r.cur] : []), ...measuresOf(r)],
    keys: Array.from({ length: ng }, (_, i) => (r[`k${i}`] as string | null) ?? null),
    ...(then ? { before: measuresOf(thenBy.get(`${r.part}:${keyOf(r)}`)) } : {}),
  });
  const rows = now.filter((r) => r.part === "row").sort((a, b) => Number(a.rn) - Number(b.rn));
  // The Other and totals rows, one per currency, in the currency's order: the statement's GROUP BY gives them in
  // whatever order its plan reads them.
  const part = (p: string) => now.filter((r) => r.part === p).sort((a, b) => String(a.cur ?? "").localeCompare(String(b.cur ?? "")));
  return {
    ...base,
    rows: rows.map(shape),
    other: part("other").map((r) => ({ ...shape(r), groups: Number(r.folded) })),
    totals: part("total").map(shape),
    next: null,
  };
}

const DAY_MS = 86_400_000;
const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);
const dayText = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const weekStart = (day: string) => utc(day) - ((new Date(utc(day)).getUTCDay() + 6) % 7) * DAY_MS;
const monthIndex = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;

/**
 * A day, week or month of an earlier period moved to the same place in a later one. Weeks count from the Monday of
 * each period's first day, as Postgres' `date_trunc('week')`.
 */
export function alignBucket(g: TimeGroup, key: string, fromBefore: string, fromNow: string): string {
  if (g === "day") return dayText(utc(fromNow) + (utc(key) - utc(fromBefore)));
  if (g === "week") return dayText(weekStart(fromNow) + (utc(key) - weekStart(fromBefore)));
  const m = monthIndex(fromNow) + (monthIndex(key) - monthIndex(fromBefore));
  return `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}-01`;
}

function cellOf(type: ColumnType, v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (type === "number" || type === "money") return Number(v);
  if (type === "bool") return Boolean(v);
  return String(v);
}

/**
 * Whether a question can name a person: a person-level dataset listed row by row, or a person column grouped on
 * (every grouping's label is drawn, whatever `columns` lists), shown or filtered on.
 */
export function namesPeople(q: Pick<Question, "dataset" | "columns" | "groupBy" | "filters">): boolean {
  const d = datasetOf(q.dataset);
  if (!d) return true;
  if (d.personLevel && q.groupBy.length === 0) return true;
  if (q.groupBy.some((g) => groupOf(d, g)?.person === true)) return true;
  return [...q.columns, ...q.filters.map((f) => f.column)].some((c) => columnOf(d, c)?.person === true);
}

export function answerWords(a: Pick<Answer, "rowWords" | "other" | "money" | "words">): string[] {
  return [a.rowWords, ...a.other.map((o) => REPORT_WORDS.other(o.groups)), ...(a.money ? [REPORT_WORDS.money] : []), ...(a.words ?? [])];
}
