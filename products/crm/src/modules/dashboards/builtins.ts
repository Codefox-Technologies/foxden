import { businessDateString, businessMonth, businessWallClock } from "@/common/business-days";
import { addDays } from "@/common/date-math";
import { features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { hasDataFrom, meetingStats, salesFunnel, type DrillRow, type MeetingStats, type SalesFunnel } from "@/modules/funnel/service";
import { latestTeamNarrative } from "@/modules/insights/service";
import type { MainStep } from "@/modules/milestones/steps";
import { defaultPipeline, listPipelinesWithStages } from "@/modules/pipelines/service";
import {
  forecastByMonth,
  funnelForPipeline,
  leadsTrend,
  pipelineByStage,
  pipelineForecastComparison,
  predictionAccuracy,
  revenueKpis,
  riskiestDeals,
  targetProgress,
  topOfFunnel,
  type TopOfFunnel,
} from "@/modules/reporting/service";
import { ReportError } from "@/modules/reporting/errors";
import { outboundCalls } from "@/modules/reporting/outbound-calls";
import { outreachReads, outreachToPipeline, type OutreachGroupBy } from "@/modules/reporting/outreach-pipeline";
import { coverageBands, getSettings } from "@/modules/settings/registry";
import { dashboardWindow, previousWindow, windowDays, type Window } from "./period";
import { isSalesBuiltin, salesFamily, salesNumbers, salesStart, type SalesBuiltinId, type SalesKind, type SalesRow } from "./sales-cycle";
import { isStandupBuiltin, loadStandup, STANDUP_BUILTINS, type StandupBuiltinId } from "./standup";
import type { BuiltinId, BuiltinWidget, Viz } from "./spec";

/**
 * The ready-made panels a dashboard can hold: today's dashboard, one panel
 * each, reading the same reporting functions it reads. The page draws them
 * with the same components (`app/(crm)/dashboard/panels`), so a builtin on a
 * dashboard and the panel on the built-in page are one implementation.
 *
 * A builtin is one entry here: its title, the dashboard filters it follows,
 * its gate, and what it loads. The Sales cycle numbers join the same way,
 * read from the funnel read model (`loadSales`).
 */

/**
 * A dashboard filter a builtin narrows by. Anything it does not follow gets a
 * hint on its card. "owner" is one rep; "owners" also a few reps together;
 * "leadSources" a few lead sources likewise.
 */
export type Follow = "range" | "owner" | "owners" | "leadSource" | "leadSources" | "country" | "pipeline" | "campaign" | "industry";

export interface BuiltinContext {
  /** Reads only: the reports pool on screens, the caller's connection in tests. */
  db: DbOrTx;
  /** The dashboard's period. */
  window: Window;
  /** Whose numbers, when the owner filter names one person. */
  ownerId?: string;
  /** Whose numbers, when it names one or a few: for the builtins that follow "owners". */
  ownerIds?: string[];
  leadSource?: string;
  /** The lead sources when it names one or a few, and the countries: for the builtins that follow "leadSources" and "country". */
  leadSources?: string[];
  country?: string[];
  /** The dashboard's pipeline filter (a slug), for a builtin whose params name none. */
  pipeline?: string;
  /** The dashboard compares with the period before. */
  compare?: boolean;
  now: Date;
  /** One request's results by key, so three revenue tiles still make one query. */
  cache: Map<string, Promise<unknown>>;
}

type Params = NonNullable<BuiltinWidget["config"]["params"]>;

function cached<T>(ctx: BuiltinContext, key: string, load: () => Promise<T>): Promise<T> {
  let hit = ctx.cache.get(key) as Promise<T> | undefined;
  if (!hit) {
    hit = load();
    ctx.cache.set(key, hit);
  }
  return hit;
}

/** AI panels need the insights module and a model (Codefox Admin's gateway), as on the built-in page. */
export function aiOn(): boolean {
  return features.module("insights") && features.llm();
}

const instantsOf = (window: Window) => ({
  from: businessWallClock(window.from, "00:00"),
  to: businessWallClock(window.to, "00:00"),
});
const instants = (ctx: BuiltinContext) => instantsOf(ctx.window);

const kpis = (ctx: BuiltinContext) =>
  cached(ctx, `revenueKpis:${ctx.window.from}:${ctx.window.to}:${ctx.pipeline ?? ""}`, () => revenueKpis(ctx.db, instants(ctx), { pipeline: ctx.pipeline }));

/** Three months either side of this one, the built-in page's forecast window. */
const forecast = (ctx: BuiltinContext) =>
  cached(ctx, `forecastByMonth:${ctx.pipeline ?? ""}`, () =>
    forecastByMonth(
      ctx.db,
      {
        from: new Date(`${businessMonth(ctx.now, -3)}-01T00:00:00Z`),
        to: new Date(`${businessMonth(ctx.now, 3)}-01T00:00:00Z`),
      },
      { pipeline: ctx.pipeline },
    ),
  );

const targets = (ctx: BuiltinContext, params: Params) => {
  const period = params.targetPeriod ?? "month";
  return cached(ctx, `targetProgress:${period}`, () =>
    targetProgress(ctx.db, { period, periodStart: businessDateString(ctx.now) }),
  );
};

/** The pipeline a builtin reads: its own param, the dashboard's filter, else the instance's default. */
const pipelineOf = async (ctx: BuiltinContext, params: Params) => {
  const all = await cached(ctx, "pipelines", () => listPipelinesWithStages(ctx.db));
  const slug =
    params.pipeline ?? ctx.pipeline ?? (await cached(ctx, "defaultPipeline", () => defaultPipeline(ctx.db)))?.slug;
  return all.find((p) => p.slug === slug) ?? all[0] ?? null;
};

const byStage = async (ctx: BuiltinContext, params: Params) => {
  const pipeline = await pipelineOf(ctx, params);
  const slug = pipeline?.slug ?? "";
  return {
    pipelineName: pipeline?.name ?? null,
    pipeline: await cached(ctx, `pipelineByStage:${slug}`, () => pipelineByStage(ctx.db, slug)),
  };
};

const comparison = async (ctx: BuiltinContext, params: Params) => {
  const slug = (await pipelineOf(ctx, params))?.slug ?? "";
  return cached(ctx, `pipelineForecastComparison:${slug}`, () => pipelineForecastComparison(ctx.db, slug));
};

const funnel = (ctx: BuiltinContext) =>
  cached(ctx, `topOfFunnel:${ctx.window.from}:${ctx.window.to}:${ctx.ownerId ?? ""}:${ctx.leadSource ?? ""}`, () =>
    topOfFunnel(ctx.db, { ...instants(ctx), ownerId: ctx.ownerId, leadSource: ctx.leadSource }),
  );

/**
 * Activity in the period counts events, so each step is a different group and
 * a rate between them means nothing (Bastian's PRD, section 8 item 3):
 * its counts against the period before, without the conversions topOfFunnel
 * also returns, so get_dashboard never hands an agent one to quote.
 */
function activityOnly(f: TopOfFunnel) {
  return {
    stages: f.stages.map(({ key, label, count, prevCount, countDelta }) => ({ key, label, count, prevCount, countDelta })),
    window: f.window,
    previousWindow: f.previousWindow,
    earlierData: f.earlierData,
  };
}

/** A Sales cycle widget's figures, as the page draws them and get_dashboard returns them. */
export type SalesData = {
  builtin: SalesBuiltinId;
  kind: SalesKind;
  viz: Viz;
  /** The number a single number or a line shows; null where the widget shows them all. */
  number: string | null;
  /** The business days counted, both included; null for a Now number. */
  period: { from: string; to: string } | null;
  /** A Funnel number's group: the companies whose first `startStep` falls in the period. */
  startStep?: MainStep;
  /** With a comparison: the period before, and whether Fennec's data reaches back to it. */
  compare?: { previousPeriod: { from: string; to: string }; earlierData: boolean };
  /** The dashboard compares, but this widget's numbers are not counted for the period before. */
  notCompared?: true;
  rows: SalesRow[];
  /** A line over time: the period in steps, each with its first day and the number's value. */
  points?: { bucket: "day" | "week" | "month"; values: Array<{ from: string; value: number | null }> };
};

/** A Sales cycle widget's period: its own range when it has one, else the dashboard's. */
async function salesWindow(ctx: BuiltinContext, params: Params): Promise<Window> {
  if (!params.range) return ctx.window;
  const { fiscalYearStartMonth } = await cached(ctx, "settings", () => getSettings(ctx.db));
  return dashboardWindow({ range: params.range }, ctx.now, fiscalYearStartMonth);
}

/** A window as the business days a person reads, both counted. */
const daysOf = (window: Window) => ({ from: window.from, to: addDays(window.to, -1) });

/** The funnel group whose first `startStep` falls in `window`: one read, shared by every widget that asks the same. */
const funnelFor = (ctx: BuiltinContext, window: Window, startStep: MainStep, drill?: string) =>
  cached(
    ctx,
    `salesFunnel:${window.from}:${window.to}:${startStep}:${ctx.ownerId ?? ""}:${ctx.leadSource ?? ""}:${ctx.compare ? 1 : 0}:${drill ?? ""}`,
    () =>
      salesFunnel(
        ctx.db,
        { ...instantsOf(window), startStep, ownerId: ctx.ownerId, leadSource: ctx.leadSource, compare: ctx.compare && !drill, drill },
        ctx.now,
      ),
  );

const statsFor = (ctx: BuiltinContext, window: Window, drill?: string) =>
  cached(ctx, `meetingStats:${window.from}:${window.to}:${ctx.ownerId ?? ""}:${ctx.leadSource ?? ""}:${drill ?? ""}`, () =>
    meetingStats(ctx.db, { ...instantsOf(window), ownerId: ctx.ownerId, leadSource: ctx.leadSource, drill }, ctx.now),
  );

/** The group a Funnel builtin counts: the widget's own start step, else its default. */
const startOf = (id: SalesBuiltinId, params: Params): MainStep => params.startStep ?? salesStart(id);

const shareOf = (count: number, total: number) => (total > 0 ? count / total : null);

const breakdown = (number: string, by: "reason" | "stage", list: Array<{ value: string; count: number }>): SalesRow[] =>
  list.map((b) => ({ key: `${number}:${by}:${b.value}`, value: b.count, drill: `${number}:${by}:${b.value}` }));

function funnelRows(id: "sales_funnel" | "route_steps" | "ways_out", f: SalesFunnel): SalesRow[] {
  if (id === "sales_funnel") {
    return f.steps.map((s) => ({
      key: s.step,
      value: s.count,
      drill: `step:${s.step}`,
      conversion: s.conversion,
      ...(f.compare ? { previous: s.previous ?? null } : {}),
    }));
  }
  if (id === "route_steps") {
    return f.routeSteps.map((s) => ({ key: s.step, value: s.count, drill: `route:${s.step}`, share: s.shareOfOpportunities }));
  }
  const out = f.waysOut;
  return [
    { key: "dropped_out", value: out.droppedOut.count, drill: "dropped_out" },
    ...breakdown("dropped_out", "reason", out.droppedOut.byReason),
    ...breakdown("dropped_out", "stage", out.droppedOut.byStage),
    { key: "nurtured", value: out.nurtured.count, drill: "nurtured" },
    ...breakdown("nurtured", "stage", out.nurtured.byStage),
    { key: "lost", value: out.lost.count, drill: "lost" },
    ...breakdown("lost", "reason", out.lost.byReason),
    ...breakdown("lost", "stage", out.lost.byStage),
    { key: "without_discovery", value: out.withoutDiscovery.count, drill: "without_discovery" },
  ];
}

function meetingRows(stats: MeetingStats): SalesRow[] {
  const p = stats.inThePeriod;
  const count = (key: string, value: number): SalesRow => ({ key, value, drill: key });
  return [
    count("outreach_attempts", p.outreachAttempts),
    count("conversations", p.conversations),
    count("booked", p.meetingsBooked),
    count("sat", p.sat),
    count("no_show", p.noShow),
    count("rescheduled", p.rescheduled),
    count("cancelled", p.cancelled),
    // Its list is the meetings that sat; what it divides by is said beside it.
    { key: "show_rate", value: p.showRate.rate, drill: "sat", of: { count: p.showRate.sat, total: p.showRate.of } },
    count("not_recorded", p.notRecorded),
  ];
}

const nowRows = (stats: MeetingStats): SalesRow[] =>
  (
    [
      ["yet_to_sit", stats.now.yetToSit],
      ["not_recorded", stats.now.notRecorded],
      ["no_show_not_rebooked", stats.now.noShowNotRebooked],
      ["rebook_overdue", stats.now.rebookOverdue],
    ] as const
  ).map(([key, value]) => ({ key, value, drill: `now:${key}` }));

/**
 * A line's steps: days for a week or two, weeks up to two months, else months,
 * each cut at the period's end. Midnights on the business clock, as the period's.
 */
function lineSteps(window: Window): { bucket: "day" | "week" | "month"; windows: Window[] } {
  const span = windowDays(window);
  const bucket = span <= 14 ? "day" : span <= 62 ? "week" : "month";
  const windows: Window[] = [];
  for (let from = window.from; from < window.to; ) {
    const [y, m] = from.split("-").map(Number) as [number, number];
    const next =
      bucket === "month" ? new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10) : addDays(from, bucket === "day" ? 1 : 7);
    const to = next < window.to ? next : window.to;
    windows.push({ from, to });
    from = to;
  }
  return { bucket, windows };
}

/**
 * One Sales cycle builtin, from the funnel read model: its numbers as rows,
 * compared with the period before where the dashboard asks (the funnel at the
 * same age, the meetings over the period before), and a line's steps. The
 * read model compares only the main steps and the meetings, so route steps,
 * ways out and Now numbers say they are not compared.
 */
async function loadSales(id: SalesBuiltinId, ctx: BuiltinContext, params: Params): Promise<SalesData> {
  const data = await salesData(id, ctx, params);
  return ctx.compare && !data.compare ? { ...data, notCompared: true } : data;
}

async function salesData(id: SalesBuiltinId, ctx: BuiltinContext, params: Params): Promise<SalesData> {
  const family = salesFamily(id);
  const viz = params.viz ?? family.viz[0]!;
  const startStep = family.kind === "funnel" ? startOf(id, params) : undefined;
  // A route steps widget's numbers are the pipelines' own steps, so its first is the run's first row.
  const number = viz === "number" || viz === "line" ? (params.number ?? salesNumbers(id, startStep)[0] ?? null) : null;
  // A Now number ignores the period; the dashboard's only keys the read it shares.
  const isNow = family.kind === "now";
  const window = isNow ? ctx.window : await salesWindow(ctx, params);
  const base = { builtin: id, kind: family.kind, viz, number, period: isNow ? null : daysOf(window), ...(startStep ? { startStep } : {}) };

  if (id === "meetings_now") return { ...base, rows: nowRows(await statsFor(ctx, window)) };
  if (id === "meeting_activity") {
    let rows = meetingRows(await statsFor(ctx, window));
    let compare: SalesData["compare"];
    if (ctx.compare) {
      const before = previousWindow(window);
      const [earlier, earlierData] = await Promise.all([statsFor(ctx, before), hasDataFrom(ctx.db, instantsOf(before).from)]);
      const was = new Map(meetingRows(earlier).map((r) => [r.key, r.value]));
      rows = rows.map((r) => ({ ...r, previous: earlierData ? (was.get(r.key) ?? null) : null }));
      compare = { previousPeriod: daysOf(before), earlierData };
    }
    let points: SalesData["points"];
    if (viz === "line") {
      // ponytail: one read per step (a quarter is three, a month five), and
      // each step reads the Now group again, the same every time; a bucketed
      // read model if a year by weeks is ever asked for.
      const steps = lineSteps(window);
      const values = await Promise.all(
        steps.windows.map(async (step) => ({
          from: step.from,
          value: meetingRows(await statsFor(ctx, step)).find((r) => r.key === number)?.value ?? null,
        })),
      );
      points = { bucket: steps.bucket, values };
    }
    return { ...base, rows, ...(compare ? { compare } : {}), ...(points ? { points } : {}) };
  }

  const f = await funnelFor(ctx, window, startStep!);
  if (id === "booked_to_sat") {
    const b = f.bookedToSat;
    const was = (step: string) => f.steps.find((s) => s.step === step)?.previous ?? null;
    const [satBefore, bookedBefore] = [was("discovery_sat"), was("discovery_booked")];
    const before = satBefore === null || bookedBefore === null ? null : shareOf(satBefore, bookedBefore);
    const row: SalesRow = {
      key: "booked_to_sat",
      value: b.rate,
      drill: "step:discovery_sat",
      of: { count: b.sat, total: b.booked },
      ...(f.compare ? { previous: before } : {}),
    };
    return { ...base, ...(f.compare ? { compare: f.compare } : {}), rows: [row] };
  }
  const rows = funnelRows(id, f);
  return {
    ...base,
    ...(base.number === null && (viz === "number" || viz === "line") ? { number: rows[0]?.key ?? null } : {}),
    ...(id === "sales_funnel" && f.compare ? { compare: f.compare } : {}),
    rows,
  };
}

/**
 * The rows behind one number of a Sales cycle widget, for its click-through:
 * the read model's own drill over the same period, group and filters (one step
 * of a line, by its first day, with `bucket`, whose days come back as `step`),
 * so the list has exactly as many rows as the number said.
 */
export async function salesDrill(
  widget: BuiltinWidget,
  ctx: BuiltinContext,
  key: string,
  bucket?: string,
): Promise<{ total: number; rows: DrillRow[]; step?: { from: string; to: string } }> {
  const id = widget.config.builtin as SalesBuiltinId;
  const family = salesFamily(id);
  const params = widget.config.params ?? {};
  let window = family.kind === "now" ? ctx.window : await salesWindow(ctx, params);
  if (bucket !== undefined) {
    const step = lineSteps(window).windows.find((w) => w.from === bucket);
    if (!step) throw new ReportError(`${bucket} is not a step of this line: open the dashboard again and click the point.`);
    window = step;
  }
  const { drill } = family.kind === "funnel" ? await funnelFor(ctx, window, startOf(id, params), key) : await statsFor(ctx, window, key);
  return { total: drill!.total, rows: drill!.rows, ...(bucket !== undefined ? { step: daysOf(window) } : {}) };
}

/** One of the weekly standup's numbers (`standup.ts`): small, the period's and the rep's, or now and the rep's. */
function standup(id: StandupBuiltinId) {
  const def: { title: string; line: string; live?: true } = STANDUP_BUILTINS[id];
  return {
    title: def.title,
    description: `Standup: ${def.line}`,
    w: 3 as const,
    // Each follows the countries but the coverage, the one live number, whose target is the team's or a rep's (Corwin).
    follows: def.live ? (["owner", "owners"] as const) : (["range", "owner", "owners", "country"] as const),
    ...(def.live ? { when: "live" as const } : {}),
    load: (ctx: BuiltinContext) => loadStandup(id, ctx),
  };
}
/** What the outreach led to, for the dashboard's dates, reps, lead sources and countries: the dates' touches read once a page. */
const outreachPipeline = (ctx: BuiltinContext, groupBy?: OutreachGroupBy) => {
  const [owners, sources, countries] = [ctx.ownerIds ?? [], ctx.leadSources ?? [], ctx.country ?? []];
  return cached(ctx, `outreachToPipeline:${ctx.window.from}:${ctx.window.to}:${owners.join(",")}:${sources.join(",")}:${countries.join(",")}:${groupBy ?? ""}`, () => {
    const withCountry = countries.length > 0;
    const reads = cached(ctx, `outreachReads:${ctx.window.from}:${ctx.window.to}:${withCountry}`, () => outreachReads(ctx.db, instants(ctx), ctx.now, withCountry));
    return outreachToPipeline(ctx.db, { ...instants(ctx), ownerIds: owners, leadSources: sources, country: countries, groupBy }, ctx.now, reads);
  });
};
// The outreach widgets take a few reps, a few lead sources and the countries; a campaign is only a call's.
const OUTREACH_FOLLOWS = ["range", "owner", "owners", "leadSource", "leadSources", "country"] as const;

/** What every Sales cycle number but a Now one follows. */
const SALES_FOLLOWS = ["range", "owner", "leadSource"] as const;

interface BuiltinDef {
  /** The card's title when it is added; people rename it. */
  title: string;
  /** What it is for, in the gallery. */
  description: string;
  /** Its width on today's page. */
  w: 3 | 4 | 6 | 8 | 12;
  follows: readonly Follow[];
  /** What it counts over when it does not follow the period: now ("live") or a period of its own. */
  when?: "live" | "own";
  /** Shown only while AI is on. */
  ai?: true;
  load(ctx: BuiltinContext, params: Params): Promise<{ builtin: BuiltinId } & Record<string, unknown>>;
}

/**
 * Every builtin, in the order today's page draws them. `satisfies` keeps each load's own result type.
 *
 * Every one that counts opportunities follows the pipeline filter (REP-03). The rest keep
 * the "Not filtered by pipeline" hint because what they count has no pipeline: the targets
 * (team_attainment, team_target, rep_targets, pipeline_coverage and team_insights' coverage) are
 * the team's across every pipeline; calls, touches and meetings (top_of_funnel, connect_rate,
 * meetings_now and the outreach builtins) happen before any opportunity; and the Sales cycle
 * funnel (sales_funnel, route_steps, ways_out, booked_to_sat, meeting_activity) follows a company
 * from its first outreach, before it has a pipeline.
 */
export const BUILTINS = {
  closed_revenue: {
    title: "Closed revenue",
    description: "What was won in the period, with its months as a line.",
    w: 3,
    follows: ["range", "pipeline"],
    load: async (ctx: BuiltinContext) => ({
      builtin: "closed_revenue" as const,
      kpis: await kpis(ctx),
      forecast: await forecast(ctx),
      window: ctx.window,
    }),
  },
  win_rate: {
    title: "Win rate",
    description: "Won against lost in the period.",
    w: 3,
    follows: ["range", "pipeline"],
    load: async (ctx: BuiltinContext) => ({ builtin: "win_rate" as const, kpis: await kpis(ctx) }),
  },
  avg_deal_size: {
    title: "Average deal size",
    description: "Of the deals won in the period.",
    w: 3,
    follows: ["range", "pipeline"],
    load: async (ctx: BuiltinContext) => ({ builtin: "avg_deal_size" as const, kpis: await kpis(ctx) }),
  },
  team_attainment: {
    title: "Team attainment",
    description: "The team's target for this month, quarter or year, and how much of it is closed.",
    w: 3,
    follows: [],
    when: "own",
    load: async (ctx: BuiltinContext, params: Params) => ({
      builtin: "team_attainment" as const,
      targets: await targets(ctx, params),
    }),
  },
  open_pipeline: {
    title: "Open pipeline",
    description: "Everything still in play on one pipeline.",
    w: 4,
    follows: ["pipeline"],
    when: "live",
    load: async (ctx: BuiltinContext, params: Params) => ({ builtin: "open_pipeline" as const, ...(await byStage(ctx, params)) }),
  },
  weighted_pipeline: {
    title: "Weighted pipeline",
    description: "The open pipeline after each stage's probability.",
    w: 4,
    follows: ["pipeline"],
    when: "live",
    load: async (ctx: BuiltinContext, params: Params) => ({
      builtin: "weighted_pipeline" as const,
      ...(await byStage(ctx, params)),
    }),
  },
  claude_pipeline: {
    title: "AI pipeline",
    description: "The open pipeline as the AI weighs it.",
    w: 4,
    follows: ["pipeline"],
    when: "live",
    ai: true,
    load: async (ctx: BuiltinContext, params: Params) => ({
      builtin: "claude_pipeline" as const,
      comparison: await comparison(ctx, params),
    }),
  },
  top_of_funnel: {
    title: "Activity in the period",
    description: "Calls made, connected, meetings booked and held, and opportunities created, against the period before.",
    w: 6,
    follows: ["range", "owner", "leadSource"],
    load: async (ctx: BuiltinContext) => ({
      builtin: "top_of_funnel" as const,
      funnel: activityOnly(await funnel(ctx)),
      trend: await cached(ctx, "leadsTrend:12", () => leadsTrend(ctx.db, 12)),
      days: windowDays(ctx.window),
    }),
  },
  connect_rate: {
    title: "Connect rate",
    description:
      "Outreach calls answered, a conversation (by its outcome, or connected_call_seconds of talk), out of the outreach calls made in the period: Reports' Calls tab's figure.",
    w: 3,
    // The countries too, as the standup numbers beside it in the Weekly standup (Corwin).
    follows: ["range", "owner", "owners", "country"],
    // Bastian: off the Overview, "but I should be able to use it as a reporting tool".
    load: async (ctx: BuiltinContext) => {
      const calls = (window: Window) =>
        cached(ctx, `outboundCalls:${window.from}:${window.to}:${(ctx.ownerIds ?? []).join(",")}:${(ctx.country ?? []).join(",")}`, () =>
          outboundCalls(ctx.db, { ...instantsOf(window), ownerId: ctx.ownerIds, country: ctx.country }),
        );
      return {
        builtin: "connect_rate" as const,
        calls: await calls(ctx.window),
        // What a conversation is here, for the card to say and an admin to change (Anselm).
        seconds: (await cached(ctx, "settings", () => getSettings(ctx.db))).connectedCallSeconds,
        ...(ctx.compare ? { previous: await calls(previousWindow(ctx.window)) } : {}),
      };
    },
  },
  pipeline_by_stage: {
    title: "Pipeline by stage",
    description: "Open value in each stage, against what it is worth after each stage's probability.",
    w: 6,
    follows: ["pipeline"],
    when: "live",
    load: async (ctx: BuiltinContext, params: Params) => ({
      builtin: "pipeline_by_stage" as const,
      ...(await byStage(ctx, params)),
    }),
  },
  weighted_two_ways: {
    title: "Weighted two ways",
    description: "The open pipeline weighted by stage and by the AI, side by side.",
    w: 12,
    follows: ["pipeline"],
    when: "live",
    ai: true,
    load: async (ctx: BuiltinContext, params: Params) => ({
      builtin: "weighted_two_ways" as const,
      comparison: await comparison(ctx, params),
    }),
  },
  revenue_forecast: {
    title: "Revenue forecast",
    description: "Each month's forecast against what closed, three months either side of this one.",
    w: 12,
    follows: ["pipeline"],
    when: "own",
    load: async (ctx: BuiltinContext) => ({
      builtin: "revenue_forecast" as const,
      forecast: await forecast(ctx),
      ai: aiOn(),
    }),
  },
  team_target: {
    title: "Team target",
    description: "The team's target progress for the month, quarter or year.",
    w: 4,
    follows: [],
    when: "own",
    load: async (ctx: BuiltinContext, params: Params) => ({ builtin: "team_target" as const, targets: await targets(ctx, params) }),
  },
  rep_targets: {
    title: "Representative targets",
    description: "Every rep's target, furthest behind first; the owner filter narrows it to one person.",
    w: 8,
    follows: ["owner"],
    when: "own",
    load: async (ctx: BuiltinContext, params: Params) => {
      const all = await targets(ctx, params);
      return {
        builtin: "rep_targets" as const,
        targets: ctx.ownerId ? { ...all, reps: all.reps.filter((r) => r.ownerId === ctx.ownerId) } : all,
      };
    },
  },
  team_insights: {
    title: "Team insights",
    description: "Whether the team will make its target, reps short of pipeline, and the AI's read of the team.",
    w: 4,
    // The period is the AI accuracy's. Its "largest funnel constraint" read the
    // activity panel's conversions, which compare different groups (Bastian's
    // PRD, section 8 item 3), so it went, and with it the owner and
    // lead source it followed.
    follows: ["range"],
    load: async (ctx: BuiltinContext) => {
      const ai = aiOn();
      const settings = await cached(ctx, "settings", () => getSettings(ctx.db));
      return {
        builtin: "team_insights" as const,
        ai,
        bands: coverageBands(settings.coverageBands),
        targets: await targets(ctx, {}),
        narrative: ai ? await latestTeamNarrative(ctx.db) : null,
        accuracy: ai ? await predictionAccuracy(ctx.db, instants(ctx)) : null,
        days: windowDays(ctx.window),
      };
    },
  },
  riskiest_deals: {
    title: "Riskiest deals",
    description: "The open deals the AI rates least likely to close.",
    w: 8,
    follows: ["pipeline"],
    when: "live",
    ai: true,
    load: async (ctx: BuiltinContext, params: Params) => ({
      builtin: "riskiest_deals" as const,
      risky: await riskiestDeals(ctx.db, { limit: params.limit ?? 8, pipeline: ctx.pipeline }),
    }),
  },
  pipeline_conversion: {
    title: "Pipeline conversion",
    description: "One pipeline's stages in order: what sits in each now, and how many entered in the period.",
    w: 12,
    follows: ["pipeline", "range"],
    load: async (ctx: BuiltinContext, params: Params) => {
      const pipeline = await pipelineOf(ctx, params);
      // "Entered" counts within the dashboard's period, midnight to midnight
      // on the business clock; the counts and values are live, as on Reports.
      const days = windowDays(ctx.window);
      return {
        builtin: "pipeline_conversion" as const,
        pipeline,
        stages: pipeline ? await funnelForPipeline(ctx.db, pipeline.slug, days, instants(ctx)) : [],
        days,
      };
    },
  },
  sales_funnel: {
    title: "Sales funnel",
    description:
      "Funnel: the companies first reached out to in the period (or first at the step the widget starts at), how far each has got by today, and the conversion between steps.",
    w: 8,
    follows: SALES_FOLLOWS,
    load: (ctx: BuiltinContext, params: Params) => loadSales("sales_funnel", ctx, params),
  },
  route_steps: {
    title: "Route steps",
    description: "Funnel: each of the pipelines' own milestone steps off the main funnel, with its share of the opportunities.",
    w: 6,
    follows: SALES_FOLLOWS,
    load: (ctx: BuiltinContext, params: Params) => loadSales("route_steps", ctx, params),
  },
  ways_out: {
    title: "Ways out",
    description:
      "Funnel: the companies that dropped out, were nurtured or were lost, by reason and by the stage reached, and the opportunities that had no meeting before them.",
    w: 4,
    follows: SALES_FOLLOWS,
    load: (ctx: BuiltinContext, params: Params) => loadSales("ways_out", ctx, params),
  },
  booked_to_sat: {
    title: "Booked-to-held rate",
    description: "Funnel: of the companies whose first meeting was booked in the period, the share that has held it.",
    w: 3,
    follows: SALES_FOLLOWS,
    load: (ctx: BuiltinContext, params: Params) => loadSales("booked_to_sat", ctx, params),
  },
  meeting_activity: {
    title: "Meetings and outreach",
    description:
      "In the period: outreach attempts, conversations, meetings booked, held, no-shows, reschedules and cancellations, and the show rate.",
    w: 6,
    follows: SALES_FOLLOWS,
    load: (ctx: BuiltinContext, params: Params) => loadSales("meeting_activity", ctx, params),
  },
  meetings_now: {
    title: "Booked, not yet sat",
    description: "Now: booked companies yet to sit, not recorded, no-show not rebooked and rebook overdue.",
    w: 6,
    follows: ["owner", "leadSource"],
    when: "live",
    load: (ctx: BuiltinContext, params: Params) => loadSales("meetings_now", ctx, params),
  },
  pipeline_coverage: standup("pipeline_coverage"),
  outreach_to_pipeline: {
    title: "Outreach to pipeline",
    description:
      "Touches, people reached, connected, meetings booked and held, and the opportunities created within 30 days of a touch, with their pipeline and won value.",
    w: 12,
    follows: OUTREACH_FOLLOWS,
    load: async (ctx: BuiltinContext) => ({ builtin: "outreach_to_pipeline" as const, outreach: await outreachPipeline(ctx) }),
  },
  outreach_funnel: {
    title: "Outreach funnel",
    description: "The same numbers as a funnel from first touch to won, with the rate from each step to the next.",
    w: 6,
    follows: OUTREACH_FOLLOWS,
    load: async (ctx: BuiltinContext) => ({ builtin: "outreach_funnel" as const, outreach: await outreachPipeline(ctx) }),
  },
  outreach_by_rep: {
    title: "Outreach to pipeline by rep",
    description: "Outreach to pipeline as a table, one row per rep, to compare them.",
    w: 12,
    follows: OUTREACH_FOLLOWS,
    load: async (ctx: BuiltinContext) => ({ builtin: "outreach_by_rep" as const, outreach: await outreachPipeline(ctx, "rep") }),
  },
  outreach_by_source: {
    title: "Outreach to pipeline by lead source",
    description: "Outreach to pipeline as a table, one row per lead source, to compare them.",
    w: 12,
    follows: OUTREACH_FOLLOWS,
    load: async (ctx: BuiltinContext) => ({ builtin: "outreach_by_source" as const, outreach: await outreachPipeline(ctx, "leadSource") }),
  },
} satisfies Record<BuiltinId, BuiltinDef>;

export type BuiltinData = Awaited<ReturnType<(typeof BUILTINS)[BuiltinId]["load"]>>;

/** The builtins this instance offers: the AI ones only while AI is on. */
export function availableBuiltins(): BuiltinId[] {
  const ai = aiOn();
  return (Object.keys(BUILTINS) as BuiltinId[]).filter((id) => ai || !("ai" in BUILTINS[id]));
}

export function isAiBuiltin(id: BuiltinId): boolean {
  return "ai" in BUILTINS[id];
}

export async function loadBuiltin(widget: BuiltinWidget, ctx: BuiltinContext): Promise<BuiltinData> {
  const def = BUILTINS[widget.config.builtin] as BuiltinDef;
  return (await def.load(ctx, widget.config.params ?? {})) as BuiltinData;
}

/**
 * A ready-made panel given a name of its own, which it does not draw (it
 * draws its fixed heading), so the page shows the name above it. A Sales
 * cycle panel, a standup number and the connect rate draw the widget's own
 * title already. The dashboards and the Overview ask the same (Corwin:
 * a ready-made card renamed on the Overview showed nothing of it).
 */
export function builtinRenamed(widget: { kind: string; title: string; config?: unknown }): boolean {
  if (widget.kind !== "builtin") return false;
  const id = (widget.config as { builtin: BuiltinId }).builtin;
  return !isSalesBuiltin(id) && !isStandupBuiltin(id) && id !== "connect_rate" && widget.title !== BUILTINS[id].title;
}
