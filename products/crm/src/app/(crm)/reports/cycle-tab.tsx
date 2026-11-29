import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Flag, Hourglass, ListChecks, Timer, X } from "lucide-react";
import { db } from "@/db/client";
import { formatDays, salesCycleTimes, type CycleStart, type DayStats } from "@/modules/reporting/cycle-times";
import { Badge, Card, NoValue, cx, formatDate } from "@/components/ui";
import { CompanyMark } from "@/components/company-mark";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { Avatar } from "@brand/react/Avatar";
import { EmptyState } from "@brand/react/feedback";
import { ChartTips } from "./chart-tip";
import { CardHead } from "./report-ui";
import { Clock, Legend, Num, TONE } from "./viz";
import { datesLabel, reportsHref, type ReportParams, type ReportScope } from "./params";

/**
 * Sales cycle (Bastian): how long the opportunities closed in the dates
 * took from Discovery booked to the close, won and lost side by side; how long
 * they spent in each step on the way; and, for the ones open now, how long each
 * has sat in its stage against that stage's usual time. Every number opens the
 * closed opportunities behind it, listed at the foot of the tab. The figures are
 * `sales_cycle_times`'s, which is what an agent reads.
 */
export async function CycleTab({
  scope,
  current,
  outcome,
  step,
  now = new Date(),
}: {
  scope: ReportScope;
  current: ReportParams;
  outcome?: "won" | "lost";
  step?: string;
  now?: Date;
}) {
  const t = await getTranslations("reports.cycle");
  const data = await salesCycleTimes(db, scope.window, now);
  const dates = datesLabel(scope.window, now);
  const steps = new Map(data.steps.map((s) => [s.key, s]));
  // A step the dates do not have (a stale link) lists every step rather than nothing.
  const picked = step && steps.has(step) ? steps.get(step)! : undefined;
  const list = (o?: "won" | "lost", s?: string) => `${reportsHref(current, { cycleOutcome: o, cycleStep: s })}#cycle-records`;
  const startWord = (start: CycleStart) => (start === "opened" ? t("opened") : (steps.get(start)?.label ?? start));
  const fromWord = (start: CycleStart) => (start === "opened" ? t("fromOpening") : t("fromStep", { step: startWord(start) }));
  const days = (n: number | null) => (n === null ? "—" : formatDays(n));
  const multiPipeline = new Set(data.steps.flatMap((s) => (s.pipeline ? [s.pipeline] : []))).size > 1;
  const longestAvg = Math.max(1, ...data.steps.flatMap((s) => [s.won.avgDays ?? 0, s.lost.avgDays ?? 0]));
  const over = data.open.filter((o) => o.usualDays !== null && o.inStageDays > o.usualDays).length;
  const rows = data.closed
    .filter((r) => (!outcome || r.outcome === outcome) && (!picked || picked.key in r.steps))
    .sort((a, b) => (picked ? (b.steps[picked.key] ?? 0) - (a.steps[picked.key] ?? 0) : 0));

  const total = (key: "won" | "lost") => {
    const stats = data[key];
    return (
      <div className="min-w-0 border-t-2 px-5 py-4" style={{ borderTopColor: TONE[key === "won" ? "good" : "bad"] }}>
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-sm font-semibold">{t(key)}</h3>
          <Link href={list(key)} className="text-xs text-muted-foreground hover:text-accent-700">{t("count", { count: stats.count })}</Link>
        </div>
        <p className="mt-2 text-2xl font-semibold tracking-tight tabular-nums">
          {stats.avgDays === null ? <NoValue /> : <Num href={list(key)}>{t("days", { n: days(stats.avgDays) })}</Num>}
          <span className="ml-2 text-xs font-normal text-muted-foreground">{t("average").toLowerCase()}</span>
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {stats.medianDays === null ? null : <Link href={list(key)} className="hover:text-accent-700">{t("medianLine", { n: days(stats.medianDays) })}</Link>}
        </p>
      </div>
    );
  };

  // One average or median cell: its number, opening the list, and for an average a bar against the longest.
  const cell = (s: (typeof data.steps)[number], key: "won" | "lost", measure: "avgDays" | "medianDays") => {
    const stats: DayStats = s[key];
    const value = stats[measure];
    if (value === null) return <td key={`${key}-${measure}`} className="tabular-nums"><NoValue /></td>;
    return (
      <td key={`${key}-${measure}`} className="tabular-nums">
        <Link
          href={list(key, s.key)}
          className="font-medium text-foreground hover:text-accent-700"
          data-tip={t("tip", { step: s.label, outcome: t(key).toLowerCase(), avg: days(stats.avgDays), median: days(stats.medianDays), count: stats.count })}
        >
          {days(value)}
        </Link>
        {measure === "avgDays" ? (
          <span aria-hidden className="mt-1 block h-1.5 rounded-r-[3px]" style={{ width: `${Math.max(2, (value / longestAvg) * 100)}%`, background: TONE[key === "won" ? "good" : "bad"] }} />
        ) : null}
      </td>
    );
  };

  return (
    <ChartTips className="space-y-6">
      <Card className="overflow-hidden">
        <CardHead icon={Hourglass} title={t("totalTitle")} aside={<Clock>{dates}</Clock>} />
        <div className="grid sm:grid-cols-2 sm:divide-x sm:divide-border">
          {total("won")}
          {total("lost")}
        </div>
        <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
          {t("totalsHint", { count: data.won.fromOpening + data.lost.fromOpening })}
        </p>
      </Card>

      <Card className="overflow-hidden">
        <CardHead icon={ListChecks} title={t("stepsTitle")} aside={<span className="flex flex-wrap items-center gap-2"><Legend items={[{ tone: "good", label: t("won") }, { tone: "bad", label: t("lost") }]} /><Clock>{dates}</Clock></span>} />
        <div className="overflow-x-auto">
          <table className="fx-table">
            <thead>
              <tr>
                <th scope="col" rowSpan={2}>{t("step")}</th>
                <th scope="colgroup" colSpan={3}>{t("won")}</th>
                <th scope="colgroup" colSpan={3}>{t("lost")}</th>
              </tr>
              <tr>
                {(["won", "lost"] as const).flatMap((key) => [
                  <th key={`${key}-avg`} scope="col">{t("average")}</th>,
                  <th key={`${key}-median`} scope="col">{t("median")}</th>,
                  <th key={`${key}-count`} scope="col" className="text-right">{t("records")}</th>,
                ])}
              </tr>
            </thead>
            <tbody>
              {data.steps.map((s, i) => (
                <tr key={s.key} className={cx(s.pipeline && !data.steps[i - 1]?.pipeline && "border-t-2 border-t-border")}>
                  <td className="font-medium text-foreground">
                    {s.label}
                    {multiPipeline && s.pipeline ? <span className="fx-cell-sub block text-xs font-normal text-muted-foreground">{s.pipeline}</span> : null}
                  </td>
                  {(["won", "lost"] as const).flatMap((key) => [
                    cell(s, key, "avgDays"),
                    cell(s, key, "medianDays"),
                    <td key={`${key}-count`} className="text-right tabular-nums text-muted-foreground">
                      {s[key].count > 0 ? <Link href={list(key, s.key)} className="hover:text-accent-700">{s[key].count}</Link> : 0}
                    </td>,
                  ])}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">{t("stepsHint")}</p>
      </Card>

      <Card className="overflow-hidden">
        <CardHead icon={Timer} title={t("openTitle")} aside={<Clock now>Now</Clock>} />
        {data.open.length === 0 ? (
          <div className="p-5"><EmptyState bare headingLevel={3} title={t("openNone")} /></div>
        ) : (
          <>
            <p className="px-5 pt-4 pb-1 text-sm">
              {t.rich("openLine", { count: data.open.length, over, b: (chunks) => <strong className="text-warning-700">{chunks}</strong> })}
            </p>
            <div className="max-h-[480px] overflow-auto overscroll-contain">
              <table className="fx-table">
                <thead>
                  <tr>
                    <th scope="col">{t("opportunity")}</th>
                    <th scope="col">{t("stage")}</th>
                    <th scope="col" className="text-right">{t("inStage")}</th>
                    <th scope="col" className="text-right">{t("usual")}</th>
                    <th scope="col" className="text-right">{t("cycleSoFar")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.open.map((o) => {
                    const long = o.usualDays !== null && o.inStageDays > o.usualDays;
                    return (
                      <tr key={o.dealId}>
                        <td>
                          <Link href={`/deals/${o.dealId}`} className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground hover:text-accent-700">
                            <CompanyMark name={o.companyName ?? o.title} image={o.companyLogo} size="xs" />
                            <span className="truncate">{o.title}</span>
                          </Link>
                          {o.ownerName ? (
                            <span className="fx-cell-sub mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground"><Avatar name={o.ownerName} size="xs" />{o.ownerName}</span>
                          ) : null}
                        </td>
                        <td>
                          {o.stage}
                          {multiPipeline ? <span className="fx-cell-sub block text-xs text-muted-foreground">{o.pipeline}</span> : null}
                        </td>
                        <td className={cx("text-right font-semibold tabular-nums", long && "text-warning-700")}>
                          {t("days", { n: days(o.inStageDays) })}
                          {long ? <span className="sr-only"> ({t("overUsual")})</span> : null}
                        </td>
                        <td className="text-right tabular-nums text-muted-foreground">
                          {o.usualDays === null ? <NoValue /> : <Link href={list(undefined, o.stageId)} className="hover:text-accent-700">{t("days", { n: days(o.usualDays) })}</Link>}
                        </td>
                        <td className="text-right tabular-nums">
                          {t("days", { n: days(o.cycleDays) })}
                          <span className="fx-cell-sub block text-xs text-muted-foreground">{fromWord(o.start)}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">{t("usualHint")}</p>
          </>
        )}
      </Card>

      <Card className="overflow-hidden" id="cycle-records">
        <CardHead
          level={3}
          icon={Flag}
          title={t("recordsTitle")}
          aside={
            <span className="flex flex-wrap items-center gap-2">
              {picked ? (
                <Link href={list(outcome)} className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs font-medium hover:text-accent-700">
                  {t("through", { step: picked.label })}
                  <X size={12} aria-hidden />
                  <span className="sr-only">, {t("everyStep")}</span>
                </Link>
              ) : null}
              <SegmentedLinks
                label={t("outcome")}
                value={outcome ?? "all"}
                options={[{ value: "all", label: t("all") }, { value: "won", label: t("won") }, { value: "lost", label: t("lost") }]}
                href={(value) => list(value === "all" ? undefined : value, picked?.key)}
              />
              <Clock>{dates}</Clock>
            </span>
          }
        />
        {rows.length === 0 ? (
          <div className="p-5"><EmptyState bare headingLevel={3} title={data.closed.length === 0 ? t("recordsNone") : t("recordsNoneHere")} /></div>
        ) : (
          <div className="max-h-[480px] overflow-auto overscroll-contain">
            <table className="fx-table">
              <thead>
                <tr>
                  <th scope="col">{t("opportunity")}</th>
                  <th scope="col">{t("outcome")}</th>
                  <th scope="col">{t("started")}</th>
                  <th scope="col">{t("closed")}</th>
                  <th scope="col" className="text-right">{t("total")}</th>
                  {picked ? <th scope="col" className="text-right">{t("inStep", { step: picked.label })}</th> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.dealId}>
                    <td>
                      <Link href={`/deals/${r.dealId}`} className="inline-flex min-w-0 items-center gap-2 font-medium text-foreground hover:text-accent-700">
                        <CompanyMark name={r.companyName ?? r.title} image={r.companyLogo} size="xs" />
                        <span className="truncate">{r.title}</span>
                      </Link>
                    </td>
                    <td><Badge tone={r.outcome === "won" ? "good" : "serious"}>{t(r.outcome)}</Badge></td>
                    <td className="tabular-nums">
                      {formatDate(r.startedAt)}
                      <span className="fx-cell-sub block text-xs text-muted-foreground">{startWord(r.start)}</span>
                    </td>
                    <td className="tabular-nums">{formatDate(r.closedAt)}</td>
                    <td className="text-right font-semibold tabular-nums">{days(r.totalDays)}</td>
                    {picked ? <td className="text-right tabular-nums">{days(r.steps[picked.key] ?? null)}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </ChartTips>
  );
}
