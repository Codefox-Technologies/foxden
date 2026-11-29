import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { CalendarRange, CircleCheck, Megaphone, Tag, Waypoints } from "lucide-react";
import { db } from "@/db/client";
import { formatCentimes } from "@/common/money";
import {
  leadDecisions,
  leadSourceBreakdown,
  leadsFunnel,
  leadsTrend,
  sourceBreakdown,
  type CurrencyTotal,
} from "@/modules/reporting/service";
import { leadSourceLabel } from "@/modules/leads/constants";
import { picklistLooks } from "@/modules/settings/picklists";
import { overviewStageWord } from "@/modules/reporting/overview-progress";
import { LEAD_LADDER, leadFlow, type LadderStage } from "@/modules/reporting/period-views";
import { getSettings } from "@/modules/settings/registry";
import { optionList } from "@/modules/settings/option-lists";
import { Card, NoValue, cx } from "@/components/ui";
import { FluidColumns } from "@brand/react/FluidCharts";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { ChartTips } from "./chart-tip";
import { CardHead, Section } from "./report-ui";
import { Clock, Legend, Matrix, Num, PassBars, SplitBar, percent } from "./viz";
import { datesLabel, reportsHref, type ReportParams, type ReportScope } from "./params";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { WinRateGoodSetting } from "../card-setting";
import { dateLocale } from "@/common/date-format";

/** The weekly trend's span: a quarter, whatever the dates, since a week or a day draws one column. */
const TREND_WEEKS = 13;

/**
 * Why leads were disqualified, each reason in its own categorical slot, by
 * its place in the team's disqualify-reason list (the list's order,
 * not shipped keys), never by its rank, so a reason keeps its colour whatever
 * the dates hold. Seven slots; a reason past them is grey, and other and
 * unspecified are the lightest grey, the "Other" a ninth kind folds into.
 */
const REASON_SLOTS = 7;
function reasonSlot(key: string, list: readonly { key: string }[]): number | undefined {
  if (key === "other" || key === "unspecified") return undefined;
  const at = list.filter((i) => i.key !== "other").findIndex((i) => i.key === key);
  return at >= 0 && at < REASON_SLOTS ? at + 1 : undefined;
}

/**
 * Leads: how the leads that moved in the dates climbed, rung by rung, and
 * where each rung's leads went from there (the Overview's Lead progress,
 * `leadsInPeriod`, so a rung's count is the Overview's); which sources and
 * regions those leads came from, stage by stage; then the leads captured in
 * the dates as they stand today, the leads decided in them, and where
 * business came from.
 *
 * Two clocks, each card naming its own: "in these dates" counts by when a step
 * happened; captured leads are dated by capture and standing as of today.
 * Every count opens its leads (/overview/detail).
 */
export async function LeadsTab({
  scope,
  current = { tab: "leads" },
  by,
  now = new Date(),
}: {
  scope: ReportScope;
  current?: ReportParams;
  /** The matrix's rows: lead source, or region. */
  by?: "region";
  now?: Date;
}) {
  const [t, tv, tc, tl] = await Promise.all([
    getTranslations("reports"),
    getTranslations("reports.viz"),
    getTranslations("common"),
    // The stage labels are the stepper's: the workspace's own name, else the leads namespace's.
    getTranslations("leads"),
  ]);
  const { window, drill, ownerId } = scope;
  const [flow, leads, sources, leadSources, trend, decisions, settings, looks, reasonItems] = await Promise.all([
    leadFlow(db, { ...window, ownerId }),
    leadsFunnel(db, window),
    sourceBreakdown(db, window),
    leadSourceBreakdown(db, window),
    leadsTrend(db, TREND_WEEKS),
    leadDecisions(db, window, now),
    getSettings(db),
    picklistLooks(db),
    // The disqualify reasons as the instance names them; archived ones still label old leads (Anselm).
    optionList(db, "disqualify_reason"),
  ]);

  const dates = datesLabel(window, now);
  const stageWord = (stage: string) => overviewStageWord(settings.leadStageLabels, stage, (k) => tl(`statuses.${k}`));
  const rung = (stage: LadderStage) => flow.rungs.find((r) => r.stage === stage)!;
  const go = (stage?: string, extra: Record<string, string | undefined> = {}) => drill("lead_stage", { owner: ownerId, stage, ...extra });
  const link = (stage?: string) => (chunks: ReactNode) => <Num href={go(stage)}>{chunks}</Num>;
  // A lead source as the Overview's Leads card names it.
  const sourceName = (key: string, typed: string | null) => {
    if (key === "-") return tl("leadSourceNotSet");
    const named = leadSourceLabel(key, settings.leadSources, tl, looks);
    return named === key ? typed ?? key : named ?? key;
  };
  const matrixRows = (by === "region" ? flow.byRegion : flow.bySource).map((row) => ({
    key: row.key,
    label: by === "region" ? (row.key === "-" ? tv("matrix.regionNotSet") : row.key) : sourceName(row.key, row.label),
    total: row.total,
    cells: { total: row.total, ...row.reached },
  }));
  const booked = rung(STAGE_KEY.meeting_booked).reached;
  // The row that booked the most discoveries, only when one row clearly did: a tie names nobody.
  const [best, next] = [...matrixRows].sort((a, b) => (b.cells[STAGE_KEY.meeting_booked] ?? 0) - (a.cells[STAGE_KEY.meeting_booked] ?? 0));
  const leader = best && (best.cells[STAGE_KEY.meeting_booked] ?? 0) > (next?.cells[STAGE_KEY.meeting_booked] ?? 0) ? best : undefined;
  const captured = (stage?: string) => drill("leads_captured", { stage });
  const decidedHref = (stage?: string) => drill("leads_decided", { stage });
  const teamOnly = ownerId ? <span className="text-xs text-muted-foreground">{t("wholeTeam")}</span> : null;
  const outcomeHead: ReactNode[] = [t("sourcesTable.deals"), t("sourcesTable.won"), t("sourcesTable.lost"), t("sourcesTable.winRate"), t("sourcesTable.wonValue")];
  // The first table's win rate carries the pencil: from what rate both read good (`win_rate_good_pct`).
  const outcomeHeadWithPencil: ReactNode[] = outcomeHead.map((h, i) =>
    i === 3 ? <span key="winRate" className="inline-flex items-center gap-1">{h}<WinRateGoodSetting pct={settings.winRateGoodPct} /></span> : h);

  return (
    <ChartTips className="space-y-6">
      <Card className="overflow-hidden">
        <CardHead icon={Waypoints} title={tv("ladder.title")} aside={<Clock>{dates}</Clock>} />
        <div className="space-y-5 px-5 py-5">
          <p className="text-[15px] leading-relaxed">
            {tv.rich("ladder.headline", {
              total: flow.total, booked, sat: rung(STAGE_KEY.meeting_held).reached, converted: rung(STAGE_KEY.converted).reached, disq: flow.disqualified,
              t: link(), bk: link(STAGE_KEY.meeting_booked), st: link(STAGE_KEY.meeting_held), cv: link(STAGE_KEY.converted), dq: link(STAGE_KEY.disqualified),
            })}
          </p>
          <Legend items={[{ tone: "focus", label: tv("ladder.further") }, { tone: "rest", label: tv("ladder.stayed") }, { tone: "bad", label: tv("ladder.out") }]} />
          <PassBars
            rows={LEAD_LADDER.map((stage) => {
              const r = rung(stage);
              const top = stage === STAGE_KEY.converted;
              const on = percent(r.further, r.reached);
              return {
                key: stage,
                label: stageWord(stage),
                reached: r.reached,
                // The top rung has nowhere further to go: reaching it is the point.
                further: top ? r.reached : r.further,
                stayed: top ? 0 : r.stayed,
                out: top ? 0 : r.out,
                href: go(stage),
                note: (
                  <span className="inline-flex gap-3">
                    {top ? <span>{tv("ladder.converted")}</span> : on !== null && r.further > 0 ? <span>{tv("ladder.wentOn", { pct: on })}</span> : null}
                    {!top && r.out > 0 ? <span className="font-medium text-danger-700">{tv("ladder.outShare", { n: r.out, pct: percent(r.out, r.reached) ?? 0 })}</span> : null}
                  </span>
                ),
                tip: tv("ladder.tip", { stage: stageWord(stage), reached: r.reached, further: r.further, stayed: r.stayed, out: r.out }),
              };
            })}
            words={{ reached: () => tv("ladder.reached"), out: (n, pct) => tv("ladder.outShare", { n, pct }) }}
          />
          <p className="text-xs text-muted-foreground">{tv("ladder.hint")}</p>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <CardHead
          icon={Megaphone}
          title={tv("matrix.title")}
          aside={
            <span className="flex flex-wrap items-center gap-2">
              <SegmentedLinks
                label={tv("matrix.title")}
                value={by ?? "source"}
                options={[{ value: "source", label: tv("matrix.bySource") }, { value: "region", label: tv("matrix.byRegion") }]}
                href={(value) => reportsHref(current, { leadsBy: value === "region" ? "region" : undefined })}
              />
              <Clock>{dates}</Clock>
            </span>
          }
        />
        <div className="space-y-4 px-5 py-5">
          {leader ? (
            <p className="text-sm">{tv.rich("matrix.best", { name: leader.label, count: leader.cells[STAGE_KEY.meeting_booked] ?? 0, total: booked, b: (chunks) => <strong>{chunks}</strong> })}</p>
          ) : null}
          {matrixRows.length > 0 ? (
            <Matrix
              head={by === "region" ? tv("matrix.byRegion") : tv("matrix.bySource")}
              rows={matrixRows}
              columns={[{ key: "total", label: tc("all") }, ...LEAD_LADDER.map((stage) => ({ key: stage, label: stageWord(stage) }))]}
              hrefFor={(row, stage) => go(stage === "total" ? undefined : stage, by === "region" ? { region: row } : { leadSource: row })}
              tipFor={(row, stage, n) => tv("matrix.tip", { count: n, row: matrixRows.find((r) => r.key === row)?.label ?? row, stage: stage === "total" ? tc("all") : stageWord(stage) })}
            />
          ) : (
            <p className="py-6 text-center text-sm text-muted-foreground">{t("noLeadsYet")}</p>
          )}
          <p className="text-xs text-muted-foreground">{tv("matrix.hint")}</p>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="overflow-hidden">
          <CardHead level={3} icon={CalendarRange} title={tv("captured.title")} aside={<span className="flex items-center gap-2">{teamOnly}<Clock now>{t("leadsStandingToday")}</Clock></span>} />
          <div className="space-y-4 px-5 py-5">
            <p className="text-sm">{tv.rich("captured.line", { total: leads.total, b: (chunks) => <Num href={captured()}>{chunks}</Num> })}</p>
            <SplitBar label={tv("captured.title")} parts={[
              { key: "in_progress", label: tv("captured.inProgress"), count: leads.inProgress, tone: "rest", href: captured("in_progress") },
              { key: STAGE_KEY.converted, label: tv("captured.converted"), count: leads.converted, tone: "good", href: captured(STAGE_KEY.converted) },
              { key: STAGE_KEY.disqualified, label: tv("captured.disqualified"), count: leads.disqualified, tone: "bad", href: captured(STAGE_KEY.disqualified) },
            ]} />
            {leads.bySource.length > 0 ? (
              <div>
                <h4 className="mb-2 text-xs font-semibold text-muted-foreground">{t("leadsBySource")}</h4>
                <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
                  {leads.bySource.map((s) => <li key={s.source}>{tc(`sources.${s.source}`)} <strong className="tabular-nums">{t("leadsBySourceValue", { converted: s.converted, total: s.total })}</strong></li>)}
                </ul>
              </div>
            ) : null}
          </div>
        </Card>
        <Card className="overflow-hidden">
          <CardHead level={3} icon={CircleCheck} title={tv("captured.decidedTitle")} aside={<span className="flex items-center gap-2">{teamOnly}<Clock>{dates}</Clock></span>} />
          <div className="space-y-4 px-5 py-5">
            <p className="text-sm">{tv.rich("captured.decidedLine", { total: decisions.converted + decisions.disqualified, b: (chunks) => <Num href={decidedHref()}>{chunks}</Num> })}</p>
            <SplitBar label={tv("captured.decidedTitle")} parts={[
              { key: STAGE_KEY.converted, label: tv("captured.converted"), count: decisions.converted, tone: "good", href: decidedHref(STAGE_KEY.converted) },
              { key: STAGE_KEY.disqualified, label: tv("captured.disqualified"), count: decisions.disqualified, tone: "bad", href: decidedHref(STAGE_KEY.disqualified) },
            ]} />
            {decisions.byDisqualifyReason.length > 0 ? (
              <div>
                <h4 className="mb-2 text-xs font-semibold text-muted-foreground">{tv("captured.reasons")}</h4>
                <SplitBar label={tv("captured.reasons")} parts={decisions.byDisqualifyReason.map((r) => {
                  const slot = reasonSlot(r.reason, reasonItems);
                  return { key: r.reason, label: reasonItems.find((i) => i.key === r.reason)?.label ?? t(`disqualifyReasons.${r.reason}`), count: r.count, tone: slot ? "focus" as const : r.reason === "other" || r.reason === "unspecified" ? "faint" as const : "rest" as const, color: slot ? `var(--viz-cat-${slot})` : undefined };
                })} />
              </div>
            ) : null}
            {decisions.capturedEarlier > 0 ? <p className="text-xs text-muted-foreground">{t("leadDecisionsCapturedEarlier", { count: decisions.capturedEarlier })}</p> : null}
          </div>
        </Card>
      </div>

      {trend.some((w) => w.captured > 0) ? (
        <Card className="overflow-hidden">
          <CardHead level={3} icon={CalendarRange} title={t("leadsTrendTitleWeeks", { count: TREND_WEEKS })} aside={teamOnly} />
          <div className="p-5">
            <FluidColumns
              label={t("leadsTrendTitleWeeks", { count: TREND_WEEKS })}
              format={(v) => String(v)}
              integer
              legend={[
                { key: "captured", label: t("leadsTotal"), tone: "accent" },
                // A converted lead is an opportunity: the pipeline's hue, beside
                // the leads' teal (green beside teal fails the validator).
                { key: "converted", label: t("leadsConverted"), tone: "pipeline" },
              ]}
              groups={trend.map((w) => ({
                label: new Date(w.weekStart).toLocaleDateString(dateLocale(), { month: "short", day: "numeric" }),
                bars: [
                  { key: "captured", value: w.captured, tone: "accent" as const },
                  { key: "converted", value: w.converted, tone: "pipeline" as const },
                ],
              }))}
            />
          </div>
        </Card>
      ) : null}

      <Section id="sources-title" title={t("sourcesSectionTitle")} aside={<span className="text-xs text-muted-foreground">{t("sourcesSectionAside")}</span>}>
        <div className="space-y-4">
          <Card className="overflow-hidden">
            <CardHead level={3} icon={Megaphone} title={t("sourcesTitle")} aside={<span className="text-xs text-muted-foreground">{t("sourcesAside")}</span>} />
            <WinRateTable
              head={[t("sourcesTable.source"), t("sourcesTable.contacts"), ...outcomeHeadWithPencil]}
              rows={sources.map((s) => ({ ...s, key: s.source, label: tc(`sources.${s.source}`), count: s.contacts }))}
              empty={t("noLeads")}
              goodFrom={settings.winRateGoodPct}
              capitalize
            />
          </Card>
          {/* The source the team picks for each lead from its own list; the
              table beside it groups contacts by the channel they arrived through. */}
          <Card className="overflow-hidden">
            <CardHead level={3} icon={Tag} title={t("leadSourcesTitle")} aside={<span className="text-xs text-muted-foreground">{t("leadSourcesAside")}</span>} />
            <WinRateTable
              head={[t("leadSourcesTable.leadSource"), t("leadSourcesTable.leads"), ...outcomeHead]}
              rows={leadSources.map((r) => ({
                ...r,
                key: r.leadSource,
                // Named the way /leads names it; "-" is the leads with none.
                label: leadSourceLabel(r.asTyped, settings.leadSources, tl, looks) ?? tl("leadSourceNotSet"),
                count: r.leads,
              }))}
              empty={t("noLeads")}
              goodFrom={settings.winRateGoodPct}
            />
          </Card>
        </div>
      </Section>
    </ChartTips>
  );
}

interface WinRateRow {
  key: string;
  label: string;
  /** What the second column counts: contacts by channel, leads by lead source. */
  count: number;
  deals: number;
  won: number;
  lost: number;
  wonValues: CurrencyTotal[];
}

/**
 * Where business came from, one row per source, and how the opportunities it
 * became turned out. Both cards share it, so their columns and win rate
 * cannot drift apart. The rows scroll inside the card under their own head.
 */
function WinRateTable({ head, rows, empty, goodFrom, capitalize = false }: { head: ReactNode[]; rows: WinRateRow[]; empty: string; goodFrom: number; capitalize?: boolean }) {
  return (
    <div className="max-h-[420px] overflow-auto overscroll-contain">
      <table className="fx-table">
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i} scope="col">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => {
            const closed = s.won + s.lost;
            const winRate = closed > 0 ? Math.round((s.won / closed) * 100) : null;
            return (
              <tr key={s.key}>
                <td className={cx("font-medium text-foreground", capitalize && "capitalize")}>{s.label}</td>
                <td className="tabular-nums">{s.count}</td>
                <td className="tabular-nums">{s.deals}</td>
                <td className="tabular-nums text-success-700">{s.won}</td>
                <td className="tabular-nums text-danger-700">{s.lost}</td>
                <td className="tabular-nums">
                  {winRate === null ? <NoValue /> : (
                    <span className={cx("inline-flex min-w-11 justify-center rounded-full px-2 py-0.5 text-xs font-semibold", winRate >= goodFrom ? "bg-success-100 text-success-700" : "bg-secondary text-muted-foreground")}>
                      {winRate}%
                    </span>
                  )}
                </td>
                {/* USD and AED are never added; both are shown. */}
                <td className="tabular-nums">{s.wonValues.length > 0 ? s.wonValues.map((v) => formatCentimes(v.valueCentimes, v.currency)).join(" · ") : <NoValue />}</td>
              </tr>
            );
          })}
          {rows.length === 0 ? (
            <tr>
              <td colSpan={head.length} className="py-8 text-center text-sm text-muted-foreground">{empty}</td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
