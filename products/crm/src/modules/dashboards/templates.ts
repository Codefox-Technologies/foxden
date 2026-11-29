import { sql } from "drizzle-orm";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { calls } from "@/db/schema";
import { aiOn, availableBuiltins, BUILTINS } from "./builtins";
import { PRESETS, presetByKey, RATE_WIDGETS, type PresetKey } from "./presets";
import { RATE_PRESETS, ratePreset, rateQuery } from "./rates";
import type { ReportQueryInput } from "@/modules/reporting/report-query";
import { isSalesBuiltin, SALES_CYCLE, salesFamily, startSteps } from "./sales-cycle";
import { allSteps, stepLabels } from "@/modules/milestones/pipeline-steps";
import { mainChain, routeSteps } from "@/modules/milestones/steps";
import { DASHBOARD_RANGES, SIZE_WIDTH, VIZ, type BuiltinId, type DashboardFilters, type Viz, type Widget, type Width } from "./spec";
import { renameRecords, type RecordNouns } from "@/modules/leads/noun";
import { getSettings } from "@/modules/settings/registry";

/**
 * The dashboards a person can start from instead of an empty page. A template
 * is a list of widgets without ids; `createDashboard` numbers them, and drops
 * what this instance cannot show (an AI panel with AI off, calls where there
 * are none).
 */

/** A widget as a template holds it: everything but its id. */
type DraftWidget = Widget extends infer W ? (W extends Widget ? Omit<W, "id"> : never) : never;

export const TEMPLATE_KEYS = [
  SALES_CYCLE,
  "sales_activity",
  "outreach_effectiveness",
  "pipeline",
  "lead_sources",
  "rep_performance",
  "geography",
  "sales_overview",
  "pipeline_health",
  "lead_generation",
  "team_activity",
  "my_performance",
] as const;
type TemplateKey = (typeof TEMPLATE_KEYS)[number];

interface Template {
  key: TemplateKey;
  name: string;
  description: string;
  filters: DashboardFilters;
  widgets: DraftWidget[];
}

const builtin = (id: BuiltinId, w?: Width): DraftWidget => ({
  kind: "builtin",
  title: BUILTINS[id].title,
  w: w ?? BUILTINS[id].w,
  config: { builtin: id },
});

/** A Sales cycle builtin drawn one way, or one of its numbers on its own. */
const sales = (id: BuiltinId, w: Width, viz?: Viz, number?: string, title?: string): DraftWidget => ({
  kind: "builtin",
  title: title ?? BUILTINS[id].title,
  w,
  config: { builtin: id, ...(viz ? { params: { viz, ...(number ? { number } : {}) } } : {}) },
});

/** A named rate (`rates.ts`): one figure, or side by side by a field as bars, or by week as a line. */
const rate = (key: string, w: Width, by?: "ownerId" | "leadSource" | "country" | "week", title?: string): DraftWidget => {
  const r = ratePreset(key)!;
  const groupBy = by === "week" ? { field: r.dateField, bucket: "week" as const } : by ? { field: by } : undefined;
  const words = by === "ownerId" ? " by rep" : by === "leadSource" ? " by lead source" : by === "country" ? " by country" : by === "week" ? " by week" : "";
  return {
    kind: "report",
    title: title ?? `${r.title}${words}`,
    w,
    config: { query: rateQuery(r, groupBy), viz: by === "week" ? "line" : by ? "bar" : "number" },
  } as DraftWidget;
};

/** A report widget written out: a query, its chart, its width. */
const report = (title: string, w: Width, viz: Viz, query: ReportQueryInput): DraftWidget =>
  ({ kind: "report", title, w, config: { query, viz } }) as DraftWidget;

const preset = (key: PresetKey, title?: string, w?: Width): DraftWidget => {
  const p = presetByKey(key)!;
  return { kind: "report", title: title ?? p.title, w: w ?? p.w, config: p.config } as DraftWidget;
};

/**
 * Every template. `ai` is whether the AI panels exist: Sales overview is
 * today's page panel for panel, and today's page widens the two pipeline tiles
 * and the insights card when the AI panels beside them are gone. With `nouns`
 * (the instance's settings) its names and titles are in the instance's words
 * for a lead, an opportunity and a partner (REP-09, Corwin), and so is a
 * dashboard made from it.
 */
export function templates(ai: boolean, nouns?: RecordNouns): Template[] {
  const all: Template[] = [
    {
      // Fennec's default (section 6, "A ready-made default"): the main funnel
      // with conversion, the route steps, the ways out and the meetings
      // numbers, every number of section 6, each row twelve columns wide.
      key: SALES_CYCLE,
      name: "Sales cycle",
      description: "From the first outreach to won and lost: the funnel with its conversion, the route steps, the ways out and the meetings.",
      filters: {},
      widgets: [
        sales("sales_funnel", 8),
        sales("ways_out", 4),
        sales("route_steps", 6),
        sales("meeting_activity", 6),
        sales("meeting_activity", 3, "number", "show_rate", "Show rate"),
        sales("booked_to_sat", 3),
        sales("meetings_now", 6),
      ],
    },
    {
      // A generic starting point. A team's own standup is a dashboard on its
      // instance, published for others to copy (Anselm: a team's
      // Weekly standup is scripts/presets/weekly-standup.json).
      key: "sales_activity",
      name: "Sales activity",
      description: "This week's dials, connect rate, emails, meetings, opportunities and pipeline, against last week.",
      filters: { range: "this_week", compare: true },
      widgets: [
        preset("total_dials"),
        { ...builtin("connect_rate"), title: "Call connect rate" },
        preset("emails_sent"),
        preset("meetings_booked"),
        preset("meetings_held"),
        preset("opportunities_created"),
        preset("new_pipeline"),
        preset("total_open_pipeline"),
      ],
    },
    // Reports Bastian can open and change (Slack: "I would prefer to
    // configure the report for the weekly standup, or any other occasion
    // myself"): each a starting point, every card his to move or remove.
    {
      key: "outreach_effectiveness",
      name: "Outreach effectiveness",
      description: "Dials, connect rate, emails and meetings booked, the pipeline the outreach led to and its funnel, then each rep side by side.",
      filters: { range: "this_month", compare: true },
      widgets: [
        preset("total_dials"),
        { ...builtin("connect_rate"), title: "Call connect rate" },
        preset("emails_sent"),
        preset("meetings_booked"),
        // What the outreach led to: the figures, then the same as a funnel.
        builtin("outreach_to_pipeline"),
        builtin("outreach_funnel", 12),
        rate("lead_to_meeting", 4),
        rate("connect_rate", 8, "week"),
        report("Dials by rep", 6, "bar", { object: "call", groupBy: { field: "ownerId" }, filters: [{ field: "direction", op: "is", value: "outbound" }], dateRange: { field: "startedAt", preset: "this_month" } }),
        rate("connect_rate", 6, "ownerId"),
        rate("lead_to_meeting", 6, "ownerId"),
        rate("meeting_show_rate", 6, "ownerId"),
      ],
    },
    {
      key: "pipeline",
      name: "Pipeline",
      description: "Opportunities created and their value, the pipeline by stage, won and lost, win rate, what closes this quarter and the coverage.",
      filters: { range: "this_month", compare: true },
      widgets: [
        preset("opportunities_created"),
        preset("new_pipeline"),
        preset("total_open_pipeline"),
        rate("win_rate", 3),
        builtin("pipeline_by_stage"),
        report("Won and lost", 6, "bar", {
          object: "deal",
          groupBy: { field: "status" },
          filters: [{ field: "status", op: "is_any_of", value: ["won", "lost"] }],
          dateRange: { field: "closedAt", preset: "this_month" },
        }),
        preset("closing_this_quarter", undefined, 6),
        builtin("pipeline_coverage", 6),
      ],
    },
    {
      key: "lead_sources",
      name: "Lead sources",
      description: "Where leads come from, and which sources bring meetings, pipeline and won revenue.",
      filters: { range: "this_quarter" },
      widgets: [
        report("Leads by source", 6, "bar", { object: "lead", groupBy: { field: "leadSource" }, dateRange: { field: "createdAt", preset: "this_month" } }),
        report("Leads booked a first meeting, by source", 6, "bar", {
          object: "lead",
          groupBy: { field: "leadSource" },
          filters: [{ field: "meetingBooked", op: "is", value: true }],
          dateRange: { field: "meetingBookedAt", preset: "this_month" },
        }),
        report("Pipeline created by source", 6, "bar", {
          object: "deal",
          measure: { fn: "sum", field: "valueCentimes" },
          groupBy: { field: "leadSource" },
          dateRange: { field: "createdAt", preset: "this_month" },
        }),
        report("Won revenue by source", 6, "bar", {
          object: "deal",
          measure: { fn: "sum", field: "valueCentimes" },
          groupBy: { field: "leadSource" },
          filters: [{ field: "status", op: "is", value: "won" }],
          dateRange: { field: "wonAt", preset: "this_month" },
        }),
        rate("lead_to_meeting", 12, "leadSource"),
      ],
    },
    {
      key: "rep_performance",
      name: "Rep performance",
      description: "Each rep against their target, a leaderboard of won revenue, and each rep's activity and conversion side by side.",
      filters: { range: "this_quarter" },
      widgets: [
        builtin("rep_targets", 12),
        report("Won revenue by rep", 6, "bar", {
          object: "deal",
          measure: { fn: "sum", field: "valueCentimes" },
          groupBy: { field: "ownerId" },
          filters: [{ field: "status", op: "is", value: "won" }],
          dateRange: { field: "wonAt", preset: "this_month" },
        }),
        report("Opportunities created by rep", 6, "bar", { object: "deal", groupBy: { field: "ownerId" }, dateRange: { field: "createdAt", preset: "this_month" } }),
        report("Dials by rep", 6, "bar", { object: "call", groupBy: { field: "ownerId" }, filters: [{ field: "direction", op: "is", value: "outbound" }], dateRange: { field: "startedAt", preset: "this_month" } }),
        rate("connect_rate", 6, "ownerId"),
        rate("win_rate", 6, "ownerId"),
        rate("lead_to_meeting", 6, "ownerId"),
      ],
    },
    // Bastian: "activity and results by country, region, territory, and time zone".
    {
      key: "geography",
      name: "Geography",
      description: "Calls and new leads by country, the connect rate by country and the pipeline by region.",
      filters: { range: "this_month" },
      widgets: [
        report("Calls by country", 6, "bar", { object: "call", groupBy: { field: "country" }, filters: [{ field: "direction", op: "is", value: "outbound" }], dateRange: { field: "startedAt", preset: "this_month" } }),
        report("New leads by country", 6, "bar", { object: "lead", groupBy: { field: "country" }, dateRange: { field: "createdAt", preset: "this_month" } }),
        rate("connect_rate", 6, "country"),
        report("Pipeline created by region", 6, "bar", {
          object: "deal",
          measure: { fn: "sum", field: "valueCentimes" },
          groupBy: { field: "worldRegion" },
          dateRange: { field: "createdAt", preset: "this_month" },
        }),
      ],
    },
    {
      key: "sales_overview",
      name: "Sales overview",
      description: "Today's dashboard: revenue, pipeline, the period's activity, forecast and targets.",
      filters: {},
      widgets: [
        builtin("closed_revenue"),
        builtin("win_rate"),
        builtin("avg_deal_size"),
        builtin("team_attainment"),
        builtin("open_pipeline", ai ? 4 : 6),
        builtin("weighted_pipeline", ai ? 4 : 6),
        builtin("claude_pipeline"),
        builtin("top_of_funnel"),
        builtin("pipeline_by_stage"),
        builtin("weighted_two_ways"),
        builtin("revenue_forecast"),
        builtin("team_target"),
        builtin("rep_targets"),
        builtin("team_insights", ai ? 4 : 12),
        builtin("riskiest_deals"),
      ],
    },
    {
      key: "pipeline_health",
      name: "Pipeline health",
      description: "Where the open deals are, who holds them, what they are worth and how long they have sat.",
      filters: {},
      widgets: [
        builtin("pipeline_by_stage"),
        preset("open_deals_by_owner"),
        builtin("pipeline_conversion"),
        preset("open_value_by_owner"),
        preset("won_value_by_month"),
        preset("avg_idle_days_by_owner"),
      ],
    },
    {
      key: "lead_generation",
      name: "Lead generation",
      description: "Leads arriving, where they came from, where they stand and why some were dropped.",
      filters: {},
      widgets: [
        preset("leads_captured"),
        preset("leads_by_week"),
        preset("leads_by_stage"),
        preset("leads_by_source"),
        preset("disqualify_reasons"),
        builtin("top_of_funnel"),
      ],
    },
    {
      key: "team_activity",
      name: "Team activity",
      description: "What the team logged, the calls it made and the tasks it owes.",
      filters: {},
      widgets: [
        preset("activities_by_rep"),
        preset("activities_by_week"),
        preset("calls_by_outcome"),
        preset("open_tasks_by_owner"),
        preset("overdue_tasks_by_owner"),
      ],
    },
    {
      key: "my_performance",
      name: "My performance",
      description: "Your own open deals, activity, overdue tasks, wins and target.",
      filters: { owner: "me" },
      widgets: [
        preset("won_value_this_quarter", "My won value this quarter"),
        preset("activities_this_week", "My activities this week"),
        preset("overdue_tasks", "My overdue tasks"),
        preset("deals_by_stage", "My open deals by stage"),
        builtin("rep_targets"),
      ],
    },
  ];
  if (!nouns) return all;
  const w = (text: string) => renameRecords(text, nouns);
  return all.map((t) => ({ ...t, name: w(t.name), description: w(t.description), widgets: t.widgets.map((widget) => ({ ...widget, title: w(widget.title) })) }));
}

export function templateByKey(key: string, ai: boolean, nouns?: RecordNouns): Template | undefined {
  return templates(ai, nouns).find((t) => t.key === key);
}

/**
 * What a dashboard can hold on this instance, as `list_dashboards` offers it:
 * the templates, the builtins it shows (AI ones only while AI is on), the
 * ready-made report widgets (the call ones only where there are calls), and
 * the words a widget and a filter take.
 */
export async function dashboardCatalog(db: DbOrTx) {
  // The report engine's own rule for calls: CloudTalk, or a call logged by hand.
  const hasCalls =
    features.cloudtalk() || (await db.select({ one: sql`1` }).from(calls).limit(1)).length > 0;
  // Every title and description in the instance's words (REP-09, Corwin).
  const [nouns, listed, words] = await Promise.all([getSettings(db), allSteps(db), stepLabels(db)]);
  const w = (text: string) => renameRecords(text, nouns);
  // The pipelines' own milestone steps, which are data, with their words (PROC-08).
  const stepNumbers = { main: mainChain(listed), route: routeSteps(listed) };
  // …and the lead's side in the workspace's stage words.
  const stepWords = Object.fromEntries(words);
  return {
    templates: templates(aiOn(), nouns).map(({ key, name, description }) => ({ key, name, description })),
    builtins: availableBuiltins().map((id) => {
      const def: { title: string; description: string; w: Width; follows: readonly string[] } = BUILTINS[id];
      // The Sales cycle numbers say their kind, how they can be drawn (params.viz), their numbers
      // (params.number) and, for a Funnel number, the steps its group can start at (params.startStep).
      const family = isSalesBuiltin(id) ? salesFamily(id) : null;
      const steps = isSalesBuiltin(id) ? startSteps(id) : [];
      return {
        id,
        title: w(def.title),
        description: w(def.description),
        w: def.w,
        follows: def.follows,
        ...(family
          ? {
              group: SALES_CYCLE,
              kind: family.kind,
              viz: family.viz,
              numbers: family.steps ? stepNumbers[family.steps] : family.numbers,
              ...(family.steps ? { labels: stepWords } : {}),
            }
          : {}),
        ...(steps.length > 0 ? { startSteps: steps } : {}),
      };
    }),
    presets: [...PRESETS, ...RATE_WIDGETS]
      .filter((p) => hasCalls || p.config.query.object !== "call")
      .map(({ key, title, description, w: width, config }) => ({ key, title: w(title), description: w(description), w: width, config })),
    // The rates the builder names (Bastian): a rate measure's conditions, to group or chart as wanted.
    rates: RATE_PRESETS.filter((r) => hasCalls || r.object !== "call").map((r) => ({ ...r, title: w(r.title), description: w(r.description) })),
    viz: VIZ,
    sizes: SIZE_WIDTH,
    ranges: DASHBOARD_RANGES,
  };
}
