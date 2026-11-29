import type { ReactNode } from "react";
import Link from "next/link";
import { Alert } from "@brand/react/Notice";
import { getTranslations } from "next-intl/server";
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckSquare,
  Handshake,
  Hash,
  Inbox,
  Phone,
  StickyNote,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { formatCentimes } from "@/common/money";
import { businessWallClock } from "@/common/business-days";
import type { VizFamily } from "@/common/tones";
import type { RunContext, WidgetOutput } from "@/modules/dashboards/widgets";
import { percentChange, runWidget } from "@/modules/dashboards/widgets";
import type { UnparsedWidget, Widget } from "@/modules/dashboards/spec";
import type { ReportResult, ReportValue } from "@/modules/reporting/report-query";
import { FluidColumns, FluidTrend } from "@brand/react/FluidCharts";
import { Table, Td, Th } from "@/components/ui";
import { moneyLine } from "./panels/format";
import { PipelineByStagePanel } from "./panels/pipeline-by-stage";
import { OutreachFunnelPanel, OutreachPipelinePanel, OutreachTablePanel } from "./panels/outreach-pipeline";
import { PipelineConversionPanel } from "./panels/pipeline-conversion";
import { RepTargetsPanel } from "./panels/rep-targets";
import { RevenueForecastPanel } from "./panels/revenue-forecast";
import { RiskiestDealsPanel } from "./panels/riskiest-deals";
import { SalesCyclePanel, stepLabel } from "./panels/sales-cycle";
import { StandupPanel } from "./panels/standup";
import { TeamInsightsPanel } from "./panels/team-insights";
import { TeamTargetPanel } from "./panels/team-target";
import {
  AvgDealSizePanel,
  ClaudePipelinePanel,
  ClosedRevenuePanel,
  ConnectRatePanel,
  OpenPipelinePanel,
  TeamAttainmentPanel,
  WeightedPipelinePanel,
  WinRatePanel,
} from "./panels/tiles";
import { TopOfFunnelPanel } from "./panels/top-of-funnel";
import { WeightedTwoWaysPanel } from "./panels/weighted-two-ways";
import { ConversationLengthSetting, CoverageBandsSetting, OutreachCreditSetting } from "../card-setting";
import { Aside, Donut, Metric, MetricCard, OutLink, Panel, partColor, RecordLinks, StackedColumns, ValueBars } from "./viz";

/**
 * One widget's body as the grid draws it: a report in its chart, a builtin as
 * the built-in page's own panel, a note, or why it cannot be shown. Every body
 * carries its own title and the clock it reads in its head, the way the panels
 * always have, so the grid only adds, in edit mode, a toolbar.
 */

/** A query string where a filter may repeat: several reps, several lead sources (Bastian). */
function queryOf(values: Record<string, string | string[]>): URLSearchParams {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) for (const one of [value].flat()) search.append(key, one);
  return search;
}

/** Which number of a report to list the records of; see `reportRecordsSchema`. */
export type RecordsPick = { key?: string | null; other?: true; bucket?: string };

/**
 * One number's click-through: the records page for its widget, under the
 * dashboard's filters as the URL sent them. A step of a line keeps its number
 * too, since a Sales cycle line lists one number's rows for that step.
 */
export function recordsUrl(dashboardId: string, widgetId: string, filters: Record<string, string | string[]>, pick: RecordsPick): string {
  const search = queryOf({ widget: widgetId, ...filters });
  if (pick.bucket) search.set("bucket", pick.bucket);
  if (pick.other) search.set("other", "1");
  else if (pick.key === null) search.set("none", "1");
  else if (pick.key !== undefined) search.set("key", pick.key);
  return `/dashboard/${dashboardId}/records?${search.toString()}`;
}

/**
 * The dashboard itself, in edit mode or out of it, on the tab and under the
 * filters the URL holds: Edit dropped both, so "Remove this tab" pressed
 * straight after Edit removed the first tab, not the one being looked at
 * (QA).
 */
export function dashboardUrl(dashboardId: string, kept: Record<string, string | string[]>, edit = false): string {
  const search = queryOf(kept);
  if (edit) search.set("edit", "1");
  const query = search.toString();
  return `/dashboard/${dashboardId}${query ? `?${query}` : ""}`;
}

export interface BodyOptions {
  /** The click-through for one number; absent where the number is not a count of records. */
  recordsHref?: (pick: RecordsPick) => string;
  /** Whose numbers the owner filter shows, for the panels that name it. */
  ownerLabel?: string;
  /** The dashboard's period in words, for the panels that print it. */
  periodLabel?: string;
  /** The page the widget is on, and the rep page asked for, for the panels that page. */
  path?: string;
  repPage?: number;
  /** The chip in its head saying which clock it reads: the dashboard's dates, its own period, or now. */
  clock?: ReactNode;
}

/** A report's mark in its head: the kind of record it counts. */
const OBJECT_ICONS: Record<string, LucideIcon> = {
  lead: Inbox,
  contact: UserRound,
  company: Building2,
  deal: Handshake,
  task: CheckSquare,
  call: Phone,
  activity: Activity,
};

/** What a report counts, as a chart family: its marks wear that hue, the pipeline's indigo for anything else. */
const OBJECT_FAMILY: Record<string, VizFamily> = {
  lead: "leads",
  deal: "pipeline",
  call: "outreach",
};

const isCount = (output: Extract<WidgetOutput, { kind: "report" }>) =>
  !output.query.measure || output.query.measure.fn === "count";

/** A rate's figures are percentages (Bastian). */
const isRate = (output: { query: { measure?: unknown } }) => (output.query.measure as { fn?: string } | undefined)?.fn === "rate";

function formatValue(value: ReportValue, currency: string | undefined, rate = false): string {
  if (rate) return `${value.value.toLocaleString("en-GB")}%`;
  if (value.valueCentimes !== undefined && currency) return formatCentimes(value.valueCentimes, currency);
  return value.value.toLocaleString("en-GB");
}

function metricText(result: Extract<ReportResult, { kind: "metric" }>, rate = false): string {
  if (result.money && result.value === null) return moneyLine(result.money);
  if (result.value === null) return "—";
  if (rate) return `${result.value.toLocaleString("en-GB")}%`;
  if (result.currency) return formatCentimes(String(Math.round(result.value * 100)), result.currency);
  return result.value.toLocaleString("en-GB");
}

async function ReportBody({
  output,
  title,
  options,
}: {
  output: Extract<WidgetOutput, { kind: "report" }>;
  title: string;
  options: BodyOptions;
}) {
  const t = await getTranslations("dashboards");
  const { result } = output;
  const href = isCount(output) ? options.recordsHref : undefined;

  const icon = OBJECT_ICONS[output.query.object as string] ?? Hash;
  const family = OBJECT_FAMILY[output.query.object as string];

  const asRate = isRate(output);
  if (result.kind === "metric") {
    // A rate moves in points: 40% to 50% is ten points, not a quarter more.
    const before = output.previous?.kind === "metric" ? output.previous.value : null;
    const delta = !output.previous
      ? undefined
      : asRate
        ? result.value === null || before === null
          ? null
          : Math.round((result.value - before) * 10) / 10
        : percentChange(result, output.previous);
    return (
      <MetricCard family={family}>
        <Metric
          label={title}
          icon={icon}
          value={metricText(result, asRate)}
          {...(delta !== undefined ? { delta: { value: delta, suffix: asRate ? " pts" : "%" } } : {})}
          hint={output.previous ? t(asRate ? "againstPreviousPoints" : "againstPrevious") : undefined}
          href={href?.({})}
          aside={options.clock}
        />
      </MetricCard>
    );
  }

  // `step` is whether a funnel draws the row: the folded rest and "no value"
  // are no stage, so a conversion rate into them would mean nothing.
  const rows =
    result.kind === "groups"
      ? [
          ...result.rows.map((row) => ({ key: row.key ?? "(none)", label: row.label, value: row, href: href?.({ key: row.key }), step: row.key !== null })),
          ...(result.other ? [{ key: "(other)", label: t("other"), value: result.other, href: href?.({ other: true }), step: false }] : []),
        ]
      : result.points.map((point) => ({
          key: point.bucket,
          label: point.label,
          // Under the axis, short as a Sales cycle line's steps ("28 Sep", "Sep 26"):
          // "Week of 28 Sep 2026" five times over ran into each other.
          axis: result.bucket === "day" || result.bucket === "week" || result.bucket === "month" ? stepLabel(point.bucket, result.bucket) : point.label,
          value: point as ReportValue,
          href: href?.({ bucket: point.bucket }),
          step: true,
        }));
  const format = (value: number) =>
    asRate
      ? `${value.toLocaleString("en-GB")}%`
      : result.currency && !isCount(output)
      ? formatCentimes(String(Math.round(value * 100)), result.currency)
      : value.toLocaleString("en-GB");

  const axisOf = (row: (typeof rows)[number]) => ("axis" in row ? row.axis : row.label);
  // A rate's row exists only where it has records to divide, so 0% is a result, not nothing.
  const empty = rows.length === 0 || (!asRate && rows.every((r) => r.value.value === 0));
  // A second grouping: each row's parts, one a value of `splits` (Corwin).
  const splits = result.kind === "groups" ? result.splits : undefined;
  const partsOf = (row: (typeof rows)[number]) => ("parts" in row.value ? (row.value.parts as ReportValue[] | undefined) : undefined) ?? [];
  const splitLabel = (i: number) => (splits?.[i]?.other ? t("other") : (splits?.[i]?.label ?? ""));
  // Columns and a line draw no links of their own, and a funnel leaves out
  // what is no step, so those counts are chips under the drawing, each
  // opening its records.
  let links: typeof rows = [];
  let chart;
  if (empty) {
    chart = <p className="text-sm text-muted-foreground">{t("nothingInPeriod")}</p>;
  } else if (output.viz === "funnel") {
    const steps = rows.filter((row) => row.step);
    chart = (
      <ValueBars
        rows={steps.map((row, i) => {
          const above = steps[i - 1];
          const rate = above?.value.value ? Math.round((row.value.value / above.value.value) * 100) : null;
          return {
            key: row.key,
            label: row.label,
            value: row.value.value,
            valueLabel: formatValue(row.value, result.currency, asRate),
            meta: rate === null ? undefined : t("funnelRate", { rate, step: above!.label }),
            href: row.href,
            tip: `${formatValue(row.value, result.currency, asRate)}\n${row.label}`,
          };
        })}
      />
    );
    links = rows.filter((row) => !row.step && row.href);
  } else if (output.viz === "bar") {
    // Largest first, as the bar list always ranked them.
    chart = (
      <ValueBars
        rows={[...rows]
          .sort((a, b) => b.value.value - a.value.value)
          .map((row) => ({
            key: row.key,
            label: row.label,
            value: row.value.value,
            valueLabel: formatValue(row.value, result.currency, asRate),
            href: row.href,
            tip: `${formatValue(row.value, result.currency, asRate)}\n${row.label}`,
          }))}
      />
    );
  } else if (output.viz === "pie") {
    // Money in more than one currency has no one whole to share out.
    const money = rows.some((row) => row.value.valueCentimes !== undefined);
    const total = rows.reduce((n, row) => n + row.value.value, 0);
    chart =
      money && !result.currency ? (
        <p className="text-sm text-muted-foreground">{t("pieMixedCurrencies")}</p>
      ) : (
        <Donut
          label={title}
          total={format(total)}
          slices={rows.map((row, i) => ({
            key: row.key,
            label: row.label,
            value: row.value.value,
            valueLabel: formatValue(row.value, result.currency, asRate),
            href: row.href,
            tip: `${formatValue(row.value, result.currency, asRate)}\n${row.label}`,
            color: partColor(i, row.key === "(other)"),
          }))}
        />
      );
  } else if (output.viz === "column" && splits) {
    chart = (
      <StackedColumns
        label={title}
        integer={isCount(output)}
        format={format}
        parts={splits.map((split, i) => ({ label: splitLabel(i), color: partColor(i, split.other) }))}
        groups={rows.map((row) => ({ key: row.key, label: axisOf(row), values: partsOf(row).map((part) => part.value) }))}
      />
    );
    links = rows.filter((row) => row.href);
  } else if (output.viz === "column") {
    chart = (
      <FluidColumns
        label={title}
        integer={isCount(output)}
        format={format}
        legend={[{ key: "value", label: title, tone: "accent" }]}
        groups={rows.map((row) => ({ label: axisOf(row), bars: [{ key: "value", value: row.value.value, tone: "accent" }] }))}
      />
    );
    links = rows.filter((row) => row.href);
  } else if (output.viz === "line") {
    chart = (
      <FluidTrend label={title} integer={isCount(output)} format={format} points={rows.map((row) => ({ label: axisOf(row), value: row.value.value }))} />
    );
    links = rows.filter((row) => row.href);
  } else if (splits) {
    // The table form of a second grouping: a column a value of it, then the group's total.
    chart = (
      <Table>
        <thead>
          <tr>
            <Th>{t("tableLabel")}</Th>
            {splits.map((split, i) => (
              <Th key={`${split.key}-${i}`} className="text-right">
                {splitLabel(i)}
              </Th>
            ))}
            <Th className="text-right">{t("total")}</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <Td>
                {row.href ? (
                  <a href={row.href} className="hover:text-accent-700 hover:underline">
                    {row.label}
                  </a>
                ) : (
                  row.label
                )}
              </Td>
              {partsOf(row).map((part, i) => (
                <Td key={i} className="text-right tabular-nums">
                  {formatValue(part, result.currency, asRate)}
                </Td>
              ))}
              <Td className="text-right font-semibold tabular-nums">{formatValue(row.value, result.currency, asRate)}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    );
  } else {
    chart = (
      <Table>
        <thead>
          <tr>
            <Th>{t("tableLabel")}</Th>
            <Th className="text-right">{t("tableValue")}</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <Td>
                {row.href ? (
                  <a href={row.href} className="hover:text-accent-700 hover:underline">
                    {row.label}
                  </a>
                ) : (
                  row.label
                )}
              </Td>
              <Td className="text-right tabular-nums">{formatValue(row.value, result.currency, asRate)}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
    );
  }
  return (
    <Panel icon={icon} title={title} family={family} aside={options.clock ? <Aside>{options.clock}</Aside> : undefined}>
      {chart}
      {/* A multi-select's groups overlap (Corwin): said under the chart. */}
      {!empty && result.kind === "groups" && result.note ? <p className="mt-3 text-xs text-muted-foreground">{result.note}</p> : null}
      <RecordLinks
        label={t("openRecords")}
        links={links.map((row) => ({ key: row.key, text: `${row.label}: ${formatValue(row.value, result.currency, asRate)}`, href: row.href! }))}
      />
    </Panel>
  );
}

/**
 * A list widget: the first of the records its query counts, newest first or
 * by its field, each opening its record, and the way to all of them (Corwin,
 * a list widget, as Twenty has).
 */
async function ListBody({
  output,
  title,
  options,
}: {
  output: Extract<WidgetOutput, { kind: "list" }>;
  title: string;
  options: BodyOptions;
}) {
  const t = await getTranslations("dashboards");
  const { rows, total } = output.records;
  const all = options.recordsHref?.({});
  return (
    <Panel
      icon={OBJECT_ICONS[output.query.object as string] ?? Hash}
      title={title}
      family={OBJECT_FAMILY[output.query.object as string]}
      aside={
        <Aside>
          {options.clock}
          {all && total > 0 ? <OutLink href={all}>{t("listSeeAll", { count: total.toLocaleString("en-GB") })}</OutLink> : null}
        </Aside>
      }
    >
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("nothingInPeriod")}</p>
      ) : (
        <ul className="-my-1 divide-y divide-border">
          {rows.map((row) => (
            <li key={row.id} className="flex items-baseline justify-between gap-3 py-2 text-sm">
              {row.href ? (
                <Link href={row.href} className="min-w-0 truncate font-medium hover:text-accent-700 hover:underline">
                  {row.label}
                </Link>
              ) : (
                <span className="min-w-0 truncate font-medium">{row.label}</span>
              )}
              {row.value ? <span className="shrink-0 tabular-nums text-muted-foreground">{row.value}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

async function BuiltinBody({
  output,
  title,
  options,
}: {
  output: Extract<WidgetOutput, { kind: "builtin" }>;
  /** The widget's own title, which the Sales cycle panels draw (a single number is named after its number). */
  title: string;
  options: BodyOptions;
}) {
  const data = output.data;
  const t = await getTranslations("dashboards");
  const clock = options.clock;
  switch (data.builtin) {
    case "closed_revenue": {
      const days = Math.round((Date.parse(data.window.to) - Date.parse(data.window.from)) / 86_400_000);
      return (
        <MetricCard>
          <ClosedRevenuePanel
            kpis={data.kpis}
            forecast={data.forecast}
            from={businessWallClock(data.window.from, "00:00")}
            to={businessWallClock(data.window.to, "00:00")}
            period={days}
            periodLabel={options.periodLabel}
            aside={clock}
          />
        </MetricCard>
      );
    }
    case "win_rate":
      return (
        <MetricCard>
          <WinRatePanel kpis={data.kpis} aside={clock} />
        </MetricCard>
      );
    case "avg_deal_size":
      return (
        <MetricCard>
          <AvgDealSizePanel kpis={data.kpis} aside={clock} />
        </MetricCard>
      );
    case "team_attainment":
      return (
        <MetricCard>
          <TeamAttainmentPanel targets={data.targets} aside={clock} />
        </MetricCard>
      );
    case "open_pipeline":
      return (
        <MetricCard>
          <OpenPipelinePanel pipeline={data.pipeline} aside={clock} />
        </MetricCard>
      );
    case "weighted_pipeline":
      return (
        <MetricCard>
          <WeightedPipelinePanel pipeline={data.pipeline} aside={clock} />
        </MetricCard>
      );
    case "claude_pipeline":
      return (
        <MetricCard>
          <ClaudePipelinePanel comparison={data.comparison} aside={clock} />
        </MetricCard>
      );
    case "top_of_funnel":
      return (
        <TopOfFunnelPanel
          funnel={data.funnel}
          trend={data.trend}
          repLabel={options.ownerLabel ?? t("team")}
          period={data.days}
          clock={clock}
        />
      );
    case "connect_rate":
      return (
        <MetricCard>
          <ConnectRatePanel calls={data.calls} previous={data.previous} aside={<>{clock}<ConversationLengthSetting seconds={data.seconds} /></>} label={title} seconds={data.seconds} />
        </MetricCard>
      );
    case "pipeline_by_stage":
      return <PipelineByStagePanel pipeline={data.pipeline} pipelineName={data.pipelineName} clock={clock} />;
    case "weighted_two_ways":
      return <WeightedTwoWaysPanel comparison={data.comparison} clock={clock} />;
    case "revenue_forecast":
      return <RevenueForecastPanel forecast={data.forecast} ai={data.ai} clock={clock} />;
    // The two target panels say their own target period.
    case "team_target":
      return <TeamTargetPanel targets={data.targets} />;
    case "rep_targets":
      return <RepTargetsPanel targets={data.targets} page={options.repPage ?? 1} pagerPath={options.path ?? "/dashboard"} />;
    case "team_insights":
      return (
        <TeamInsightsPanel
          ai={data.ai}
          narrative={data.narrative}
          accuracy={data.accuracy}
          targets={data.targets}
          period={data.days}
          repHref={(ownerId) => `/dashboard?view=overview&rep=${encodeURIComponent(ownerId)}`}
          clock={clock}
          bands={data.bands}
          bandsEdit={<CoverageBandsSetting bands={data.bands} />}
        />
      );
    case "riskiest_deals":
      return <RiskiestDealsPanel risky={data.risky} clock={clock} />;
    case "pipeline_conversion":
      return data.pipeline ? (
        <PipelineConversionPanel pipeline={data.pipeline} stages={data.stages} period={data.days} clock={clock} />
      ) : (
        <Notice title={t("noPipeline")} />
      );
    case "sales_funnel":
    case "route_steps":
    case "ways_out":
    case "booked_to_sat":
    case "meeting_activity":
    case "meetings_now":
      return <SalesCyclePanel data={data} title={title} recordsHref={options.recordsHref} clock={clock} />;
    case "pipeline_coverage":
      return (
        <MetricCard>
          <StandupPanel data={data} title={title} aside={clock} />
        </MetricCard>
      );
    // Each carries the pencil for its credit window.
    case "outreach_to_pipeline":
      return <OutreachPipelinePanel data={data.outreach} title={title} clock={<>{clock}<OutreachCreditSetting days={data.outreach.attributionDays} /></>} />;
    case "outreach_funnel":
      return <OutreachFunnelPanel data={data.outreach} title={title} clock={<>{clock}<OutreachCreditSetting days={data.outreach.attributionDays} /></>} />;
    case "outreach_by_rep":
    case "outreach_by_source":
      return <OutreachTablePanel data={data.outreach} title={title} clock={<>{clock}<OutreachCreditSetting days={data.outreach.attributionDays} /></>} />;
  }
}

/** Why a widget shows no figures: the suite's warning Alert in its card rather than a zero. */
function Notice({ title, detail }: { title: string; detail?: string }) {
  return (
    <Panel icon={AlertTriangle} title={title}>
      {detail ? <Alert tone="warning">{detail}</Alert> : null}
    </Panel>
  );
}

export async function WidgetBody({
  output,
  widget,
  ...options
}: { output: WidgetOutput; widget: Widget | UnparsedWidget } & BodyOptions) {
  const t = await getTranslations("dashboards");
  switch (output.kind) {
    case "report":
      // Called rather than nested, so the body is one render with nothing left to await.
      return ReportBody({ output, title: widget.title, options });
    case "list":
      return ListBody({ output, title: widget.title, options });
    case "builtin":
      return <BuiltinBody output={output} title={widget.title} options={options} />;
    case "text":
      return (
        <Panel icon={StickyNote} title={widget.title}>
          <p className="text-sm whitespace-pre-line text-foreground/85">{output.text}</p>
        </Panel>
      );
    case "unavailable":
      return <Notice title={`${widget.title}: ${t("unavailable")}`} detail={output.reason} />;
    case "error":
      return <Notice title={`${widget.title}: ${t("couldNotRun")}`} detail={output.error} />;
  }
}

/** A widget run and drawn: what each grid cell streams in behind its skeleton. */
export async function WidgetSlot({
  widget,
  ctx,
  ...options
}: { widget: Widget | UnparsedWidget; ctx: RunContext } & BodyOptions) {
  const output = await runWidget(widget, ctx);
  return <WidgetBody output={output} widget={widget} {...options} />;
}
