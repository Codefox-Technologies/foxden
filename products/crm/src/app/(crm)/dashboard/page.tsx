import { asc, isNotNull } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { db } from "@/db/client";
import { businessTimeZone, features } from "@/config/env";
import { businessDateString, businessMonth } from "@/common/business-days";
import { PERIOD_PRESETS, type PeriodPreset } from "@/modules/reporting/report-query";
import { businessPresetRange, businessPresetWhole } from "../overview-window";
import { defaultPipeline } from "@/modules/pipelines/service";
import { companies, users } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { aiReady } from "@/modules/llm/client";
import { latestTeamNarrative } from "@/modules/insights/service";
import { leadSourceLabel } from "@/modules/leads/constants";
import { renameLead } from "@/modules/leads/noun";
import { coverageBands, getSettings } from "@/modules/settings/registry";
import { CoverageBandsSetting } from "../card-setting";
import { picklistLooks } from "@/modules/settings/picklists";
import {
  forecastByMonth,
  leadsTrend,
  pipelineByStage,
  pipelineForecastComparison,
  predictionAccuracy,
  revenueKpis,
  riskiestDeals,
  targetProgress,
  topOfFunnel,
} from "@/modules/reporting/service";
import { CalendarRange, CircleDot, Trophy } from "lucide-react";
import { cx } from "@/components/ui";
import { ListFilterBar } from "@/components/list-filter-bar";
import { PeriodPicker } from "@/components/period-picker";
import { FilterMenu } from "@brand/react/Filter";
import Link from "next/link";
import { redirect } from "next/navigation";
import { defaultDashboardFor, dashboardDefaults } from "@/modules/dashboards/service";
import { chartCurrency } from "./forecast";
import { PipelineByStagePanel } from "./panels/pipeline-by-stage";
import { RepTargetsPanel } from "./panels/rep-targets";
import { RevenueForecastPanel } from "./panels/revenue-forecast";
import { RiskiestDealsPanel } from "./panels/riskiest-deals";
import { TeamInsightsPanel } from "./panels/team-insights";
import { TeamTargetPanel } from "./panels/team-target";
import {
  AvgDealSizePanel,
  ClaudePipelinePanel,
  ClosedRevenuePanel,
  OpenPipelinePanel,
  TeamAttainmentPanel,
  WeightedPipelinePanel,
  WinRatePanel,
} from "./panels/tiles";
import { TopOfFunnelPanel } from "./panels/top-of-funnel";
import { WeightedTwoWaysPanel } from "./panels/weighted-two-ways";
import { DefaultDashboardMenu } from "./default-menu";
import { EditCopyButton } from "./switcher";
import { DashboardSwitcherSlot } from "./switcher-slot";
import { ChartTips, Clock, MetricStrip, datesLabel } from "./viz";
import { dateLocale } from "@/common/date-format";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

export const dynamic = "force-dynamic";
export const metadata = { title: "Sales performance" };

/** The page's period, any period menu's (REP-14); its pills are the last 30, 90 and 365 days it always offered. */
const DEFAULT_PERIOD: PeriodPreset = "last_90_days";
const PILLS = ["last_30_days", "last_90_days", "last_365_days"];
const TARGET_PERIODS = ["month", "quarter", "year"] as const;
const RISK_ROWS = 8;
type TargetPeriod = (typeof TARGET_PERIODS)[number];

const titleCase = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/**
 * The built-in dashboard: this page loads the reporting results, draws the
 * filter bar and the grid, and each panel in the grid is a component in
 * ./panels that takes those results as props.
 */
export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  // The dashboard is pipeline and revenue reporting; only five of its panels
  // are Claude's. With `insights` off the route used to 404 outright, so an
  // instance that wanted a CRM without the AI tiles had no way to say so — and
  // with no predictions being written those panels would render zeros anyway.
  // No model to ask (no Admin gateway, no key of its own) is the same case
  // reached without anybody saying so: nothing can write a prediction, and the
  // panels promised ones that never came.
  // Connected is not enough either: a fresh Admin with no key answers 503, so
  // the panels wait until its gateway would serve the `fast` tier they run on.
  const [aiOn, params] = await Promise.all([features.module("insights") ? aiReady("fast") : false, searchParams]);
  const ai = features.module("insights") && aiOn;
  const viewer = { id: user.id, role: user.role };
  // A chosen default opens instead, unless the built-in was asked for by name
  // (?view=overview). A failure here costs the choice, never the page: the
  // built-in is the one dashboard that always opens.
  let opening: string | null = null;
  let defaults: { mine: string | null; everyone: string } = { mine: null, everyone: "" };
  try {
    defaults = await dashboardDefaults(db, viewer);
    opening = await defaultDashboardFor(db, viewer, textParam(params.view), defaults);
  } catch (err) {
    console.error("[dashboards] the default dashboard could not be read", err);
  }
  if (opening) redirect(`/dashboard/${opening}`);
  // A link from earlier names the days: ?period=30.
  const asked = textParam(params.period);
  const period = PERIOD_PRESETS.find((p) => p === (asked && /^\d+$/.test(asked) ? `last_${asked}_days` : asked)) ?? DEFAULT_PERIOD;
  const targetPeriod: TargetPeriod = TARGET_PERIODS.includes(params.targetPeriod as never)
    ? (params.targetPeriod as TargetPeriod)
    : "month";
  const rep = textParam(params.rep);
  // The funnel's "where did they come from" filter is the sales lead source
  // (Bastian's PRD, section 8 item 16), from the workspace's list. It
  // was the intake channel (how a lead reached the CRM, not where it came
  // from), which stays on Reports → Leads, as Channel.
  const leadSource = textParam(params.leadSource);
  const vertical = textParam(params.vertical);
  const currencyParam = textParam(params.currency);

  const now = new Date();
  const settings = await getSettings(db);
  // The period's first business midnight, to now or to its end once that has passed.
  const { from, to } = businessPresetRange(period, now, settings.fiscalYearStartMonth);
  // How many days the panels say they count: N for the last N days, else the whole period's.
  const whole = businessPresetWhole(period, now, settings.fiscalYearStartMonth);
  const days = Number(/^last_(\d+)_days$/.exec(period)?.[1] ?? Math.round((whole.to.getTime() - whole.from.getTime()) / 86_400_000));
  const td = await getTranslations("dashboards");
  // The tile says "last N days" itself; any other period by its name.
  const periodLabel = /^last_\d+_days$/.test(period) ? undefined : td(`ranges.${period}`);
  // The months and the target period are the business calendar's, which is
  // what the figures inside them are counted on; see `businessMonth`.
  const forecastFrom = new Date(`${businessMonth(now, -3)}-01T00:00:00Z`);
  const forecastTo = new Date(`${businessMonth(now, 3)}-01T00:00:00Z`);
  // Today: a day inside the current target period whatever the financial year,
  // which `targetProgress` snaps the window to.
  const periodStart = businessDateString(now);

  // The instance's own pipeline, not our seed's slug: on an installation that
  // named its own, the by-stage panel and the two pipeline tiles were reading
  // an empty result while /reports, which loops every pipeline, showed the
  // same deals.
  const instancePipeline = await defaultPipeline(db);
  const pipelineSlug = instancePipeline?.slug ?? "";
  const { leadSources, leadNoun, coverageBands: bandsText } = settings;
  // The names an admin gave the options on Settings, Picklists (Corwin).
  const looks = await picklistLooks(db);
  const tl = await getTranslations("leads");

  const [reps, verticals, pipeline, kpis, funnel, forecast, targets, comparison, risky, accuracy, narrative, trend] =
    await Promise.all([
      db.select({ id: users.id, name: users.name }).from(users).orderBy(asc(users.name)),
      db
        .selectDistinct({ vertical: companies.vertical })
        .from(companies)
        .where(isNotNull(companies.vertical))
        .orderBy(asc(companies.vertical)),
      pipelineByStage(db, pipelineSlug),
      revenueKpis(db, { from, to }),
      topOfFunnel(db, { from, to, ownerId: rep, leadSource, vertical }),
      forecastByMonth(db, { from: forecastFrom, to: forecastTo }),
      targetProgress(db, { period: targetPeriod, periodStart }),
      pipelineForecastComparison(db, pipelineSlug),
      ai ? riskiestDeals(db, { limit: RISK_ROWS }) : [],
      ai ? predictionAccuracy(db, { from, to }) : null,
      ai ? latestTeamNarrative(db) : null,
      leadsTrend(db, 12),
    ]);

  // The chart's currency, which the Chart currency facet offers to change. The
  // two panels drawn in it make the same choice from the same rows.
  const { currencies, hero: heroCurrency } = chartCurrency(forecast, currencyParam);

  const repFilterLabel = rep ? (reps.find((r) => r.id === rep)?.name ?? "Selected rep") : "Team";

  // Every filter the page is carrying, so a chip can link to the same URL minus
  // its own. `hrefWith` drops the empty ones. Only the always-set facets
  // (period, target period, currency) get a chip here: the Filter menu draws
  // its own removable token for rep, lead source and vertical.
  const filterParams = {
    period: period === DEFAULT_PERIOD ? "" : period,
    targetPeriod: targetPeriod === "month" ? "" : targetPeriod,
    rep: rep ?? "",
    leadSource: leadSource ?? "",
    vertical: vertical ?? "",
    currency: currencyParam ?? "",
  };
  const dashboardHref = (over: Record<string, string>) =>
    // With the view named, so removing the last chip stays here rather than opening a default.
    hrefWith("/dashboard", { view: "overview", ...filterParams, ...over });
  const activeFilters = [
    targetPeriod !== "month" ? { key: "targetPeriod" as const, label: `${titleCase(targetPeriod)} target` } : null,
    currencyParam && heroCurrency ? { key: "currency" as const, label: `Chart in ${heroCurrency}` } : null,
  ].flatMap((f) => (f ? [f] : []));

  // Which clock each card reads, as Reports says it: these dates, or now.
  const dates = datesLabel({ from, to }, now);
  const inDates = <Clock>{dates}</Clock>;
  const live = <Clock now>Now</Clock>;
  const dateLine = new Intl.DateTimeFormat(dateLocale(), {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: businessTimeZone(),
  }).format(now);

  return (
    <ChartTips className="mx-auto w-full max-w-[1360px] space-y-5">
      <HeadBand composition="overview">
        <PageHeader
          title="Sales performance"
          description={
            <>
              {dateLine} · Pipeline, revenue and targets
            </>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <DashboardSwitcherSlot current={null} viewer={viewer} />
              <DefaultDashboardMenu
                dashboardId={null}
                items={[
                  ...(defaults.mine ? (["clearMine"] as const) : []),
                  ...(defaults.everyone && user.role === "admin" ? (["clearEveryone"] as const) : []),
                ]}
              />
              <EditCopyButton />
            </div>
          }
        />
      </HeadBand>

      {/* The dates as Reports picks them, then the rest in one Filter menu,
          submitted the moment a chip changes (so no Apply button). One button
          in place of a row of pills wraps on a 390px screen whatever the
          facet count. */}
      <div className="flex flex-wrap items-start gap-2">
        <PeriodPicker
          label="Period"
          moreLabel={td("moreRanges")}
          value={period}
          options={PERIOD_PRESETS.map((p) => ({ value: p, label: td(`ranges.${p}`), href: dashboardHref({ period: p === DEFAULT_PERIOD ? "" : p }) }))}
          pills={PILLS}
        />
        <ListFilterBar
          className="min-w-0"
          summary={
            activeFilters.length > 0 ? (
              <span className="flex flex-wrap items-center gap-1.5">
                {activeFilters.map((f) => (
                  <Link
                    key={f.key}
                    href={dashboardHref({ [f.key]: "" })}
                    scroll={false}
                    className="fx-press inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-xs text-foreground/80 hover:border-accent-300 hover:text-accent-700"
                  >
                    {f.label}
                    <span aria-hidden>×</span>
                    <span className="sr-only">, remove this filter</span>
                  </Link>
                ))}
                <Link
                  href={hrefWith("/dashboard", { view: "overview", period: filterParams.period })}
                  scroll={false}
                  className="text-xs font-medium text-accent-700 hover:text-accent-800"
                >
                  Clear all
                </Link>
              </span>
            ) : null
          }
        >
          {/* The period travels with the menu's own submit. */}
          {filterParams.period ? <input type="hidden" name="period" value={filterParams.period} /> : null}
          <FilterMenu
            submitOnChange
            clearLabel="Clear all"
            defaultValue={{
              targetPeriod,
              rep: rep ?? "",
              leadSource: leadSource ?? "",
              vertical: vertical ?? "",
              currency: heroCurrency ?? "",
            }}
            facets={[
              {
                name: "targetPeriod",
                label: "Target period",
                anyLabel: null,
                options: TARGET_PERIODS.map((p) => ({ value: p, label: `${titleCase(p)} target` })),
              },
              {
                name: "rep",
                label: "Funnel rep",
                anyLabel: "Whole team (funnel)",
                options: reps.map((r) => ({ value: r.id, label: r.name, avatar: true })),
              },
              {
                name: "leadSource",
                label: renameLead("Funnel lead source", leadNoun),
                anyLabel: renameLead("All lead sources (funnel)", leadNoun),
                options: leadSources.map((s) => ({ value: s, label: leadSourceLabel(s, leadSources, tl, looks) ?? s })),
              },
              ...(verticals.length > 0
                ? [
                    {
                      name: "vertical",
                      label: "Funnel vertical",
                      anyLabel: "All verticals (funnel)",
                      options: verticals.flatMap((v) => (v.vertical ? [v.vertical] : [])),
                    },
                  ]
                : []),
              // One-currency instances get no facet: there is nothing to choose.
              ...(currencies.length > 1
                ? [
                    {
                      name: "currency",
                      label: "Chart currency",
                      anyLabel: null,
                      options: currencies.map((c) => ({ value: c, label: `Chart in ${c}` })),
                    },
                  ]
                : []),
            ]}
          />
        </ListFilterBar>
      </div>
      <p className="-mt-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <CalendarRange size={14} aria-hidden className="shrink-0" />
        <strong className="font-medium text-foreground">{dates}</strong>
        <span>· Targets: this {targetPeriod} · Funnel: {repFilterLabel === "Team" ? "whole team" : repFilterLabel}</span>
      </p>

      {/* What closed in the dates and how the team is tracking, then what is
          still open now. Each figure carries its own shape: the number is the
          fact, the line under it is how we got here. */}
      <MetricStrip icon={Trophy} title="Closed in these dates" aside={inDates} count={4}>
        <ClosedRevenuePanel kpis={kpis} forecast={forecast} currency={currencyParam} from={from} to={to} period={days} periodLabel={periodLabel} />
        <WinRatePanel kpis={kpis} />
        <AvgDealSizePanel kpis={kpis} />
        <TeamAttainmentPanel targets={targets} />
      </MetricStrip>
      {/* With the AI figure gone the strip is two wide, not two and a hole. */}
      <MetricStrip icon={CircleDot} title="Open pipeline" aside={live} count={ai ? 3 : 2}>
        <OpenPipelinePanel pipeline={pipeline} />
        <WeightedPipelinePanel pipeline={pipeline} />
        {ai ? <ClaudePipelinePanel comparison={comparison} /> : null}
      </MetricStrip>

      {/* The funnel beside pipeline by stage.
          `grid-cols-1` is not decoration. Without a base column template the
          implicit track is `auto`, which is sized to the item's MIN-CONTENT —
          and these cards hold a table with a 680px floor. That is how a 420px
          phone rendered a 740px-wide page. `grid-cols-1` is
          `repeat(1, minmax(0,1fr))`, so the track may shrink and the table
          scrolls inside its own box, as it was always meant to. It is a no-op
          at `lg`, where `lg:grid-cols-N` already zeroes the minimum. Every grid
          below carries it for the same reason, including the ones whose table
          is empty today. */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <TopOfFunnelPanel funnel={funnel} trend={trend} repLabel={repFilterLabel} period={days} clock={inDates} />
        <PipelineByStagePanel pipeline={pipeline} pipelineName={instancePipeline?.name ?? null} clock={live} />
      </div>

      {/* The two weightings against the same open pipeline. Only worth a
          panel while the AI is scoring: without it the second bar is the
          weighted figure above, drawn again. */}
      {ai ? <WeightedTwoWaysPanel comparison={comparison} clock={live} /> : null}

      {/* Monthly forecast vs actual, three months back and three ahead. */}
      <RevenueForecastPanel forecast={forecast} currency={currencyParam} ai={ai} />

      {/* Target progress + rep comparison, each on its target period. */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-3">
        <TeamTargetPanel targets={targets} />
        <RepTargetsPanel targets={targets} page={Number(params.repPage)} pagerPath="/dashboard" className="lg:col-span-2" />
      </div>

      {/* AI insights (brief §12, §13, §26). With the module off the risk
          table is not rendered, so the row is one card wide rather than a
          third of a row beside a two-thirds hole. */}
      <div className={cx("grid grid-cols-1 items-start gap-6", ai && "lg:grid-cols-3")}>
        <TeamInsightsPanel
          ai={ai}
          narrative={narrative}
          accuracy={accuracy}
          targets={targets}
          period={days}
          repHref={(ownerId) => dashboardHref({ rep: ownerId })}
          bands={coverageBands(bandsText)}
          bandsEdit={<CoverageBandsSetting bands={coverageBands(bandsText)} />}
        />
        {ai ? <RiskiestDealsPanel risky={risky} className="lg:col-span-2" clock={live} /> : null}
      </div>
    </ChartTips>
  );
}
