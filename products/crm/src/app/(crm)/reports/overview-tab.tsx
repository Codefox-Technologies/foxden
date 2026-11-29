import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CircleAlert, GitBranch, Sparkles, Timer, UserRound } from "lucide-react";
import { db } from "@/db/client";
import { responsiveness } from "@/modules/reporting/service";
import { DOWN_IS_GOOD, MEASURE_DRILL, periodComparison, pipelineFlow, previousWindow, type MeasureKey, type PipelineFlow } from "@/modules/reporting/period-views";
import { listOpenTasks } from "@/modules/tasks/service";
import { Card } from "@/components/ui";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { EmptyState } from "@brand/react/feedback";
import { ChartTips } from "./chart-tip";
import { CardHead } from "./report-ui";
import { ChangeRows, Clock, FlowDiagram, Ledger, Legend, Num, PassBars, SplitBar, TONE } from "./viz";
import { datesLabel, type ReportScope } from "./params";

/**
 * Overview: the period read back. What changed against the same stretch
 * before (in sentences, then one dumbbell per measure), how each pipeline
 * moved from the first day of the dates to the last and where opportunities
 * stop, then what needs attention. Every figure is the Overview's for the same
 * dates and rep (`periodComparison` and `pipelineFlow` read `salesOverview` and
 * `dealsInPeriod`), and each opens its records.
 */
export async function OverviewTab({ scope, children, now = new Date() }: { scope: ReportScope; children?: ReactNode; now?: Date }) {
  const t = await getTranslations("reports.viz");
  const { window, drill, ownerId } = scope;
  const previous = previousWindow(window, scope.range ?? "custom", now);
  const [cmp, flows, resp, overdue] = await Promise.all([
    periodComparison(db, { ...window, previous, ownerId }, now),
    pipelineFlow(db, { ...window, ownerId }),
    responsiveness(db, window),
    listOpenTasks(db, { status: "overdue", limit: 0 }),
  ]);

  const dates = datesLabel(window, now);
  const before = datesLabel(previous, now);
  const m = Object.fromEntries(cmp.measures.map((x) => [x.key, x])) as Record<MeasureKey, (typeof cmp.measures)[number]>;
  const href = (key: MeasureKey) => drill(MEASURE_DRILL[key].metric, { owner: ownerId, stage: MEASURE_DRILL[key].stage });
  const tag = (key: MeasureKey) => (chunks: ReactNode) => <Num href={href(key)}>{chunks}</Num>;
  const rate = (r: number | null) => (r === null ? "no calls" : `${Math.round(r * 1000) / 10}%`);
  const bookedDiff = m.booked.current - m.booked.previous;
  const vs = bookedDiff > 0 ? t("story.more", { count: bookedDiff, dates: before })
    : bookedDiff < 0 ? t("story.fewer", { count: -bookedDiff, dates: before })
      : t("story.same", { dates: before });
  const rows = cmp.measures
    .filter((x) => x.current + x.previous > 0 || x.key === "calls" || x.key === "booked")
    .map((x) => {
      const label = t(`story.measures.${x.key}`);
      return { key: x.key, label, current: x.current, previous: x.previous, href: href(x.key), downIsGood: DOWN_IS_GOOD.has(x.key), tip: t("story.tip", { label, current: x.current, previous: x.previous, dates: before }) };
    });

  // The measure that moved most for its size, so the reader starts where the change is.
  // LinkedIn is listed, not headlined: Bastian took it off the Overview.
  const biggest = [...cmp.measures]
    .filter((x) => x.current !== x.previous && x.key !== "linkedin")
    .sort((a, b) => Math.abs(b.current - b.previous) / Math.max(1, b.previous) - Math.abs(a.current - a.previous) / Math.max(1, a.previous))[0];

  const slaTotal = resp.slaMet + resp.slaBreached;
  const median = resp.medianResponseHours;
  const owners = overdue.byOwner.filter((o) => o.overdue > 0);
  const topOverdue = Math.max(1, ...owners.map((o) => o.overdue));
  // The dates run to now for a preset, so their end is today; a custom range can end before it.
  const ended = window.to.getTime() >= now.getTime();
  const startDate = datesLabel({ from: window.from, to: window.from }, now);
  const endDate = datesLabel({ from: new Date(window.to.getTime() - 1), to: window.to }, now);

  return (
    <ChartTips className="space-y-6">
      <Card className="overflow-hidden">
        <CardHead
          icon={Sparkles}
          title={t("story.title")}
          aside={<span className="flex flex-wrap items-center gap-2"><Clock>{dates}</Clock><span className="text-xs text-muted-foreground">{t("story.against", { dates: before })}</span></span>}
        />
        <div className="grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <div className="space-y-3 border-b border-border px-5 py-5 text-[15px] leading-relaxed text-foreground/90 lg:border-r lg:border-b-0">
            <p>{t.rich("story.booked", { count: m.booked.current, n: tag("booked") })}, {vs}; {t.rich("story.bookedPipeline", { count: m.bookedPipeline.current, p: tag("bookedPipeline") })}.</p>
            <p>
              {/* With no calls before, there is no rate to set this one against. */}
              {cmp.connectRate.previous === null
                ? t.rich("story.callsFirst", { calls: m.calls.current, answered: m.answered.current, rate: rate(cmp.connectRate.current), c: tag("calls"), a: tag("answered") })
                : t.rich("story.calls", { calls: m.calls.current, answered: m.answered.current, rate: rate(cmp.connectRate.current), before: rate(cmp.connectRate.previous), c: tag("calls"), a: tag("answered") })}{" "}
              {cmp.callsPerBooking.current !== null ? t("story.perBooking", { n: Math.round(cmp.callsPerBooking.current) }) : null}
            </p>
            <p>{t.rich("story.pipeline", { opened: m.opened.current, moves: m.moves.current, won: m.won.current, lost: m.lost.current, o: tag("opened"), m: tag("moves"), w: tag("won"), l: tag("lost") })}</p>
            <p>{t.rich("story.leads", { newLeads: m.newLeads.current, converted: m.converted.current, nl: tag("newLeads"), cv: tag("converted") })}</p>
            {biggest ? (
              <p className="rounded-lg border-l-2 border-l-[var(--fx-accent)] bg-[var(--fx-accent-soft)] px-3 py-2 text-sm">
                {t.rich("story.biggest", { label: t(`story.measures.${biggest.key}`), current: biggest.current, previous: biggest.previous, b: tag(biggest.key) })}
              </p>
            ) : null}
          </div>
          <div className="py-2">
            <div className="px-5 py-2"><Legend items={[{ tone: "focus", label: dates }, { tone: "ring", label: before }]} /></div>
            <ChangeRows rows={rows} />
          </div>
        </div>
      </Card>

      {flows.length === 0 ? null : flows.map((flow) => (
        <Card key={flow.id} className="overflow-hidden">
          <CardHead icon={GitBranch} title={<>{t("flow.title")}<span className="text-sm font-normal text-muted-foreground">{flow.name}</span></>} aside={<Clock>{dates}</Clock>} />
          <FlowCard flow={flow} t={t} drill={drill} ownerId={ownerId} ended={ended} startDate={startDate} endDate={endDate} />
        </Card>
      ))}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="overflow-hidden">
          <CardHead level={3} icon={Timer} title={t("attention.replyTitle")} aside={<Clock>{dates}</Clock>} />
          <div className="space-y-4 px-5 py-5">
            {slaTotal === 0 ? (
              <p className="text-sm text-muted-foreground">{t("attention.replyNone")}</p>
            ) : (
              <>
                <p className="text-sm leading-relaxed">
                  {t.rich("attention.replyLine", {
                    median: median === null ? "—" : median < 24 ? `${median.toFixed(1)}h` : `${(median / 24).toFixed(1)} days`,
                    met: resp.slaMet,
                    total: slaTotal,
                    b: (chunks) => <strong className={median !== null && median > 24 ? "text-danger-700" : ""}>{chunks}</strong>,
                    mt: (chunks) => <strong>{chunks}</strong>,
                  })}
                </p>
                <SplitBar label={t("attention.replyTitle")} parts={[
                  { key: "met", label: t("attention.inTime"), count: resp.slaMet, tone: "good" },
                  { key: "late", label: t("attention.late"), count: resp.slaBreached, tone: "bad" },
                ]} />
              </>
            )}
          </div>
        </Card>
        <Card className="overflow-hidden">
          <CardHead level={3} icon={CircleAlert} title={t("attention.overdueTitle")} aside={<Clock now>Now</Clock>} />
          <div className="px-5 py-5">
            {owners.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("attention.overdueNone")}</p>
            ) : (
              <>
                <p className="mb-4 text-sm">{t.rich("attention.overdueLine", { count: overdue.total, owners: owners.length, b: (chunks) => <Num href="/tasks?status=overdue">{chunks}</Num> })}</p>
                <ul className="space-y-2">
                  {owners.map((o) => (
                    <li key={o.ownerId ?? "none"}>
                      <Link href={o.ownerId ? `/tasks?status=overdue&owner=${o.ownerId}` : "/tasks?status=overdue&owner=unassigned"}
                        data-tip={t("attention.overdueTip", { count: o.overdue, name: o.ownerName ?? "Unassigned" })}
                        className="grid grid-cols-[minmax(6rem,10rem)_1fr_2rem] items-center gap-3 rounded-lg px-1 py-1 hover:bg-[var(--fx-hover,var(--fx-accent-soft))]">
                        <span className="inline-flex min-w-0 items-center gap-2 text-sm">
                          {o.ownerName ? <Avatar name={o.ownerName} hue={personHue(o.ownerId)} person={o.ownerId} size="xs" /> : <UserRound size={14} aria-hidden className="text-muted-foreground" />}
                          <span className="truncate">{o.ownerName ?? "Unassigned"}</span>
                        </span>
                        <span aria-hidden className="block h-2.5 rounded-r-[4px]" style={{ width: `${(o.overdue / topOverdue) * 100}%`, background: TONE.bad }} />
                        <strong className="text-right text-sm tabular-nums">{o.overdue}</strong>
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </Card>
      </div>

      {children}
    </ChartTips>
  );
}

type T = Awaited<ReturnType<typeof getTranslations<"reports.viz">>>;

/** One pipeline: its flow, the arithmetic under it, then stage by stage. */
function FlowCard({ flow, t, drill, ownerId, ended, startDate, endDate }: {
  flow: PipelineFlow;
  t: T;
  drill: ReportScope["drill"];
  ownerId?: string;
  ended: boolean;
  startDate: string;
  endDate: string;
}) {
  const go = (metric: string, extra: Record<string, string | undefined> = {}) => drill(metric, { owner: ownerId, pipeline: flow.slug, ...extra });
  const name = (n: PipelineFlow["start"][number]) => n.kind === "stage" ? n.name ?? n.key : t(`flow.${n.kind}`);
  const slug = new Map([...flow.start, ...flow.end].filter((n) => n.kind === "stage").map((n) => [n.key, n.slug]));
  const { ledger } = flow;
  if (ledger.openAtStart + ledger.opened + ledger.reopened === 0) {
    return <div className="p-5"><EmptyState bare headingLevel={3} title={t("flow.empty")} /></div>;
  }
  return (
    <>
      <div className="px-5 pt-5 pb-4">
        <FlowDiagram
          flow={flow}
          name={name}
          heads={[t("flow.on", { date: startDate }), ended ? t("flow.today") : t("flow.on", { date: endDate })]}
          hrefFor={(link) => link.kind === "won" ? go("won") : link.kind === "lost" ? go("lost") : link.kind === "added" ? go("added")
            : link.kind === "stayed" ? go("pipeline", { stage: slug.get(link.to) }) : go("moved")}
          tipFor={(link, from, to) => t("flow.tip", { count: link.deals.length, from, to, names: link.deals.slice(0, 4).map((d) => d.title).join(", ") + (link.deals.length > 4 ? ` +${link.deals.length - 4}` : "") })}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-[var(--fx-surface-tint,transparent)] px-5 py-3">
        <Ledger terms={[
          { label: t("flow.openOn", { date: startDate }), value: ledger.openAtStart },
          { op: "+", label: t("flow.ledgerOpened"), value: ledger.opened, href: go("added") },
          ...(ledger.reopened ? [{ op: "+" as const, label: t("flow.ledgerReopened"), value: ledger.reopened }] : []),
          { op: "−", label: t("flow.ledgerWon"), value: ledger.won, href: go("won"), tone: "good" },
          { op: "−", label: t("flow.ledgerLost"), value: ledger.lost, href: go("lost"), tone: "bad" },
          { op: "=", label: ended ? t("flow.openToday") : t("flow.openOn", { date: endDate }), value: ledger.openAtEnd, href: ended ? go("pipeline") : undefined },
        ]} />
        <span className="text-sm"><Num href={go("moved")}>{ledger.moves}</Num> <span className="text-xs text-muted-foreground">{t("flow.moves", { count: ledger.moves })}</span></span>
      </div>
      <div className="border-t border-border px-5 py-4">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h4 className="text-sm font-semibold">{t("flow.stagesTitle")}</h4>
          <Legend items={[{ tone: "focus", label: t("flow.further") }, { tone: "rest", label: t("flow.stayed") }, { tone: "bad", label: t("flow.out") }]} />
        </div>
        <PassBars
          rows={flow.stages.map((s) => ({
            key: s.stageId, label: s.name, reached: s.reached, further: s.further, stayed: s.stayed, back: s.back, out: s.fellOff,
            href: go("deal_stage", { stage: s.slug }),
            tip: t("flow.stageTip", { name: s.name, reached: s.reached, further: s.further, stayed: s.stayed, back: s.back, out: s.fellOff }),
            note: (
              <span className="inline-flex gap-3">
                {s.further > 0 ? <span>{t("flow.wentOn", { pct: Math.round((s.further / s.reached) * 100) })}</span> : null}
                {s.fellOff > 0 ? <span className="font-medium text-danger-700">{t("flow.outShare", { n: s.fellOff, pct: Math.round((s.fellOff / s.reached) * 100) })}</span> : null}
              </span>
            ),
          }))}
          words={{ reached: () => t("flow.reached"), out: (n, pct) => t("flow.outShare", { n, pct }) }}
        />
        <p className="mt-3 text-xs text-muted-foreground">{t("flow.stagesHint")}</p>
      </div>
    </>
  );
}
