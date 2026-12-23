import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { periodWords, type Period, type Range } from "@/lib/analytics/period";
import { columnOf, DATASETS, dayColumn, datasetOf, type ColumnType, type DatasetDef } from "./datasets";
import { OPS_BY_TYPE, type FilterOp, type Question, type ReportFilter } from "./query";
import { mayReadDataset, periodOfText, type ReportRow } from "./reports";
import { FILTER_OP_WORDS, REPORT_WORDS, valueWords } from "./words";

/**
 * What the report screens and the export read beside the engine. The page and the export read one address the same
 * way, so a file always answers what the page showed.
 */

export interface CatalogueColumn {
  id: string;
  label: string;
  type: ColumnType;
  group: boolean;
  person: boolean;
  values: readonly string[] | null;
  ops: readonly FilterOp[];
  measures: ReadonlyArray<{ id: string; label: string }>;
}
export interface CatalogueDataset {
  id: string;
  name: string;
  about: string;
  rowWords: string;
  personLevel: boolean;
  manageOnly: boolean;
  mayRead: boolean;
  starts: { columns: readonly string[]; sort: string };
  columns: CatalogueColumn[];
}

const AGG_WORDS = { sum: "Sum", avg: "Average", min: "Lowest", max: "Highest" } as const;

export async function catalogue(dbx: DbOrTx, user: User): Promise<CatalogueDataset[]> {
  const out: CatalogueDataset[] = [];
  for (const d of DATASETS) {
    out.push({
      id: d.id,
      name: d.name,
      about: d.about,
      rowWords: d.rowWords,
      personLevel: d.personLevel,
      manageOnly: d.manageOnly,
      mayRead: await mayReadDataset(dbx, user, d.id),
      starts: d.starts,
      columns: [dayColumn(d), ...d.columns].map((c) => ({
        id: c.id,
        label: c.label,
        type: c.type,
        group: !!c.group,
        person: !!c.person,
        values: c.values ?? null,
        ops: OPS_BY_TYPE[c.type],
        measures: (c.aggs ?? []).map((a) => ({ id: `${a}:${c.id}`, label: `${AGG_WORDS[a]} of ${c.label.toLowerCase()}` })),
      })),
    });
  }
  return out;
}

export function groupWords(d: DatasetDef, id: string): string {
  const day = dayColumn(d).label;
  if (id === "day") return `${day}, by day`;
  if (id === "week") return `${day}, by week`;
  if (id === "month") return `${day}, by month`;
  return columnOf(d, id)?.label ?? id;
}

/**
 * One filter as a phrase: its stored values in a report's file, each value in its column's words on a screen
 * (`onScreen`).
 */
export function filterWords(d: DatasetDef, f: ReportFilter, opts: { onScreen?: boolean } = {}): string {
  const label = columnOf(d, f.column)?.label ?? f.column;
  const op = FILTER_OP_WORDS[f.op] ?? f.op;
  if (f.op === "between") return `${label} ${op} ${f.values[0]} and ${f.values[1]}`;
  const values = opts.onScreen ? f.values.map((v) => valueWords(f.column, v)) : f.values;
  return values.length ? `${label} ${op} ${values.join(" or ")}` : `${label} ${op}`;
}

export function facetColumns(d: DatasetDef) {
  return d.columns.filter((c) => c.type === "text" && c.values?.length);
}

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export const facetParam = (column: string) => `f_${column}`;

/**
 * The filters only while the report's maker lets viewers change them; a facet's choice replaces the saved ones on its
 * column.
 */
export function viewerAsks(r: ReportRow, params: Params): { period?: string; from?: string; to?: string; compare?: string; filters?: ReportFilter[] } {
  const over: ReturnType<typeof viewerAsks> = {};
  const from = one(params.from);
  const to = one(params.to);
  const period = one(params.period);
  if (from || to) Object.assign(over, { from, to });
  else if (period) over.period = period;
  const compare = one(params.compare);
  if (compare) over.compare = compare;
  const d = datasetOf(r.dataset);
  if (d && r.viewersMayFilter && one(params.fx) === "1") {
    const facets = facetColumns(d).map((c) => c.id);
    const saved = (r.filters as ReportFilter[]).filter((f) => !facets.includes(f.column));
    const chosen = facets.flatMap((c) => {
      const v = one(params[facetParam(c)]);
      return v ? [{ column: c, op: "is" as const, values: [v] }] : [];
    });
    over.filters = [...saved, ...chosen];
  }
  return over;
}

export function askedQuery(params: Params, extra: Record<string, string | null> = {}): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (k === "after" || k === "at" || k in extra) continue;
    for (const x of ([] as string[]).concat(v ?? [])) p.append(k, x);
  }
  for (const [k, v] of Object.entries(extra)) if (v !== null) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
}

export function savedPeriodWords(r: ReportRow): string {
  const p = periodOfText(r.period);
  return p === "viewer" ? "Whoever opens it chooses the period" : periodWords(p as Period);
}

export function questionLine(name: string, q: Question, range: Range): string {
  const d = datasetOf(q.dataset)!;
  const filters = q.filters.length ? `Filters: ${q.filters.map((f) => filterWords(d, f)).join("; ")}.` : `${REPORT_WORDS.noFilters}.`;
  const grouped = q.groupBy.length ? ` Grouped by ${q.groupBy.map((g) => groupWords(d, g).toLowerCase()).join(", then ")}.` : "";
  return `${name}. ${d.name}, ${range.from} to ${range.to} (UTC days).${grouped} ${filters} ${d.rowWords}`;
}
