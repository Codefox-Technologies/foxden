import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { answerQuestion, readQuestion, type Answer, type ReportFilter } from "./query";
import { mayReadDataset, periodOfText, readDefinition, type ReportInput, type ReportRow } from "./reports";
import { REPORT_REFUSE } from "./words";

/**
 * What the builder's page sends, read as the tools read a definition, so a refusal on the page is the tools'
 * sentence. A second grouping chosen with no first is refused rather than quietly moved up.
 */

export interface BuilderDraft {
  name: string;
  description: string;
  dataset: string;
  columns: string[];
  groups: [string, string];
  measures: string[];
  filters: ReportFilter[];
  sortBy: string;
  sortDir: "asc" | "desc";
  limit: number;
  period: string;
  from: string;
  to: string;
  compare: string;
  chart: string;
  viewersMayFilter: boolean;
  everyone: boolean;
}

export function newDraft(d: { id: string; starts: { columns: readonly string[] } }): BuilderDraft {
  return { name: "", description: "", dataset: d.id, columns: [...d.starts.columns], groups: ["", ""], measures: [], filters: [], sortBy: "", sortDir: "desc", limit: 50, period: "30d", from: "", to: "", compare: "none", chart: "none", viewersMayFilter: true, everyone: false };
}

export function draftOfReport(r: ReportRow): BuilderDraft {
  const p = periodOfText(r.period);
  const measures = r.measures.filter((m) => m !== "count");
  return {
    name: r.name,
    description: r.description ?? "",
    dataset: r.dataset,
    columns: r.groupBy.length ? [] : [...r.columns],
    groups: [r.groupBy[0] ?? "", r.groupBy[1] ?? ""],
    measures,
    filters: r.filters as ReportFilter[],
    sortBy: r.sort?.by ?? "",
    sortDir: r.sort?.dir ?? "desc",
    limit: r.rowLimit,
    period: typeof p === "object" ? "custom" : p,
    from: typeof p === "object" ? p.from : "",
    to: typeof p === "object" ? p.to : "",
    compare: r.compare,
    chart: r.chart,
    viewersMayFilter: r.viewersMayFilter,
    everyone: r.ownerId === null,
  };
}

export function inputOfDraft(raw: unknown): Refused | ReportInput {
  if (!raw || typeof raw !== "object") return { error: REPORT_REFUSE.noColumn };
  const d = raw as Partial<BuilderDraft>;
  const [first = "", second = ""] = Array.isArray(d.groups) ? d.groups : [];
  if (!first && second) return { error: REPORT_REFUSE.groupOrder };
  const groupBy = [first, second].filter(Boolean);
  const custom = d.period === "custom";
  return {
    name: d.name,
    description: d.description ?? "",
    dataset: d.dataset,
    columns: groupBy.length ? undefined : (d.columns ?? []),
    group_by: groupBy,
    measures: groupBy.length ? d.measures : ["count"],
    filters: d.filters ?? [],
    sort: d.sortBy ? { by: d.sortBy, dir: d.sortDir === "asc" ? "asc" : "desc" } : null,
    limit: d.limit,
    ...(custom ? { from: d.from, to: d.to } : { period: d.period }),
    compare: d.compare || "none",
    chart: d.chart || "none",
    viewers_may_filter: d.viewersMayFilter !== false,
    everyone: d.everyone === true,
  };
}

export async function previewDraft(dbx: DbOrTx, by: User, raw: unknown, now = new Date()): Promise<Refused | Answer> {
  const input = inputOfDraft(raw);
  if ("error" in input) return input;
  const def = readDefinition({ ...input, name: typeof input.name === "string" && input.name.trim() ? input.name : "Preview" }, null);
  if ("error" in def) return def;
  if (!(await mayReadDataset(dbx, by, def.dataset))) return { error: REPORT_REFUSE.revenue };
  const q = readQuestion({ dataset: def.dataset, columns: def.columns, filters: def.filters, group_by: def.groupBy, measures: def.measures, sort: def.sort, limit: def.rowLimit, period: "30d", compare: def.compare });
  if ("error" in q) return q;
  return answerQuestion(dbx, q, { now, viewer: by });
}
