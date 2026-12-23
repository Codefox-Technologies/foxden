import { createHash } from "node:crypto";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { readCompare, readPeriod, type Period } from "@/lib/analytics/period";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { reports, type ReportChart } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { CHARTS, chartFits } from "./charts";
import { datasetOf } from "./datasets";
import { readFilters, readQuestion, type Question } from "./query";
import { REPORT_LIMITS, REPORT_REFUSE } from "./words";

/**
 * Saved reports: a definition, never data, its maker's own or everyone's. Only the maker, or a manager for
 * everyone's, changes one. The Revenue and Ads datasets need the revenue eye to make, read or change. A change takes
 * the fingerprint its caller read.
 */

export type ReportRow = typeof reports.$inferSelect;
export { CHARTS, chartFits };

export interface ReportInput {
  name?: unknown;
  description?: unknown;
  dataset?: unknown;
  columns?: unknown;
  filters?: unknown;
  group_by?: unknown;
  measures?: unknown;
  sort?: unknown;
  limit?: unknown;
  period?: unknown;
  from?: unknown;
  to?: unknown;
  compare?: unknown;
  chart?: unknown;
  viewers_may_filter?: unknown;
  everyone?: unknown;
}

const periodText = (p: Period | "viewer") => (typeof p === "string" ? p : `${p.from}:${p.to}`);
export const periodOfText = (s: string): Period | "viewer" => {
  if (s === "viewer") return "viewer";
  const [from, to] = s.split(":");
  return to ? { from: from!, to } : (s as Period);
};
const truthy = (v: unknown) => v === true || v === "true" || v === "on";

function definitionOf(r: Pick<ReportRow, "dataset" | "columns" | "filters" | "groupBy" | "measures" | "sort" | "rowLimit" | "period" | "compare" | "chart" | "viewersMayFilter">) {
  return { dataset: r.dataset, columns: r.columns, filters: r.filters, groupBy: r.groupBy, measures: r.measures, sort: r.sort, rowLimit: r.rowLimit, period: r.period, compare: r.compare, chart: r.chart, viewersMayFilter: r.viewersMayFilter };
}
export const reportFingerprint = (r: Parameters<typeof definitionOf>[0]): string => createHash("sha256").update(JSON.stringify(definitionOf(r))).digest("hex").slice(0, 32);

export async function mayReadDataset(dbx: DbOrTx, user: User, dataset: string): Promise<boolean> {
  const d = datasetOf(dataset);
  return !!d && (!d.manageOnly || (await mayReadRevenue(dbx, user)));
}

type Fields = Omit<typeof reports.$inferInsert, "id" | "fingerprint" | "createdBy" | "createdAt" | "updatedAt" | "archivedAt" | "state" | "ownerId">;

export function readDefinition(input: ReportInput, was: ReportRow | null): Refused | Fields {
  const pick = <T>(key: keyof ReportInput, from: T): unknown => (input[key] !== undefined ? input[key] : from);
  const name = typeof pick("name", was?.name) === "string" ? (pick("name", was?.name) as string).trim().replace(/\s+/g, " ") : "";
  if (!name || name.length > REPORT_LIMITS.name) return { error: REPORT_REFUSE.name };
  const rawDescription = pick("description", was?.description ?? "");
  const description = typeof rawDescription === "string" ? rawDescription.trim() : "";
  if (description.length > REPORT_LIMITS.description) return { error: REPORT_REFUSE.description };
  const sent = input.period !== undefined || input.from !== undefined || input.to !== undefined;
  const saved = sent ? null : was ? periodOfText(was.period) : "30d";
  const viewer = sent ? input.period === "viewer" : saved === "viewer";
  const periodRaw: Record<string, unknown> = viewer ? { period: "30d" } : sent ? { period: input.period, from: input.from, to: input.to } : typeof saved === "object" ? { ...saved } : { period: saved };
  const q = readQuestion({
    dataset: pick("dataset", was?.dataset),
    columns: input.columns !== undefined ? input.columns : input.group_by !== undefined || input.measures !== undefined ? undefined : was?.columns,
    filters: pick("filters", was?.filters),
    group_by: pick("group_by", was?.groupBy),
    measures: pick("measures", was?.measures),
    sort: pick("sort", was?.sort),
    limit: pick("limit", was?.rowLimit),
    ...periodRaw,
    compare: pick("compare", was?.compare),
  });
  if ("error" in q) return q;
  const chart = String(pick("chart", was?.chart ?? "none")) as ReportChart;
  if (!CHARTS.includes(chart) || !chartFits(chart, q.groupBy)) return { error: REPORT_REFUSE.chart(chart) };
  const mayFilter = pick("viewers_may_filter", was?.viewersMayFilter ?? true);
  return {
    name,
    description: description || null,
    dataset: q.dataset,
    columns: q.columns,
    filters: q.filters,
    groupBy: q.groupBy,
    measures: q.measures,
    sort: q.sort,
    rowLimit: q.limit,
    period: viewer ? "viewer" : periodText(q.period),
    compare: q.compare,
    chart,
    viewersMayFilter: mayFilter === undefined ? true : truthy(mayFilter),
  };
}

export function questionOf(r: ReportRow, over: { period?: unknown; from?: unknown; to?: unknown; compare?: unknown; filters?: unknown } = {}): Question | Refused {
  const d = datasetOf(r.dataset);
  if (!d) return { error: REPORT_REFUSE.dataset(r.dataset, []) };
  const saved = periodOfText(r.period);
  let period: Period = saved === "viewer" ? "30d" : saved;
  if (over.period !== undefined || over.from !== undefined || over.to !== undefined) {
    const p = readPeriod(over.period, over.from, over.to);
    if (typeof p === "object" && "error" in p) return { error: REPORT_REFUSE.period };
    period = p;
  }
  const compare = over.compare !== undefined ? readCompare(over.compare) : r.compare;
  if (typeof compare === "object") return compare;
  let filters = r.filters;
  if (over.filters !== undefined) {
    if (!r.viewersMayFilter) return { error: REPORT_REFUSE.locked };
    const read = readFilters(d, over.filters);
    if ("error" in read) return read;
    filters = read;
  }
  return readQuestion({ dataset: r.dataset, columns: r.columns, filters, group_by: r.groupBy, measures: r.measures, sort: r.sort, limit: r.rowLimit, ...(typeof period === "object" ? period : { period }), compare }) as Question | Refused;
}

const visible = (viewer: User) => or(isNull(reports.ownerId), eq(reports.ownerId, viewer.id));

export async function listReports(dbx: DbOrTx, viewer: User, opts: { archived?: boolean } = {}): Promise<ReportRow[]> {
  const rows = await dbx
    .select()
    .from(reports)
    .where(and(visible(viewer), eq(reports.state, opts.archived ? "archived" : "live")))
    .orderBy(sql`${reports.ownerId} IS NOT NULL`, asc(sql`lower(${reports.name})`));
  const eye = await mayReadRevenue(dbx, viewer);
  return rows.filter((r) => eye || !datasetOf(r.dataset)?.manageOnly);
}

export async function openReport(dbx: DbOrTx, viewer: User, id: string): Promise<Refused | ReportRow> {
  const [row] = await dbx.select().from(reports).where(and(eq(reports.id, id), visible(viewer))).limit(1);
  if (!row) return { error: REPORT_REFUSE.notFound(id) };
  if (!(await mayReadDataset(dbx, viewer, row.dataset))) return { error: REPORT_REFUSE.revenue };
  return row;
}

export const mayChangeReport = (by: Pick<User, "id" | "role">, r: Pick<ReportRow, "ownerId" | "createdBy">) => r.ownerId === by.id || (r.ownerId === null && (r.createdBy === by.id || canManage(by)));
const mayChange = mayChangeReport;

export async function addReport(db: Db, by: User, input: ReportInput): Promise<Refused | ReportRow> {
  const def = readDefinition(input, null);
  if ("error" in def) return def;
  if (!(await mayReadDataset(db, by, def.dataset))) return { error: REPORT_REFUSE.revenue };
  return db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .insert(reports)
      .values({ id: newId("rpt"), ...def, ownerId: truthy(input.everyone) ? null : by.id, fingerprint: reportFingerprint(def as never), createdBy: by.id, createdAt: now, updatedAt: now })
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "saved_report.added", targetType: "report", targetId: row!.id });
    return row!;
  });
}

/** Refused when the caller read an older one. */
export async function updateReport(db: Db, by: User, id: string, input: ReportInput, fingerprint?: string): Promise<Refused | ReportRow> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(reports).where(and(eq(reports.id, id), visible(by))).for("update").limit(1);
    if (!row) return { error: REPORT_REFUSE.notFound(id) };
    if (!(await mayReadDataset(tx, by, row.dataset))) return { error: REPORT_REFUSE.revenue };
    if (row.state === "archived") return { error: REPORT_REFUSE.archived };
    if (!mayChange(by, row)) return { error: REPORT_REFUSE.notYours };
    if (fingerprint && fingerprint !== row.fingerprint) return { error: REPORT_REFUSE.stale };
    const def = readDefinition(input, row);
    if ("error" in def) return def;
    if (!(await mayReadDataset(tx, by, def.dataset))) return { error: REPORT_REFUSE.revenue };
    const ownerId = input.everyone === undefined ? row.ownerId : truthy(input.everyone) ? null : by.id;
    const [saved] = await tx
      .update(reports)
      .set({ ...def, ownerId, fingerprint: reportFingerprint(def as never), updatedAt: new Date() })
      .where(eq(reports.id, id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "saved_report.changed", targetType: "report", targetId: id });
    // A link or a mail that carries it goes back to a person. Loaded here, as they read this file.
    await (await import("./riders-changed")).ridersChanged(tx, by, [id]);
    return saved!;
  });
}

export async function archiveReport(db: Db, by: User, id: string): Promise<Refused | ReportRow> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(reports).where(and(eq(reports.id, id), visible(by))).for("update").limit(1);
    if (!row) return { error: REPORT_REFUSE.notFound(id) };
    if (!mayChange(by, row)) return { error: REPORT_REFUSE.notYours };
    if (row.state === "archived") return row;
    const now = new Date();
    const [saved] = await tx.update(reports).set({ state: "archived", archivedAt: now, updatedAt: now }).where(eq(reports.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "saved_report.archived", targetType: "report", targetId: id });
    return saved!;
  });
}
