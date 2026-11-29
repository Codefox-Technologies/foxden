import { seesTeam } from "@/modules/auth/sees-team";
import { DatePicker } from "@brand/react/DateField";
import { Suspense } from "react";
import { EngagementSetting, ReportTabsSetting } from "../card-setting";
import Link from "next/link";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { Activity, CalendarRange, Hourglass, Inbox, LayoutDashboard, Phone, Video, type LucideIcon } from "lucide-react";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { features, businessTimeZone } from "@/config/env";
import { listUsers } from "@/modules/auth/service";
import { businessDateString } from "@/common/business-days";
import type { VizFamily } from "@/common/tones";
import { optionList } from "@/modules/settings/option-lists";
import { getSettings } from "@/modules/settings/registry";
import { shownReportTabs } from "@/modules/settings/report-tabs";
import { hrefWith } from "@codefox/shared/list/params";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { PeriodPicker } from "@/components/period-picker";
import { FilterForm } from "@/components/filter-form";
import { Button, Input } from "@/components/ui";
import { FilterMenu } from "@brand/react/Filter";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { OVERVIEW_PERIOD_COOKIE, overviewWindow } from "../overview-window";
import { RememberPeriod } from "../remember-period";
import { CallsTab } from "./calls-tab";
import { CycleTab } from "./cycle-tab";
import { EngagementTab } from "./engagement-tab";
import { LeadsTab } from "./leads-tab";
import { MeetingsTab } from "./meetings-tab";
import { OpenedCard } from "./opened-card";
import { OverviewTab } from "./overview-tab";
import { ReportsHome } from "./reports-home";
import { SignatureCard } from "./signature-card";
import { TabSkeleton } from "./tab-skeleton";
import {
  RANGES,
  hiddenParams,
  parseReportParams,
  reportsHref,
  type Drill,
  type ReportParams,
  type ReportTab,
} from "./params";
import { dateLocale } from "@/common/date-format";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reports" };

const TAB_ICONS: Record<ReportTab, LucideIcon> = {
  overview: LayoutDashboard,
  leads: Inbox,
  calls: Phone,
  cycle: Hourglass,
  meetings: Video,
  engagement: Activity,
};

/** What each tab's charts measure, so they wear that family's hue; Overview and Sales cycle are the pipeline's. */
const TAB_FAMILY: Record<ReportTab, VizFamily> = {
  overview: "pipeline",
  leads: "leads",
  calls: "outreach",
  cycle: "pipeline",
  meetings: "meetings",
  engagement: "emails",
};

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const [t, tc, td] = await Promise.all([getTranslations("reports"), getTranslations("common"), getTranslations("dashboards")]);
  const params = await searchParams;
  const now = new Date();
  // The tabs the team shows (report_tabs_off, REP-11, Corwin): a link
  // naming a hidden one, or its filter, opens Reports' home.
  const [settings, outcomeItems] = await Promise.all([getSettings(db), optionList(db, "call_outcome")]);
  const { reportTabsOff } = settings;
  const tabs = shownReportTabs(reportTabsOff);
  // Any outcome on the instance's list filters the calls (Decision 5).
  const parsed = parseReportParams(params, outcomeItems.map((o) => o.key), tabs);
  const { tab } = parsed;
  // No list named, or one not shown: Reports' home, the reports themselves (Dorian). Overview,
  // the parser's fallback, opens only by name, so a bare /reports is always the home.
  if (!tabs.includes(tab) || (tab === "overview" && params.tab !== "overview")) return <ReportsHome viewer={{ id: user.id, role: user.role }} />;
  // One range across the Overview and Reports (Bastian): a link that
  // names its dates wins, otherwise the remembered ones do, and either way
  // they are remembered again below.
  const period = overviewWindow(
    { ...parsed.dates, mode: params.mode },
    now,
    (await cookies()).get(OVERVIEW_PERIOD_COOKIE)?.value,
    settings.fiscalYearStartMonth,
  );

  // Whose work: `callRep` names a rep; `callMine=1` is the older, id-free
  // way of saying "the viewer" and still works. Overview, Leads and Calls are
  // scoped to a rep; Sales cycle, Meetings and Engagement are the team's.
  const repScoped = tab === "overview" || tab === "leads" || tab === "calls";
  const reps = repScoped ? await listUsers(db) : [];
  const namedRep = reps.find((u) => u.id === parsed.callRep);
  const ownerId = namedRep?.id ?? (parsed.callMine ? user.id : undefined);
  const rep = reps.find((u) => u.id === ownerId);
  // A rep who has left still owns the calls they made, so they stay in the
  // picker while they are the one being looked at, just not otherwise.
  const pickable = reps.filter((u) => (!u.disabledAt && u.kind === "person") || u.id === ownerId);
  // A `callRep` the roster cannot resolve is already ignored by the query, so
  // carrying it in every link would let a shared URL claim a scope the page
  // is not showing.
  // Overview keeps its name in every link from it, or its next link would be Reports' home.
  const current: ReportParams = {
    ...(parsed.callRep && !namedRep && repScoped ? { ...parsed.current, callRep: undefined } : parsed.current),
    ...(tab === "overview" ? { tab: "overview" } : {}),
  };

  const back = reportsHref(current);
  // The Overview's own lists, in these dates and back to this page. They show
  // a member their own records only, so a team-wide number opens one for an
  // admin, and a rep's number for that rep. Reports counts cumulatively (every
  // stage reached in the dates), so its lists do too, whatever the Overview
  // was last set to.
  const drill: Drill = (metric, extra = {}) =>
    seesTeam(user) || (extra.owner !== undefined && extra.owner === user.id)
      ? hrefWith("/overview/detail", { ...period.query, mode: "cumulative", metric, ...extra, back })
      : undefined;
  const scope = { window: period.window, drill, range: period.query.range as (typeof RANGES)[number], ownerId };

  const zone = businessTimeZone();
  const dateLine = new Intl.DateTimeFormat(dateLocale(), { weekday: "long", day: "numeric", month: "long", timeZone: zone }).format(now);
  const fromDate = businessDateString(period.window.from);
  const toDate = businessDateString(new Date(period.window.to.getTime() - 1));
  // The year shows once the dates leave this one, or "1 Oct to 13 Oct" would hide a year of them.
  const thisYear = [fromDate, toDate].every((date) => date.slice(0, 4) === businessDateString(now).slice(0, 4));
  const day = (date: string) =>
    new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "short", year: thisYear ? undefined : "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
  const dates = fromDate === toDate ? day(fromDate) : `${day(fromDate)} to ${day(toDate)}`;
  const rangeHref = (range: string) =>
    reportsHref(current, { range, from: range === "custom" ? fromDate : undefined, to: range === "custom" ? toDate : undefined });
  // Engagement reads a rollup whose window is fixed at 90 days, so a date
  // control there would move nothing; the dates stay remembered for the rest.
  const dated = tab !== "engagement";

  return (
    <div className="mx-auto w-full max-w-[1360px] space-y-5">
      <HeadBand composition="overview">
        <PageHeader
          back={{ href: "/reports", label: t("title") }}
          title={
            <span className="flex items-center gap-2">
              {rep ? <Avatar name={rep.name || rep.email} hue={personHue(rep.id)} person={rep.id} size="sm" /> : null}
              {t("home.lists")}
            </span>
          }
          description={
            <>
              {dateLine} · {rep ? rep.name || rep.email : t("wholeTeam")}
            </>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {dated ? (
                <PeriodPicker
                  label={t("periodLabel")}
                  moreLabel={td("moreRanges")}
                  value={period.range}
                  options={RANGES.map((value) => ({ value, label: td(`ranges.${value}`), href: rangeHref(value) }))}
                />
              ) : null}
              {repScoped ? (
                /* A picker rather than a row of names: bounded whatever the
                   headcount, searchable past twelve reps, and it submits on pick. */
                <FilterForm action="/reports" className="flex min-w-0 items-center">
                  {hiddenParams(current, ["callRep", "callMine", "callPage"]).map(([k, v]) => (
                    <input key={k} type="hidden" name={k} value={v} />
                  ))}
                  <FilterMenu
                    submitOnChange
                    label={tab === "calls" ? t("callScopeLabel") : t("viz.repLabel")}
                    clearLabel={tc("clearFilters")}
                    // `callMine=1` scopes to the viewer without naming them, so the
                    // menu shows them selected rather than "All reps".
                    defaultValue={{ callRep: ownerId ?? "" }}
                    facets={[
                      {
                        name: "callRep",
                        label: tab === "calls" ? t("callScopeLabel") : t("viz.repLabel"),
                        anyLabel: t("callScopeAll"),
                        options: pickable.map((u) => ({
                          value: u.id,
                          label: u.id === user.id ? t("callScopeOwn") : u.name || u.email,
                          avatar: u.name || u.email,
                        })),
                      },
                    ]}
                  />
                </FilterForm>
              ) : null}
            </div>
          }
        />
      </HeadBand>

      {/* Links, not a client tablist: the tab is server state, so the queries
          for the other four tabs never run. */}
      <div className="flex flex-wrap items-center gap-2">
      <SegmentedLinks
        label={t("tabsLabel")}
        value={tab}
        options={tabs.map((name) => {
          const Icon = TAB_ICONS[name];
          return {
            value: name,
            label: (
              <span className="inline-flex items-center gap-1.5">
                <Icon size={14} aria-hidden />
                {t(`tabs.${name}`)}
              </span>
            ),
          };
        })}
        href={(name) => reportsHref(current, { tab: name })}
        className="w-fit max-w-full overflow-x-auto"
      />
      {/* An admin picks the tabs for the team, here on the strip (REP-11). */}
      <ReportTabsSetting off={reportTabsOff} />
      </div>

      {dated && period.range === "custom" ? (
        <FilterForm action="/reports" className="flex flex-wrap items-end gap-3">
          {hiddenParams(current, ["range", "from", "to", "callPage", "meetPage"]).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <input type="hidden" name="range" value="custom" />
          <label className="space-y-1 text-xs">{t("callFromLabel")}<DatePicker name="from" defaultValue={period.fromValue} required /></label>
          <label className="space-y-1 text-xs">{t("callToLabel")}<DatePicker name="to" defaultValue={period.toValue} required /></label>
          <Button type="submit" variant="secondary">{t("applyDates")}</Button>
        </FilterForm>
      ) : null}
      {dated && period.error ? <p role="alert" className="text-sm text-danger-700">{period.error}</p> : null}
      <RememberPeriod name={OVERVIEW_PERIOD_COOKIE} value={new URLSearchParams(period.query).toString()} />
      <p className="-mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
        <CalendarRange size={14} aria-hidden className="shrink-0" />
        <strong className="font-medium text-foreground">{dated ? dates : t("engagementWindow")}</strong>
        {tab === "overview" || tab === "leads" ? <span>· {t("viz.counted")}</span> : null}
      </p>

      {/* Keyed on the whole URL: every filter, bucket and page link changes the
          body, and the skeleton shows while the new one is on its way.
          `contents`: the family's hue reaches the cards without a box of its own. */}
      <div data-viz={TAB_FAMILY[tab]} className="contents">
      <Suspense key={reportsHref(current)} fallback={<TabSkeleton tab={tab} signature={features.corsac() || features.corsacPaper()} />}>
        {tab === "overview" ? (
          <OverviewTab scope={scope} now={now}>
            {/* Only where Corsac can report a signed SOW: its completion rail
                or the paper sync. Without either, every win reads "no SOW". */}
            {features.corsac() || features.corsacPaper() ? <SignatureCard scope={scope} /> : null}
          </OverviewTab>
        ) : null}
        {tab === "leads" ? <LeadsTab scope={scope} current={current} by={parsed.leadsBy} now={now} /> : null}
        {tab === "calls" ? (
          <CallsTab parsed={parsed} current={current} scope={scope} ownerId={ownerId} pageSize={25} now={now}>
            {/* Only once Corsac's webhook is registered. */}
            {features.corsacActivity() ? <OpenedCard /> : null}
          </CallsTab>
        ) : null}
        {tab === "cycle" ? <CycleTab scope={scope} current={current} outcome={parsed.cycleOutcome} step={parsed.cycleStep} now={now} /> : null}
        {tab === "meetings" ? <MeetingsTab parsed={parsed} window={period.window} pageSize={25} now={now} /> : null}
        {tab === "engagement" ? <EngagementTab parsed={parsed} pageSize={25} bandsEdit={<EngagementSetting bands={settings.engagementBands} quietDays={settings.engagementQuietDays} weights={settings.engagementScore} />} /> : null}
      </Suspense>
      </div>
    </div>
  );
}
