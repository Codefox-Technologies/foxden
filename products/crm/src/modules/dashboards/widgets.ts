import { reportsDb, type DbOrTx } from "@/db/client";
import { OBJECTS } from "@/modules/data-model/catalog";
import { listReportRecords, reportFields, runReport } from "@/modules/reporting/aggregate";
import { ReportError } from "@/modules/reporting/errors";
import type { ReportQueryInput, ReportRecords, ReportResult } from "@/modules/reporting/report-query";
import { aiOn, BUILTINS, loadBuiltin, type BuiltinContext, type BuiltinData, type Follow } from "./builtins";
import { dashboardWindow, previousWindow, windowRange, type Window } from "./period";
import type { DashboardFilters, ReportWidget, UnparsedWidget, Viz, Widget } from "./spec";

/**
 * Running one widget: the dashboard's filters applied to it, the report or the
 * builtin run, and what came back, for the page to draw and `get_dashboard` to
 * answer. No React here, so the MCP process can load it.
 */

/** A dashboard's filters as one request reads them. */
export interface ResolvedFilters {
  window: Window;
  /** The period before, when the dashboard compares. */
  previous?: Window;
  /** The reps whose records, when the owner filter names one or a few; none is the team. */
  ownerIds?: string[];
  /** The one rep, when it names exactly one: what the builtins that read one person take. */
  ownerId?: string;
  /** The lead sources, when it names one or several. */
  leadSources?: string[];
  /** The one lead source, when it names exactly one. */
  leadSource?: string;
  /** Any of these countries (ISO codes, or unknown). */
  country?: string[];
  campaign?: string;
  industry?: string;
  pipeline?: string;
  currency?: string;
}

export function resolveFilters(
  filters: DashboardFilters,
  opts: { userId: string; now: Date; fiscalYearStartMonth: number },
): ResolvedFilters {
  const window = dashboardWindow(filters, opts.now, opts.fiscalYearStartMonth);
  const owners = [
    ...new Set([filters.owner ?? []].flat().filter((o) => o !== "anyone").map((o) => (o === "me" ? opts.userId : o))),
  ];
  const sources = [filters.leadSource ?? []].flat();
  return {
    window,
    ...(filters.compare ? { previous: previousWindow(window) } : {}),
    ...(owners.length > 0 ? { ownerIds: owners } : {}),
    ...(owners.length === 1 ? { ownerId: owners[0] } : {}),
    ...(sources.length > 0 ? { leadSources: sources } : {}),
    ...(sources.length === 1 ? { leadSource: sources[0] } : {}),
    ...(filters.country?.length ? { country: filters.country } : {}),
    ...(filters.campaign ? { campaign: filters.campaign } : {}),
    ...(filters.industry ? { industry: filters.industry } : {}),
    ...(filters.pipeline ? { pipeline: filters.pipeline } : {}),
    ...(filters.currency ? { currency: filters.currency } : {}),
  };
}

/** What a report widget narrows by, from its record type and its own settings. */
function reportFollows(widget: ReportWidget): Follow[] {
  const { query, ownPeriod } = widget.config;
  const def = OBJECTS[query.object];
  // Worked-out fields count: a deal's lead source is its contact's.
  const has = (key: string) => reportFields(query.object).some((f) => f.key === key);
  return [
    ...(query.dateRange && !ownPeriod ? (["range"] as const) : []),
    ...(def.owner || query.ownerField ? (["owner", "owners"] as const) : []),
    ...(has("leadSource") ? (["leadSource"] as const) : []),
    ...(has("country") ? (["country"] as const) : []),
    ...(query.object === "call" && has("campaign") ? (["campaign"] as const) : []),
    // Bastian's "industry" is the Vertical field (Corwin).
    ...(has("vertical") ? (["industry"] as const) : []),
    ...(query.object === "deal" && !query.pipeline ? (["pipeline"] as const) : []),
  ];
}

/**
 * A report widget's query with the dashboard's filters in it: the period on
 * its own date field unless it keeps its own, the owner on a record type that
 * has one, the lead source and the countries on one that has those fields,
 * and the pipeline on opportunities that name none. `window` is the period to count over: the
 * dashboard's, or the one before for a comparison.
 */
export function widgetQuery(widget: ReportWidget, resolved: ResolvedFilters, window: Window = resolved.window): ReportQueryInput {
  const follows = reportFollows(widget);
  const query = widget.config.query;
  const owners = resolved.ownerIds ?? [];
  const sources = resolved.leadSources ?? [];
  const more = [
    ...(follows.includes("leadSource") && sources.length > 0
      ? [sources.length === 1 ? { field: "leadSource", op: "is" as const, value: sources[0]! } : { field: "leadSource", op: "is_any_of" as const, value: sources }]
      : []),
    ...(follows.includes("country") && resolved.country ? [{ field: "country", op: "is_any_of" as const, value: resolved.country }] : []),
    ...(follows.includes("campaign") && resolved.campaign ? [{ field: "campaign", op: "is" as const, value: resolved.campaign }] : []),
    ...(follows.includes("industry") && resolved.industry ? [{ field: "vertical", op: "is" as const, value: resolved.industry }] : []),
  ];
  return {
    ...query,
    ...(follows.includes("range") && query.dateRange ? { dateRange: windowRange(query.dateRange.field, window) } : {}),
    ...(follows.includes("owner") && owners.length > 0 ? { owner: owners.length === 1 ? owners[0]! : owners } : {}),
    ...(follows.includes("pipeline") && resolved.pipeline ? { pipeline: resolved.pipeline } : {}),
    ...(more.length > 0 ? { filters: [...(query.filters ?? []), ...more] } : {}),
  };
}

/**
 * Why a widget's number may not move with the filter bar, shown on its card
 * so it never quietly disagrees (Bastian: a filter applies to every
 * widget that reads it, and says so on one it cannot).
 */
export type Hint =
  | "own_period"
  | "live"
  | "team_wide"
  | "all_sources"
  | "all_countries"
  | "all_campaigns"
  | "all_industries"
  | "all_pipelines";
/** The hints that name a filter, shown over a card: the clock ones are in its head. */
export const FILTER_HINTS: readonly Hint[] = ["team_wide", "all_sources", "all_countries", "all_campaigns", "all_industries", "all_pipelines"];

export function widgetHints(widget: Widget, resolved: ResolvedFilters): Hint[] {
  if (widget.kind === "text") return [];
  let follows: readonly Follow[];
  let period: Hint | null = null;
  if (widget.kind === "report") {
    follows = reportFollows(widget);
    if (!follows.includes("range")) period = widget.config.query.dateRange ? "own_period" : "live";
  } else {
    const def: { follows: readonly Follow[]; when?: "live" | "own" } = BUILTINS[widget.config.builtin];
    follows = def.follows;
    if (!follows.includes("range")) period = def.when === "own" ? "own_period" : "live";
    // A Sales cycle number with a range of its own keeps it.
    else if (widget.config.params?.range) period = "own_period";
  }
  const owners = resolved.ownerIds?.length ?? 0;
  // Several reps need a widget that can add a few up; one that reads one person shows the team instead.
  const byRep = owners === 0 || (owners === 1 ? follows.includes("owner") : follows.includes("owners"));
  // Several lead sources, likewise: most builtins read one.
  const sources = resolved.leadSources?.length ?? 0;
  const bySource =
    sources === 0 || (follows.includes("leadSource") && (sources === 1 || widget.kind === "report" || follows.includes("leadSources")));
  return [
    ...(period ? [period] : []),
    ...(byRep ? [] : (["team_wide"] as const)),
    ...(bySource ? [] : (["all_sources"] as const)),
    ...(resolved.country && !follows.includes("country") ? (["all_countries"] as const) : []),
    ...(resolved.campaign && !follows.includes("campaign") ? (["all_campaigns"] as const) : []),
    ...(resolved.industry && !follows.includes("industry") ? (["all_industries"] as const) : []),
    ...(resolved.pipeline && !follows.includes("pipeline") ? (["all_pipelines"] as const) : []),
  ];
}

export type WidgetOutput =
  | {
      kind: "report";
      viz: Viz;
      result: ReportResult;
      /** The period before, when the dashboard compares a single number. */
      previous?: ReportResult;
      /** The query as it ran, which the click-through lists the records of. */
      query: ReportQueryInput;
    }
  /** A list widget: the first of the records its query counts, as the click-through lists them, and how many there are. */
  | { kind: "list"; records: ReportRecords; query: ReportQueryInput }
  | { kind: "builtin"; data: BuiltinData }
  | { kind: "text"; text: string }
  /** Something this instance does not have: a switched-off field, an AI panel with AI off, a widget that no longer parses. Never a zero. */
  | { kind: "unavailable"; reason: string }
  | { kind: "error"; error: string };

export interface RunContext {
  /** Settings and the pipeline are read through it. */
  db: DbOrTx;
  /** Where the numbers are counted: the read-only reports pool unless a test passes its own. */
  reports?: DbOrTx;
  userId: string;
  resolved: ResolvedFilters;
  now: Date;
  /** One request's builtin results by key, shared by every widget on the page. */
  cache: Map<string, Promise<unknown>>;
}

/** What a builtin reads by: the dashboard's filters, on the read-only reports pool unless a test passes its own. */
export function builtinContext(ctx: RunContext): BuiltinContext {
  return {
    db: ctx.reports ?? reportsDb(),
    window: ctx.resolved.window,
    ownerId: ctx.resolved.ownerId,
    ...(ctx.resolved.ownerIds ? { ownerIds: ctx.resolved.ownerIds } : {}),
    leadSource: ctx.resolved.leadSource,
    ...(ctx.resolved.leadSources ? { leadSources: ctx.resolved.leadSources } : {}),
    ...(ctx.resolved.country ? { country: ctx.resolved.country } : {}),
    pipeline: ctx.resolved.pipeline,
    compare: Boolean(ctx.resolved.previous),
    now: ctx.now,
    cache: ctx.cache,
  };
}

/** A list widget's rows unless its query's limit says otherwise. */
const LIST_ROWS = 10;

export async function runWidget(widget: Widget | UnparsedWidget, ctx: RunContext): Promise<WidgetOutput> {
  if (widget.kind === "unparsed") return { kind: "unavailable", reason: widget.error };
  if (widget.kind === "text") return { kind: "text", text: widget.config.text };
  const conn = ctx.reports ?? reportsDb();
  try {
    if (widget.kind === "builtin") {
      if ("ai" in BUILTINS[widget.config.builtin] && !aiOn()) {
        return { kind: "unavailable", reason: "This panel needs the AI, which is switched off on this instance." };
      }
      const data = await loadBuiltin(widget, builtinContext(ctx));
      return { kind: "builtin", data };
    }
    const report = { userId: ctx.userId, currency: ctx.resolved.currency, now: ctx.now };
    const query = widgetQuery(widget, ctx.resolved);
    if (widget.config.viz === "list") {
      // The records page's own query, so the list is its first rows (Corwin).
      const pick = { limit: query.limit ?? LIST_ROWS, ...(widget.config.orderBy ? { orderBy: widget.config.orderBy } : {}) };
      return { kind: "list", records: await listReportRecords(ctx.db, query, pick, report, conn), query };
    }
    const result = await runReport(ctx.db, query, report, conn);
    const compares =
      widget.config.viz === "number" && ctx.resolved.previous && reportFollows(widget).includes("range");
    const previous = compares
      ? await runReport(ctx.db, widgetQuery(widget, ctx.resolved, ctx.resolved.previous), report, conn)
      : undefined;
    return { kind: "report", viz: widget.config.viz, result, ...(previous ? { previous } : {}), query };
  } catch (err) {
    if (err instanceof ReportError) {
      return err.unavailable
        ? { kind: "unavailable", reason: `Unavailable: ${err.unavailable}. ${err.message}` }
        : { kind: "error", error: err.message };
    }
    throw err;
  }
}

/**
 * The change against the period before, in percent of the earlier figure:
 * null when either side has no single number or the earlier one is zero.
 */
export function percentChange(current: ReportResult, previous: ReportResult | undefined): number | null {
  if (!previous || current.kind !== "metric" || previous.kind !== "metric") return null;
  if (current.value === null || previous.value === null || previous.value === 0) return null;
  return Math.round(((current.value - previous.value) / Math.abs(previous.value)) * 100);
}

/** How long `get_dashboard` waits for all of a dashboard's widgets together. */
const DASHBOARD_DEADLINE_MS = 20_000;

interface WidgetWithData {
  widget: Widget | UnparsedWidget;
  hints: Hint[];
  data: WidgetOutput | { kind: "error"; error: "timeout" };
}

/**
 * Every widget of a dashboard run at once, as `get_dashboard {withData}`
 * answers it: one shared deadline, and a widget that misses it or fails
 * answers `{error}` in its own place rather than failing the call. A failure
 * that is not a refusal is logged and answered without its text, which may
 * hold SQL.
 */
export async function runDashboardWidgets(
  widgets: Array<Widget | UnparsedWidget>,
  ctx: RunContext,
  deadlineMs = DASHBOARD_DEADLINE_MS,
): Promise<WidgetWithData[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), deadlineMs);
  });
  try {
    return await Promise.all(
      widgets.map(async (widget) => {
        const run = runWidget(widget, ctx).catch((err: unknown): WidgetOutput => {
          console.error(`[dashboards] widget ${widget.id ?? "?"} failed`, err);
          return { kind: "error", error: "This widget could not be run." };
        });
        const data = await Promise.race([run, late]);
        return {
          widget,
          hints: widget.kind === "unparsed" ? [] : widgetHints(widget, ctx.resolved),
          data: data === "timeout" ? { kind: "error" as const, error: "timeout" as const } : data,
        };
      }),
    );
  } finally {
    clearTimeout(timer);
  }
}
