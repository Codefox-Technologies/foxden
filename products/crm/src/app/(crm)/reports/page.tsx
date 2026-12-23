import { seesTeam } from "@/modules/auth/sees-team";
import { DatePicker } from "@brand/react/DateField";
import { Suspense } from "react";
import { CalendarRange } from "lucide-react";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { businessTimeZone } from "@/config/env";
import { listUsers } from "@/modules/auth/service";
import { businessDateString } from "@/common/business-days";
import { optionList } from "@/modules/settings/option-lists";
import { getSettings } from "@/modules/settings/registry";
import { hrefWith } from "@codefox/shared/list/params";
import { PeriodPicker } from "@/components/period-picker";
import { FilterForm } from "@/components/filter-form";
import { Button } from "@/components/ui";
import { FilterMenu } from "@brand/react/Filter";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { OVERVIEW_PERIOD_COOKIE, overviewWindow } from "../overview-window";
import { RememberPeriod } from "../remember-period";
import { CallsTab } from "./calls-tab";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { ReportsHome } from "./reports-home";
import {
  RANGES,
  hiddenParams,
  isCallLog,
  parseReportParams,
  reportsHref,
  type Drill,
  type ReportParams,
} from "./params";
import { dateLocale } from "@/common/date-format";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reports" };

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const [t, tc, td] = await Promise.all([getTranslations("reports"), getTranslations("common"), getTranslations("dashboards")]);
  const params = await searchParams;
  if (!isCallLog(params)) return <ReportsHome viewer={{ id: user.id, role: user.role }} />;
  const now = new Date();
  const [settings, outcomeItems, reps] = await Promise.all([getSettings(db), optionList(db, "call_outcome"), listUsers(db)]);
  const parsed = parseReportParams(params, outcomeItems.map((o) => o.key));
  // One range across the Overview and Reports: a link that names its dates wins, otherwise the remembered
  // ones do, and either way they are remembered below.
  const period = overviewWindow(
    { ...parsed.dates, mode: params.mode },
    now,
    (await cookies()).get(OVERVIEW_PERIOD_COOKIE)?.value,
    settings.fiscalYearStartMonth,
  );

  // `callRep` names a rep; `callMine=1` is the older way of saying "the viewer".
  const namedRep = reps.find((u) => u.id === parsed.callRep);
  const ownerId = namedRep?.id ?? (parsed.callMine ? user.id : undefined);
  const rep = reps.find((u) => u.id === ownerId);
  // A rep who has left stays in the picker while they are the one shown: the calls are still theirs.
  const pickable = reps.filter((u) => (!u.disabledAt && u.kind === "person") || u.id === ownerId);
  // A `callRep` the roster cannot resolve is ignored by the query, so it is left out of every link.
  const current: ReportParams = parsed.callRep && !namedRep ? { ...parsed.current, callRep: undefined } : parsed.current;

  const back = reportsHref(current);
  // The Overview's own lists show a member their own records only, so a team-wide number opens one for an
  // admin, and a rep's number for that rep. Reports counts cumulatively, so its lists do too.
  const drill: Drill = (metric, extra = {}) =>
    seesTeam(user) || (extra.owner !== undefined && extra.owner === user.id)
      ? hrefWith("/overview/detail", { ...period.query, mode: "cumulative", metric, ...extra, back })
      : undefined;
  const scope = { window: period.window, drill };

  const zone = businessTimeZone();
  const dateLine = new Intl.DateTimeFormat(dateLocale(), { weekday: "long", day: "numeric", month: "long", timeZone: zone }).format(now);
  const fromDate = businessDateString(period.window.from);
  const toDate = businessDateString(new Date(period.window.to.getTime() - 1));
  const thisYear = [fromDate, toDate].every((date) => date.slice(0, 4) === businessDateString(now).slice(0, 4));
  const day = (date: string) =>
    new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "short", year: thisYear ? undefined : "numeric", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
  const dates = fromDate === toDate ? day(fromDate) : `${day(fromDate)} to ${day(toDate)}`;
  const rangeHref = (range: string) =>
    reportsHref(current, { range, from: range === "custom" ? fromDate : undefined, to: range === "custom" ? toDate : undefined });
  return (
    <div className="mx-auto w-full max-w-[1360px] space-y-5">
      <HeadBand composition="overview">
        <PageHeader
          back={{ href: "/reports", label: t("title") }}
          title={
            <span className="flex items-center gap-2">
              {rep ? <Avatar name={rep.name || rep.email} hue={personHue(rep.id)} person={rep.id} size="sm" /> : null}
              {t("home.list.calls")}
            </span>
          }
          description={
            <>
              {dateLine} · {rep ? rep.name || rep.email : t("wholeTeam")}
            </>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
                <PeriodPicker
                  label={t("periodLabel")}
                  moreLabel={td("moreRanges")}
                  value={period.range}
                  options={RANGES.map((value) => ({ value, label: td(`ranges.${value}`), href: rangeHref(value) }))}
                />
                <FilterForm action="/reports" className="flex min-w-0 items-center">
                  {hiddenParams(current, ["callRep", "callMine", "callPage"]).map(([k, v]) => (
                    <input key={k} type="hidden" name={k} value={v} />
                  ))}
                  <FilterMenu
                    submitOnChange
                    label={t("callScopeLabel")}
                    clearLabel={tc("clearFilters")}
                    // `callMine=1` shows the viewer selected rather than "All reps".
                    defaultValue={{ callRep: ownerId ?? "" }}
                    facets={[
                      {
                        name: "callRep",
                        label: t("callScopeLabel"),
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
            </div>
          }
        />
      </HeadBand>

      {period.range === "custom" ? (
        <FilterForm action="/reports" className="flex flex-wrap items-end gap-3">
          {hiddenParams(current, ["range", "from", "to", "callPage"]).map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <input type="hidden" name="range" value="custom" />
          <label className="space-y-1 text-xs">{t("callFromLabel")}<DatePicker name="from" defaultValue={period.fromValue} required /></label>
          <label className="space-y-1 text-xs">{t("callToLabel")}<DatePicker name="to" defaultValue={period.toValue} required /></label>
          <Button type="submit" variant="secondary">{t("applyDates")}</Button>
        </FilterForm>
      ) : null}
      {period.error ? <p role="alert" className="text-sm text-danger-700">{period.error}</p> : null}
      <RememberPeriod name={OVERVIEW_PERIOD_COOKIE} value={new URLSearchParams(period.query).toString()} />
      <p className="-mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
        <CalendarRange size={14} aria-hidden className="shrink-0" />
        <strong className="font-medium text-foreground">{dates}</strong>
      </p>

      <div data-viz="outreach" className="contents">
        <Suspense key={reportsHref(current)} fallback={<Loading><Skeleton height={420} /></Loading>}>
          <CallsTab parsed={parsed} current={current} scope={scope} ownerId={ownerId} pageSize={25} now={now} />
        </Suspense>
      </div>
    </div>
  );
}
