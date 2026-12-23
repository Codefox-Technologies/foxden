import { seesTeam } from "@/modules/auth/sees-team";
import { DatePicker } from "@brand/react/DateField";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { CalendarRange, UserRoundCheck } from "lucide-react";
import { Fragment } from "react";

import { db } from "@/db/client";
import { ADMIN_ONLY, requireUser } from "@/lib/session";
import { hrefWith, textParam } from "@codefox/shared/list/params";
import { businessTimeZone } from "@/config/env";
import { firstShownHref } from "@/modules/settings/pages";
import { Button, LinkButton } from "@/components/ui";
import { Avatar } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";
import { FilterMenu } from "@brand/react/Filter";
import { hiddenNow } from "./page-switch";
import { OVERVIEW_PERIOD_COOKIE } from "./overview-window";
import { RANGES } from "./reports/params";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { PeriodPicker } from "@/components/period-picker";
import { getTranslations } from "next-intl/server";
import { FilterForm } from "@/components/filter-form";
import { isOverviewWidget, overviewShown } from "@/modules/settings/overview-cards";
import { overviewLayoutFor } from "@/modules/settings/overview-layout";
import { ChartTips } from "./dashboard/viz";
import { OverviewBoard, OverviewCardsMenu, OverviewEditButton, ResetOverviewButton } from "./overview-board";
import { RememberPeriod } from "./remember-period";
import { BusinessClockBanner } from "./business-clock";
import { FirstRecords } from "./first-records";
import { anyRecord } from "@/modules/records/first";
import { activeUserIdByEmail } from "@/modules/auth/members";
import { loadOverview, overviewLoader, overviewOwnCard, overviewWidgetBody } from "./overview-cards-render";
import { recordWords } from "@/lib/record-words";
import { dateLocale } from "@/common/date-format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Overview" };

export default async function MyWeekPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const hidden = await hiddenNow();
  if (hidden.has("myWeek")) redirect(firstShownHref(hidden));
  const params = await searchParams;
  const d = await loadOverview(user, params, (await cookies()).get(OVERVIEW_PERIOD_COOKIE)?.value);
  const { people, subject, team, owner, now, period, settings, fromDate, toDate, dates, since, t } = d;
  const mine = subject?.id === user.id;
  const zone = businessTimeZone();
  // Their own layout once they changed it with Customise, else the team's starting one (Anselm).
  const overview = await overviewLayoutFor(db, user.id, settings);
  // The instance's words for a lead and an opportunity (Corwin).
  const w = await recordWords();
  // A fresh install names no delivery owner, so every won opportunity's kickoff task would wait unassigned: said
  // here, beside the clock, so a manager names one before the first win (the kickoff task says it too, #3366).
  const empty = !(await anyRecord(db));
  const kickoffUnowned = !empty && user.role === "admin" && !(await activeUserIdByEmail(db, settings.deliveryOwner));
  const title = team ? t("teamWeek") : mine ? t("title") : t("personWeek", { name: subject!.name });
  const dateLine = new Intl.DateTimeFormat(dateLocale(), {
    weekday: "long", day: "numeric", month: "long", timeZone: zone,
  }).format(now);
  const activePeople = people.filter((person) => !person.disabledAt && person.kind === "person");
  const td = await getTranslations("dashboards");
  const rangeHref = (range: string) => hrefWith("/", { owner: textParam(params.owner), range, ...(range === "custom" ? { from: fromDate, to: toDate } : {}), mode: period.mode });
  const modeHref = (mode: string) => hrefWith("/", { owner: textParam(params.owner), ...period.query, mode });
  // A card that keeps its own period is counted over it (Corwin), each period once.
  const load = overviewLoader(user, params, d);
  const bodies = Object.fromEntries(await Promise.all(overviewShown(overview.layout).map(async (key) =>
    [key, isOverviewWidget(key) ? await overviewOwnCard(load, key, overview.layout) : overviewWidgetBody(d, overview.layout.widgets.find((w) => w.id === key)!)] as const)));
  // ?edit=1 opens edit mode, as a dashboard's address does; the Edit button
  // opens it on the page itself, with no round trip (Corwin: "so slow ... and hangs").
  const editing = textParam(params.edit) === "1";
  const viewParams = { owner: textParam(params.owner), ...period.query };

  return (
    <ChartTips className="mx-auto w-full max-w-[1360px] space-y-5">
      {/* The head band in its overview composition (canon 4.1): the page head
          on the species' wash, its sentence the day and whose work it counts. */}
      <HeadBand composition="overview">
        <PageHeader
          data-overview-toolbar
          size="overview"
          title={<span className="flex items-center gap-2">{!team && !mine && <Avatar name={subject!.name} hue={personHue(subject!.id)} person={subject!.id} size="sm" />}{title}</span>}
          description={`${dateLine} · ${team ? "Whole sales team" : subject!.name}`}
          // A phone gets the actions as an even two-by-two, not a ragged wrap.
          actions={
          <div className="flex flex-wrap items-center gap-2 max-sm:grid max-sm:w-full max-sm:grid-cols-2 max-sm:*:w-full">
            {/* FilterForm, not a bare GET form: a bare one reloaded the whole
                document (Bastian: a custom range "took a while"). */}
            {seesTeam(user) && <FilterForm action="/" className="flex items-center gap-2 max-sm:*:flex-1">
              <input type="hidden" name="range" value={period.range} />
              <input type="hidden" name="mode" value={period.mode} />
              {period.range === "custom" && <><input type="hidden" name="from" value={period.fromValue} /><input type="hidden" name="to" value={period.toValue} /></>}
              <FilterMenu label={t("filterPerson")} submitOnChange className="max-sm:[&_.fx-filter-trigger]:flex-1 max-sm:[&_.fx-filter-trigger]:justify-center max-sm:[&>.fx-filter]:flex-1"
                defaultValue={{ owner: team ? "team" : owner ?? "team" }}
                facets={[{ name: "owner", label: t("viewWorkFor"), anyLabel: null, options: [
                  { value: "team", label: t("wholeTeam") },
                  ...activePeople.map((person) => ({ value: person.id, label: person.name, avatar: true })),
                ] }]} />
            </FilterForm>}
            {/* Their Overview differs from the team's: one click goes back (Corwin). Both hide while editing. */}
            {overview.own && <ResetOverviewButton />}
            <OverviewCardsMenu />
            <OverviewEditButton />
          </div>
          }
        />
      </HeadBand>
      {textParam(params.denied) === ADMIN_ONLY && user.role !== "admin" && (
        <p role="status" className="text-sm text-muted-foreground">That page changes the setup for everyone, so only a manager opens it. Ask a manager to make the change.</p>
      )}
      {empty && <FirstRecords hidden={hidden} />}
      <BusinessClockBanner admin={user.role === "admin"} />
      {kickoffUnowned && (
        <p role="status" className="fx-card flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 text-sm">
          <UserRoundCheck className="size-4 shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
          <span className="min-w-0 flex-1">{w("Nobody is named for kickoff tasks, so each won opportunity's kickoff task waits unassigned.")}</span>
          <LinkButton href="/settings/pipelines#kickoff" variant="secondary">Name who gets them</LinkButton>
        </p>
      )}
      <RememberPeriod name={OVERVIEW_PERIOD_COOKIE} value={new URLSearchParams(period.query).toString()} />
      {/* The widgets in this person's order (Anselm). Neighbours that
          count the same way share one heading, so wherever a widget is moved
          it still sits under what it counts. */}
      <OverviewBoard layout={overview.layout} team={overview.team} own={overview.own} admin={user.role === "admin"}
        editing={editing} bodies={bodies} filters={d.filters} query={viewParams} renderedAt={now.getTime()}
        // Each head keyed: it can reach the board after the row it sits in is drawn, and an
        // unkeyed element arriving late in a list is a React key warning.
        heads={{
          toDate: <p key="toDate" className="text-xs text-muted-foreground">{w("The pipeline as it stands now, and every stage leads have reached")}{since ? ` since ${since}` : ""}. The dates do not change these numbers.</p>,
          dates: <p key="dates" className="flex items-center gap-1.5 text-xs text-muted-foreground"><CalendarRange size={14} aria-hidden className="shrink-0" />
            <span><strong className="font-medium text-foreground">{dates}</strong> · {period.mode === "distinct" ? w("Each lead, meeting and opportunity counted once, at the last stage it reached in these dates.") : "Counted at every stage reached in these dates, so a booked meeting that sat counts as both."}</span></p>,
          controls: <div key="controls" className="flex flex-wrap items-center gap-2">
            <PeriodPicker label="Reporting period" moreLabel={td("moreRanges")} value={period.range} options={RANGES.map((value) => ({ value, label: td(`ranges.${value}`), href: rangeHref(value) }))} />
            <SegmentedLinks label="Counting" value={period.mode} options={[{ value: "cumulative", label: "Cumulative" }, { value: "distinct", label: "Distinct" }]} href={modeHref} />
          </div>,
          below: <Fragment key="below">
            {/* Keyed: the board draws these two from an array, once they reach it from the server. */}
            {period.range === "custom" && <FilterForm key="dates" action="/" className="flex flex-wrap items-end gap-3">
              <input type="hidden" name="range" value="custom" />
              <input type="hidden" name="mode" value={period.mode} />
              {owner && <input type="hidden" name="owner" value={owner} />}
              <label className="space-y-1 text-xs">From<DatePicker name="from" defaultValue={period.fromValue} required /></label>
              <label className="space-y-1 text-xs">To<DatePicker name="to" defaultValue={period.toValue} required /></label>
              <Button type="submit" variant="secondary">Apply dates</Button>
            </FilterForm>}
            {period.error && <p key="error" role="alert" className="text-sm text-danger-700">{period.error}</p>}
          </Fragment>,
        }} />
    </ChartTips>
  );
}
