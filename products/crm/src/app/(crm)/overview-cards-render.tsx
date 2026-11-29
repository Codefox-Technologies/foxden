import { seesTeam } from "@/modules/auth/sees-team";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { hrefWith, textParam } from "@codefox/shared/list/params";
import { businessTimeZone } from "@/config/env";
import { listUsers, type SessionUser } from "@/modules/auth/service";
import { salesOverview } from "@/modules/reporting/sales-overview";
import { businessDateString, datesIn, isWorkingDate } from "@/common/business-days";
import { listOpenTasks } from "@/modules/tasks/service";
import { getSettings } from "@/modules/settings/registry";
import { leadSourceLabel } from "@/modules/leads/constants";
import { picklistLooks } from "@/modules/settings/picklists";
import { LEAD_INVENTORY_STAGES } from "@/modules/leads/inventory";
import { overviewStageWord } from "@/modules/reporting/overview-progress";
import { OVERVIEW_CARD_OPTIONS, overviewParts, type OverviewCardRange, type OverviewLayout, type OverviewWidgetKey } from "@/modules/settings/overview-cards";
import { resolveFilters, widgetHints } from "@/modules/dashboards/widgets";
import { overviewEngineNumbers } from "@/modules/dashboards/card";
import { builtinRenamed } from "@/modules/dashboards/builtins";
import type { DashboardFilters, Widget } from "@/modules/dashboards/spec";
import { WeekCommitments } from "./week-commitments";
import { weekScope } from "./week-scope";
import { overviewWindow } from "./overview-window";
import { PipelineMovement, PipelineNow } from "./sales-journey";
import { CloseDates } from "./close-dates";
import { OutreachSection } from "./outreach-section";
import { MeetingsSection } from "./meetings-section";
import { LeadInventory } from "./lead-inventory";
import { CallTargets, loadCallTargets } from "./call-targets";
import { datesCallTarget } from "./call-target-lines";
import { WidgetSlot } from "./dashboard/widget-body";
import { Clock } from "./dashboard/viz";
import { OverviewWidgetSkeleton } from "./overview-board";
import { CardSetting } from "./card-setting";
import { renameRecords } from "@/modules/leads/noun";
import { dateLocale } from "@/common/date-format";

/**
 * The Overview's person and dates, and a dashboard widget's context over them:
 * all a widget on the Overview needs, without the Overview's own numbers.
 */
export async function overviewScope(user: SessionUser, params: Record<string, string | string[] | undefined>, remembered?: string) {
  const people = seesTeam(user) ? await listUsers(db) : [];
  const subject = weekScope(user, textParam(params.owner), people);
  const owner = subject?.id;
  const now = new Date();
  const settings = await getSettings(db);
  const period = overviewWindow(params, now, remembered, settings.fiscalYearStartMonth);
  const fromDate = businessDateString(period.window.from);
  const toDate = businessDateString(new Date(period.window.to.getTime() - 1));
  const day = (date: string) => new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
  const dates = fromDate === toDate ? day(fromDate) : `${day(fromDate)} to ${day(toDate)}`;
  // A dashboard widget somebody put here counts over the Overview's dates and person (Corwin).
  const filters: DashboardFilters = { range: "custom", from: fromDate, to: toDate, ...(owner ? { owner } : {}) };
  const ctx = { db, userId: user.id, resolved: resolveFilters(filters, { userId: user.id, now, fiscalYearStartMonth: settings.fiscalYearStartMonth }), now, cache: new Map() };
  return { user, people, subject, team: !subject, owner, now, period, settings, fromDate, toDate, dates, filters, ctx };
}

/**
 * What the Overview's cards are drawn from, for one person and one stretch of
 * dates, and each card drawn from it. The page draws every card it shows with
 * these, and so does the edit mode's preview of one card (Corwin: Edit
 * makes no round trip for the whole page, only for the card that changed).
 */
export async function loadOverview(user: SessionUser, params: Record<string, string | string[] | undefined>, remembered?: string) {
  const scope = await overviewScope(user, params, remembered);
  const { team, owner, now, period, settings, ctx } = scope;
  const zone = businessTimeZone();
  // Started now, read by the strip and Outreach's target below; the catch only stops an early error being unhandled.
  loadCallTargets(owner ?? null).catch(() => {});
  const [sales, backlog, t, tc, locale, tl, targets, looks] = await Promise.all([
    salesOverview(db, { ...period.window, meetingWindow: period.meetings.window, previous: period.previous, meetingPrevious: period.meetings.previous, ownerId: owner, mode: period.mode }, now),
    // As many as Next commitments can be set to list; it shows its own number of them.
    listOpenTasks(db, { ownerId: owner, includeIdentity: true, limit: OVERVIEW_CARD_OPTIONS.commitments.limit!.max }),
    getTranslations("dashboard"),
    getTranslations("common"),
    getLocale(),
    getTranslations("leads"),
    loadCallTargets(owner ?? null),
    picklistLooks(db),
  ]);
  // The calling target over the whole range, beside Outreach calls (Bastian).
  const whole = period.meetings.window;
  const callTarget = datesCallTarget(targets, period.query.range ?? period.range, datesIn(whole, whole.to).filter((date) => isWorkingDate(date)).length);
  const tasksHref = hrefWith("/tasks", { owner });
  // Reports keeps the same remembered dates; the link names them anyway, so it opens on these.
  const callsHref = hrefWith("/reports", { tab: "calls", ...period.query, callDir: "outbound", callRep: owner });
  // Every drill-down carries the dates and the counting, and so does its way back.
  const drillParams = { owner, ...period.query };
  const since = sales.leadsToDate.since && new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "short", year: "numeric", timeZone: zone }).format(new Date(sales.leadsToDate.since));
  const leadLabels = {
    stage: Object.fromEntries(LEAD_INVENTORY_STAGES.map((key) => [key, overviewStageWord(settings.leadStageLabels, key, (slug) => tl(`statuses.${slug}`))])),
    source: Object.fromEntries(sales.leadsToDate.groups.map((group) => [group.source, group.source === "-" ? "Source not set" : leadSourceLabel(group.source, settings.leadSources, tl, looks) === group.source ? group.sourceLabel ?? group.source : leadSourceLabel(group.source, settings.leadSources, tl, looks)!])),
    region: Object.fromEntries(sales.leadsToDate.groups.map((group) => [group.region, group.region === "-" ? "Region not set" : group.region])),
  };
  // The Overview's counts and sums come from the report engine, as a dashboard's do (Anselm).
  const engine = await overviewEngineNumbers(ctx);
  return { ...scope, sales, backlog, t, tc, locale, callTarget, tasksHref, callsHref, drillParams, since, leadLabels, engine };
}
type OverviewData = Awaited<ReturnType<typeof loadOverview>>;

/**
 * One of the Overview's own cards, drawn from `d`, as the layout sets it: the
 * cards inside it shown by `off`, and its title, parts and rows by its
 * Configure panel (Corwin). `d` is already over the card's own period
 * when it keeps one (`overviewOwnCard`).
 */
function overviewCardBody(d: OverviewData, key: OverviewWidgetKey, layout: Pick<OverviewLayout, "off" | "cards">): ReactNode {
  const { t, tc, sales, owner, team, subject, drillParams } = d;
  const config = layout.cards?.[key];
  const title = config?.title;
  const parts = overviewParts(key, layout.cards, layout.off);
  // A card keyed by how it is set, so a breakdown it no longer offers is not the one left open.
  const keyed = `${key}-${owner ?? "team"}-${parts.join()}`;
  const limit = config?.limit ?? OVERVIEW_CARD_OPTIONS.commitments.limit!.fallback;
  const backlog = { ...d.backlog, rows: d.backlog.rows.slice(0, limit) };
  switch (key) {
    case "callTargets": return <CallTargets key={key} ownerId={owner} whose={team ? "the team" : subject!.name} canSet={d.user.role === "admin"} parts={parts} />;
    case "pipelineNow": return <PipelineNow key={key} data={sales} drillParams={drillParams} open={d.engine.openPipeline.money} title={title} parts={parts}
      commissionEdit={d.user.role === "admin" ? <CardSetting setting="expected_commission_pct" title="Expected commission" description={renameRecords("The share of the weighted pipeline the estimate takes, here, on the Opportunities page and on each opportunity. Leave it blank to show no estimate.", d.settings)}
        fields={[{ name: "value", label: "Commission rate (%)", value: sales.commissionPct, max: 100, optional: true }]} /> : undefined} />;
    case "closeDates": return <CloseDates key={key} ownerId={owner} title={title} now={d.now} />;
    case "leadsToDate": return <LeadInventory key={keyed} title={title} parts={parts} groups={sales.leadsToDate.groups} total={sales.leadsToDate.total} labels={d.leadLabels} toDate={{ params: drillParams, now: sales.leadInventory.groups, since: d.since, convertedPeople: sales.leadsToDate.convertedPeople }} />;
    case "outreach": return <OutreachSection key={key} data={sales} callsHref={d.callsHref} drillParams={drillParams} parts={parts} title={title} callTarget={d.callTarget} engine={d.engine} />;
    case "meetings": return <MeetingsSection key={key} data={sales} drillParams={drillParams} title={title} parts={parts} />;
    case "leadProgress": return <LeadInventory key={`${keyed}-period`} title={title} parts={parts} groups={sales.leadProgress.groups} total={sales.leadProgress.total} labels={d.leadLabels} period={{ params: drillParams, mode: d.period.mode }} />;
    case "pipelineMovement": return <PipelineMovement key={key} data={sales} drillParams={drillParams} title={title} parts={parts} />;
    case "commitments": return <section key={key} aria-labelledby="commitments-title">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="commitments-title" className="text-lg font-semibold">{title ?? t("nextCommitments")}</h2>
        <Link href={d.tasksHref} className="text-xs font-medium text-accent-700 hover:underline">{t("viewAllTasks", { count: backlog.total })} →</Link>
      </div>
      <div className="mb-4 flex flex-wrap gap-4 text-xs text-muted-foreground">
        {team && <Link href="/tasks?owner=unassigned" className="hover:text-accent-700">Needs an owner <strong>{backlog.byOwner.find((row) => row.ownerId === null)?.open ?? 0}</strong></Link>}
        <Link href={hrefWith("/tasks", { owner, status: "overdue" })} className="hover:text-accent-700">Overdue <strong>{backlog.overdue}</strong></Link>
        <Link href={hrefWith("/tasks", { owner, due: "today" })} className="hover:text-accent-700">Due today <strong>{backlog.byWindow.today}</strong></Link>
      </div>
      <WeekCommitments tasks={backlog.rows} team={team} now={d.now} locale={d.locale}
        labels={{ unassigned: tc("unassigned"), noDueDate: tc("noDueDate"), other: t("otherFollowups"),
          empty: t("noAssignedTasks"), emptyHint: team ? t("teamClearHint") : t("personClearHint"),
          shown: (count) => t("groupTasksShown", { count }),
        }} />
      {backlog.total > backlog.rows.length && <p className="mt-3 text-xs text-muted-foreground">{t("commitmentPreview", { count: backlog.rows.length })}</p>}
    </section>;
  }
}

/**
 * One of the Overview's own cards, over its own period when it keeps one
 * (each period loaded once, by `load`), with a clock saying which, as a
 * dashboard widget with a period of its own says it.
 */
export async function overviewOwnCard(load: (range?: OverviewCardRange) => Promise<OverviewData>, key: OverviewWidgetKey, layout: Pick<OverviewLayout, "off" | "cards">): Promise<ReactNode> {
  const range = layout.cards?.[key]?.range;
  const body = overviewCardBody(await load(range), key, layout);
  if (!range) return body;
  const d = await load(range);
  const t = await getTranslations("dashboards");
  return <div className="space-y-2"><Clock>{t(`ranges.${range}`)}: {d.dates}</Clock>{body}</div>;
}

/**
 * Each period an Overview's cards keep, loaded once: the page's own (`page`,
 * when it is already loaded), and any card's fixed one, for the same person
 * and counting.
 */
export function overviewLoader(user: SessionUser, query: Record<string, string | string[] | undefined>, page?: OverviewData) {
  const loads = new Map<string, Promise<OverviewData>>(page ? [["", Promise.resolve(page)]] : []);
  return (range?: OverviewCardRange) => {
    const at = range ?? "";
    if (!loads.has(at)) loads.set(at, loadOverview(user, range ? { owner: query.owner, mode: page?.period.mode ?? query.mode, range } : query));
    return loads.get(at)!;
  };
}

/** A dashboard widget on the Overview, counted over its dates and person, with a clock saying which. */
export function overviewWidgetBody(d: Pick<OverviewData, "ctx" | "dates">, widget: Widget): ReactNode {
  const hints = widget.kind === "text" ? [] : widgetHints(widget, d.ctx.resolved);
  const clock = hints.includes("live") ? <Clock now>Now</Clock> : hints.includes("own_period") ? <Clock>Its own period</Clock> : <Clock>{d.dates}</Clock>;
  const body = <Suspense key={widget.id} fallback={<OverviewWidgetSkeleton widget={widget} />}><WidgetSlot widget={widget} ctx={d.ctx} clock={clock} /></Suspense>;
  // A ready-made panel draws its fixed heading: the name somebody gave it goes above, as on a dashboard.
  if (!builtinRenamed(widget)) return body;
  return <div key={widget.id}><p className="mb-1.5 line-clamp-2 text-xs font-medium text-muted-foreground" title={widget.title}>{widget.title}</p>{body}</div>;
}
