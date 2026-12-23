import { strArg } from "@codefox/shared/mcp/tool-kit.ts";
import { isRefused } from "@/lib/access/manage";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { DATASETS, dayColumn } from "@/lib/reports/datasets";
import { answerQuestion, answerWords, FILTER_OPS, groupOf, readQuestion, TIME_GROUPS, type Answer } from "@/lib/reports/query";
import { addReport, archiveReport, listReports, mayReadDataset, openReport, questionOf, updateReport, type ReportRow } from "@/lib/reports/reports";
import { REPORT_REFUSE } from "@/lib/reports/words";
import { ADD, answer, CHANGE, READ, refuse, type Tool } from "./kit";

/** A managers-only dataset is refused without the revenue eye, whatever a call names. */

const QUESTION = {
  dataset: { type: "string", description: "A dataset's id from list_datasets, such as people" },
  columns: { type: "array", items: { type: "string" }, description: "Column ids to show, in order (at most 12). With a grouping: the groupings and measures to show (all of them when left out)" },
  filters: {
    type: "array",
    maxItems: 10,
    items: {
      type: "object",
      properties: { column: { type: "string" }, op: { type: "string", enum: [...FILTER_OPS] }, values: { type: "array", items: { type: "string" } } },
      required: ["column", "op"],
    },
    description: "Conditions on any column, shown or not: is and is_not take values, contains a word, before, after and between days or numbers, empty none",
  },
  group_by: { type: "array", items: { type: "string" }, maxItems: 2, description: "Up to two groupings, the second within the first: day, week, month, or a column list_datasets marks as a grouping" },
  measures: { type: "array", items: { type: "string" }, description: "With a grouping: count (always), and sum, avg, min or max of a numeric column, as sum:opens" },
  sort: { type: "object", properties: { by: { type: "string" }, dir: { type: "string", enum: ["asc", "desc"] } }, description: "A shown column or measure, and its direction" },
  limit: { type: "integer", enum: [50, 100, 200], description: "Rows a page (50 by default)" },
} as const;
const REPORT_ID = { type: "string", description: "A saved report's id, from list_reports" } as const;
const PERIOD = {
  period: { type: "string", description: "today, 7d, 30d (the default), 90d, 12m, this_month or last_month" },
  from: { type: "string", description: "Instead of period: the first day, YYYY-MM-DD" },
  to: { type: "string", description: "With from: the last day, at most 731 days on" },
  compare: { type: "string", enum: ["none", "previous", "year"], description: "Compare with the period before or the same period a year before" },
} as const;
const DEFINITION = {
  name: { type: "string", maxLength: 80, description: "Its name" },
  description: { type: "string", maxLength: 140, description: "Optional: a line about it" },
  ...QUESTION,
  ...PERIOD,
  period: { type: "string", description: "today, 7d, 30d (the default), 90d, 12m, this_month, last_month, or viewer (whoever opens it chooses)" },
  chart: { type: "string", enum: ["none", "bars", "time", "stack"], description: "bars (a grouping that is not a day), time (grouped by day, week or month first), stack (two groupings), or none" },
  viewers_may_filter: { type: "boolean", description: "Whether whoever opens it may change its filters without editing it (true by default)" },
  everyone: { type: "boolean", description: "Everyone's report (true), or your own (false, the default)" },
} as const;

export const answerOut = (a: Answer) => ({
  dataset: a.dataset,
  row_words: a.rowWords,
  period: a.range,
  compared_with: a.compareRange,
  columns: a.columns.map((c) => ({ id: c.id, label: c.label })),
  rows: a.rows.map((r) => (r.before ? { cells: r.cells, before: r.before } : r.cells)),
  other: a.other.map((o) => ({ groups: o.groups, cells: o.cells, ...(o.before ? { before: o.before } : {}) })),
  totals: a.totals.map((t) => (t.before ? { cells: t.cells, before: t.before } : t.cells)),
  next: a.next,
  words: answerWords(a),
});

const reportOut = (r: ReportRow) => ({
  report_id: r.id,
  name: r.name,
  description: r.description,
  dataset: r.dataset,
  everyone: r.ownerId === null,
  columns: r.columns,
  filters: r.filters,
  group_by: r.groupBy,
  measures: r.measures,
  sort: r.sort,
  limit: r.rowLimit,
  period: r.period,
  compare: r.compare,
  chart: r.chart,
  viewers_may_filter: r.viewersMayFilter,
  state: r.state,
  fingerprint: r.fingerprint,
});

const listDatasetsTool: Tool = {
  def: {
    name: "list_datasets",
    title: "List the datasets reports read",
    description:
      "What a report can ask: each dataset (people, emails, and more), what one row is, its columns (type, whether it groups, whether it names a person), its groupings, its measures and the filter operators. people also takes topic:<topic_id> (that topic's state) and attribute:<key>. The revenue ones need the revenue eye. Changes nothing.",
    inputSchema: { type: "object", properties: {} },
    annotations: READ,
  },
  handler: async (ctx) => {
    const out = [];
    for (const d of DATASETS) {
      const cols = [dayColumn(d), ...d.columns];
      out.push({
        dataset: d.id,
        name: d.name,
        about: d.about,
        row_words: d.rowWords,
        names_people: d.personLevel,
        needs_revenue_eye: d.manageOnly,
        you_may_read: await mayReadDataset(getDb(), ctx.user, d.id),
        columns: cols.map((c) => ({ id: c.id, label: c.label, type: c.type, groups: !!c.group, names_a_person: !!c.person, ...(c.values ? { values: c.values } : {}), ...(c.aggs ? { measures: c.aggs.map((a) => `${a}:${c.id}`) } : {}) })),
        groupings: [...TIME_GROUPS, ...d.columns.filter((c) => groupOf(d, c.id)).map((c) => c.id)],
        named_columns: d.param ? (d.id === "people" ? ["topic:<topic_id>", "attribute:<key>"] : []) : [],
      });
    }
    return answer({ datasets: out, filter_ops: FILTER_OPS });
  },
};

const runReportTool: Tool = {
  def: {
    name: "run_report",
    title: "Ask a report's question once",
    description:
      "Answer a question over one dataset without saving it: columns, filters, up to two groupings and measures (with a grouping only), a period and a comparison. Answers the table, at most 200 groups (the rest one Other row that says how many), the totals row, and what one row is. A list without a grouping pages by next. Changes nothing.",
    inputSchema: { type: "object", properties: { ...QUESTION, ...PERIOD, after: { type: "string", description: "A list's next page: the next a previous answer gave" } }, required: ["dataset"] },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const q = readQuestion(args);
    if ("error" in q) return refuse(q.error);
    if (!(await mayReadDataset(getDb(), ctx.user, q.dataset))) return refuse(REPORT_REFUSE.revenue);
    const a = await answerQuestion(getDb(), q, { after: typeof args.after === "string" ? args.after : null, viewer: ctx.user });
    if ("error" in a) return refuse(a.error);
    return answer(answerOut(a));
  },
};

const listReportsTool: Tool = {
  def: {
    name: "list_reports",
    title: "List saved reports",
    description: "The saved reports you can open: everyone's, then your own; archived ones with archived true. Each with its definition and fingerprint. Changes nothing.",
    inputSchema: { type: "object", properties: { archived: { type: "boolean", description: "The archived ones instead" } } },
    annotations: READ,
  },
  handler: async (ctx, args) => answer({ reports: (await listReports(getDb(), ctx.user, { archived: args.archived === true })).map(reportOut) }),
};

const getReportTool: Tool = {
  def: {
    name: "get_report",
    title: "Read a saved report",
    description:
      "A saved report's definition, fingerprint and answer for its period, or one you choose where it lets you; filters replace its own while its maker lets viewers change them. Changes nothing.",
    inputSchema: {
      type: "object",
      properties: { report_id: { type: "string", description: "From list_reports" }, ...PERIOD, filters: QUESTION.filters, after: { type: "string", description: "A list's next page" } },
      required: ["report_id"],
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const r = await openReport(getDb(), ctx.user, strArg(args.report_id));
    if (isRefused(r)) return refuse(r.error);
    const q = questionOf(r, { period: args.period, from: args.from, to: args.to, compare: args.compare, filters: args.filters });
    if ("error" in q) return refuse(q.error);
    const a = await answerQuestion(getDb(), q, { after: typeof args.after === "string" ? args.after : null, viewer: ctx.user });
    if ("error" in a) return refuse(a.error);
    return answer({ ...reportOut(r), answer: answerOut(a) });
  },
};

const addReportTool: Tool = {
  def: {
    name: "add_report",
    title: "Save a report",
    description: `Save a report: a name and a question over one dataset (run_report's), a period or viewer, a chart; your own, or everyone's with everyone true. Inside ${HEAD.name} only: a share or a mail carries it later. Returns it.`,
    inputSchema: { type: "object", properties: { ...DEFINITION }, required: ["name", "dataset"] },
    annotations: ADD,
  },
  handler: async (ctx, args) => {
    const done = await addReport(getDb(), ctx.user, args);
    if (isRefused(done)) return refuse(done.error);
    return answer(reportOut(done));
  },
};

const updateReportTool: Tool = {
  def: {
    name: "update_report",
    title: "Change a saved report",
    description: "Change a saved report (its maker, or a manager for everyone's): only the fields sent change. Give the fingerprint get_report answered, and a report changed since is refused. Returns it.",
    inputSchema: { type: "object", properties: { report_id: REPORT_ID, fingerprint: { type: "string", description: "What get_report answered" }, ...DEFINITION }, required: ["report_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await updateReport(getDb(), ctx.user, strArg(args.report_id), args, typeof args.fingerprint === "string" ? args.fingerprint : undefined);
    if (isRefused(done)) return refuse(done.error);
    return answer(reportOut(done));
  },
};

const archiveReportTool: Tool = {
  def: {
    name: "archive_report",
    title: "Archive a saved report",
    description: "Archive a report (its maker, or a manager for everyone's): it leaves the list, and a share or mail stops drawing it. Returns it.",
    inputSchema: { type: "object", properties: { report_id: REPORT_ID }, required: ["report_id"] },
    annotations: CHANGE,
  },
  handler: async (ctx, args) => {
    const done = await archiveReport(getDb(), ctx.user, strArg(args.report_id));
    if (isRefused(done)) return refuse(done.error);
    return answer(reportOut(done));
  },
};

export const reportsTools: readonly Tool[] = [listDatasetsTool, runReportTool, listReportsTool, getReportTool, addReportTool, updateReportTool, archiveReportTool];
