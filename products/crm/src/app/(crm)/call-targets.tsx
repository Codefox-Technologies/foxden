import { cache } from "react";
import { Target, UserPlus } from "lucide-react";
import { hrefWith } from "@codefox/shared/list/params";
import { db } from "@/db/client";
import { Figure, FiguresBand } from "@brand/react/Figures";
import { Meter } from "@brand/react/Notice";
import { ResponsiveModal } from "@/components/responsive-modal";
import { businessDayBounds } from "@/common/business-days";
import { netNewLeads } from "@/modules/reporting/outreach";
import { presetByKey } from "@/modules/dashboards/presets";
import { dashboardCatalog } from "@/modules/dashboards/templates";
import { getSettings } from "@/modules/settings/registry";
import { callTargetProgress, measureTargetProgress, targetPresetOptions } from "@/modules/targets/service";
import { AddTargetForm } from "./call-target-form";
import { callTargetLines } from "./call-target-lines";
import { recordWords } from "@/lib/record-words";

/**
 * The strip's numbers, once per request: the calling targets and today's
 * net-new leads processed. The Overview starts this before its own reads: the
 * strip renders only after them, and waiting until then put its count after
 * everything else (about 0.2 s on the Overview).
 */
export const loadCallTargets = cache(async (ownerId: string | null) => {
  const now = new Date();
  const [progress, netNew, measures] = await Promise.all([
    callTargetProgress(db, { ownerId, now }),
    netNewLeads(db, { from: businessDayBounds(now).start, to: now, ownerId: ownerId ?? undefined }),
    measureTargetProgress(db, { ownerId, now }),
  ]);
  return { ...progress, netNewToday: netNew.length, measures };
});

/**
 * Today's and this week's outreach calls against the calling targets of
 * whoever the Overview shows: the team, or the person picked. Counted live on
 * every load and always drawn, target or not (Bastian: "There are no
 * targets visible in Fennec at the moment"); an admin sets one from here.
 * Beside them, today's net-new leads processed (Bastian: "the number
 * Anselm wants to see every day"), whatever dates the Overview shows below.
 * Then every other target set for them (Day 3, REP-06): any number the report
 * engine counts, against its period, each added from here with Add a target.
 */
export async function CallTargets({ ownerId, whose, canSet, parts = ["today", "week", "netNew"] }: { ownerId?: string; whose: string; canSet: boolean; parts?: string[] }) {
  const [progress, w] = await Promise.all([loadCallTargets(ownerId ?? null), recordWords()]);
  const { day, week } = callTargetLines(progress);
  const others = progress.measures.filter((t) => !t.callTarget);
  const form = canSet ? await addTargetProps(progress) : null;
  // A target's progress is the library's meter: the accent for a quantity without a judgement,
  // success once it is met (den canon v9, 6).
  const meter = (label: string, actual: number, target: number, met: boolean) =>
    <Meter inline label={label} value={Math.min(actual, target)} max={Math.max(1, target)} tone={met ? "success" : "accent"} />;
  // The cells its Configure panel shows, in its order (Corwin), then the other targets: the
  // den library's figures band (canon 7.1), a strip of at most four cells with Add a target at its
  // end. ponytail: past four cells the band wraps; a second band is the next step if teams set many.
  const cells = [
    ...parts.flatMap((part) => part === "netNew"
      ? [<Figure key="netNew" icon={<UserPlus size={16} aria-hidden />} name={w("Net-new leads processed today")}
          value={<span data-metric="Net-new leads processed today">{progress.netNewToday}</span>} unit="first touched today"
          href={hrefWith("/overview/detail", { metric: "net_new_leads", range: "today", owner: ownerId })} />]
      : [{ range: "today", ...day }, { range: "week", ...week }].filter((cell) => cell.range === part).map((cell) => (
        <Figure key={cell.range} icon={<Target size={16} aria-hidden />} name={cell.label}
          value={<span data-metric={cell.label}>{cell.actual}</span>} unit={cell.target !== null ? `of ${cell.target}` : "calls"}
          detail={[cell.status, cell.note].filter(Boolean).join(" · ")}
          href={hrefWith("/overview/detail", { metric: "calls", range: cell.range, owner: ownerId })}>
          {cell.target !== null && meter(cell.label, cell.actual, cell.target, cell.met)}
        </Figure>
      ))),
    ...others.map((t) => (
      <Figure key={t.id} icon={<Target size={16} aria-hidden />} name={`${t.label} ${PERIOD_WORDS[t.period]}`}
        value={<span data-metric={`${t.label} ${PERIOD_WORDS[t.period]}`}>{figure(t.actual)}</span>} unit={`of ${figure(t.targetValue)}`}
        detail={t.met ? "Target met" : `${figure(t.left)} left`}>
        {meter(t.label, t.actual, t.targetValue, t.met)}
      </Figure>
    )),
  ];
  return (
    <section aria-label="Calling targets" data-viz="outreach">
      <FiguresBand label="Calling targets" action={form ? (
        <ResponsiveModal title={`Add a target for ${whose}`} triggerLabel="Add a target"
          description="Any number a report counts, a value and a period. Outreach calls a day or a week are the calling targets." variant="secondary" icon="none">
          <AddTargetForm ownerId={ownerId} {...form} workingDays={progress.week.workingDays} />
        </ResponsiveModal>
      ) : undefined}>
        {cells}
      </FiguresBand>
    </section>
  );
}

const PERIOD_WORDS = { day: "today", week: "this week", month: "this month", quarter: "this quarter", year: "this year" } as const;
const figure = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: 2 });

/** What Add a target offers: the one-number report presets, what is set now, and the currencies. */
async function addTargetProps(progress: Awaited<ReturnType<typeof loadCallTargets>>) {
  const [{ presets }, { currencies, defaultCurrency }] = await Promise.all([dashboardCatalog(db), getSettings(db)]);
  // The calling targets first, offered before the first call is made too, as the card always was.
  const calls = presets.some((p) => p.key === "outreach_calls") ? [] : [presetByKey("outreach_calls")!];
  const measures = targetPresetOptions([...calls, ...presets]).sort((a, b) => Number(b.key === "outreach_calls") - Number(a.key === "outreach_calls"));
  const current: Record<string, number> = {};
  for (const t of progress.measures) if (t.preset && t.periodStart === null) current[`${t.preset}:${t.period}`] = t.targetValue;
  for (const period of ["day", "week"] as const) if (progress.set[period] !== null) current[`outreach_calls:${period}`] = progress.set[period]!;
  return { measures, current, currencies, defaultCurrency };
}
