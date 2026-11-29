import Link from "next/link";
import { lostReasonLabel } from "@/modules/deals/lost-reasons";
import { optionList } from "@/modules/settings/option-lists";
import { CalendarX2, MessageSquareWarning } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import { formatCentimes } from "@/common/money";
import { businessMonth } from "@/common/business-days";
import { monthRange } from "@codefox/shared/charts/geometry";
import { listUsers } from "@/modules/auth/service";
import { personAvatar } from "@/modules/contacts/avatar";
import { closingStageName, listPipelinesWithStages } from "@/modules/pipelines/service";
import { boardFaces } from "@/modules/deals/board-faces";
import {
  WINBACK_BUCKETS,
  countLostDeals,
  listLostDeals,
  lostDealSummary,
  lostDealTabCounts,
} from "@/modules/deals/repository";
import { todayIso } from "@/modules/portal/window";
import { Badge, type BadgeTone, LinkButton, NoValue, Pager, Table, Td, Th, cx, formatDate } from "@/components/ui";
import { ListFilterBar } from "@/components/list-filter-bar";
import { FilterMenu } from "@brand/react/Filter";
import { RecordCards, ViewSwitch, listView } from "@/components/record-cards";
import { SortableTh } from "@/components/sortable-th";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { CompanyMark } from "@/components/company-mark";
import { PagePastEnd } from "@/components/page-past-end";
import { EmptyState, PageHeader } from "@brand/react/feedback";
import { Avatar, Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { TestBadge } from "@/components/test-record";
import { getSettings } from "@/modules/settings/registry";
import { WinbackSetting } from "../../card-setting";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";
export const metadata = { title: "Win-Back Hub" };

const PAGE_SIZE = 50;

/** The windows the period select offers, in days. */
const PERIODS = ["30", "90", "180", "365"] as const;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const DAY_MS = 86_400_000;
/** Whole days from one plain ISO date to another, at UTC midnight on each side. */
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

export default async function WinBackHubPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireUser();
  const [t, td, tc, locale, params] = await Promise.all([
    getTranslations("deals.winback"),
    getTranslations("deals"),
    getTranslations("common"),
    getLocale(),
    searchParams,
  ]);

  const view = listView(params.view);
  const page = pageParam(params.page);
  const query = textParam(params.q);
  const ownerId = textParam(params.owner);
  const reason = textParam(params.reason);
  const pipelineSlug = textParam(params.pipeline);
  const period = enumParam(params.days, PERIODS);
  const month = typeof params.month === "string" && MONTH.test(params.month) ? params.month : undefined;
  // The tabs, in place of the "due for re-contact" box; an older link's
  // `due=1` lands on the tab that holds what it showed.
  const tab = enumParam(params.tab, WINBACK_BUCKETS) ?? (params.due === "1" ? "due" : undefined);
  const sort = textParam(params.sort);
  const dir = textParam(params.dir);
  const filters = {
    query,
    ownerId,
    reason,
    pipelineSlug,
    withinDays: period ? Number(period) : undefined,
    lostMonth: month,
    winback: tab,
  };

  const [rows, total, tabs, summary, users, pipelines, lostStage, lostOptions, settings] = await Promise.all([
    listLostDeals(db, { ...filters, sort, dir, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }),
    countLostDeals(db, filters),
    // Under everything but the tab, so each tab says what it holds before it is pressed.
    lostDealTabCounts(db, filters),
    lostDealSummary(db, filters),
    listUsers(db),
    listPipelinesWithStages(db),
    // The empty state names the stage a deal is lost in, as the pipeline calls it.
    closingStageName(db, "lost"),
    // A reason stored as its option's key reads as the option's label today (DEAL-05).
    optionList(db, "lost_reason"),
    // The due window and the trend's months are the team's.
    getSettings(db),
  ]);
  const dueDays = settings.winbackDueDays;
  const trendMonths = settings.winbackTrendMonths;
  const reasonLabel = (value: string) => lostReasonLabel(value, lostOptions) ?? value;
  const faces = await boardFaces(db, rows.map((d) => ({ ...d, status: "lost" })));
  const people = new Map(users.map((u) => [u.id, u]));

  const filtered = Boolean(query || ownerId || reason || pipelineSlug || period || month || tab);
  const today = todayIso();
  // The hub exists to say "call these back now", so the column that says it
  // carries the only colour in the row.
  const winbackTone = (date: string | null): BadgeTone => {
    if (date === null) return "neutral";
    const days = daysBetween(today, date);
    return days < 0 ? "serious" : days <= dueDays ? "warning" : "outline";
  };
  // How late or how soon while it is due, the date itself while it is still a
  // plan. No hover title: a titled element in a row is lifted over the row's
  // link (globals.css), and a press on it would open nothing.
  const winbackLabel = (date: string | null) => {
    if (date === null) return t("hub.notScheduled");
    const days = daysBetween(today, date);
    return days < 0 ? t("hub.daysLate", { count: -days }) : days <= dueDays ? t("hub.dueIn", { count: days }) : formatDate(date, locale);
  };
  const winbackBadge = (date: string | null, className?: string) => (
    <Badge tone={winbackTone(date)} className={className}>
      {winbackLabel(date)}
    </Badge>
  );

  /** This page with one filter changed, every other one and the view kept.
   *  `page` is deliberately absent: a different filter is a different list. */
  const listHref = (patch: Record<string, string | undefined | false> = {}) =>
    hrefWith("/deals/win-back", {
      q: query,
      owner: ownerId,
      reason,
      pipeline: pipelineSlug,
      days: period,
      month,
      tab,
      sort,
      dir,
      view: view === "cards" && "cards",
      ...patch,
    });

  // The reasons and the months as buckets: a press filters the list, a second
  // press on the same one lets it go. Each ignores its own filter (see
  // `lostDealSummary`), so the others stay on screen while one is picked.
  const shownReasonCount = summary.byReason.reduce((sum, row) => sum + row.count, 0);
  const reasonBuckets = summary.byReason.map((row) => ({
    key: row.reason ?? "",
    label: row.reason ? reasonLabel(row.reason) : t("hub.noReason"),
    count: row.count,
    share: summary.reasonTotal > 0 ? Math.round((row.count / summary.reasonTotal) * 100) : 0,
    href: row.reason ? listHref({ reason: row.reason === reason ? undefined : row.reason }) : undefined,
    on: Boolean(row.reason) && row.reason === reason,
  }));
  // A reason picked in the Filter menu, or under a month it has no losses in,
  // still gets its chip, pressed, so the press that lets it go stays on screen.
  if (reason && !reasonBuckets.some((b) => b.on)) {
    reasonBuckets.unshift({ key: reason, label: reasonLabel(reason), count: 0, share: 0, href: listHref({ reason: undefined }), on: true });
  }
  const otherReasons =
    summary.reasonGroups > summary.byReason.length
      ? { groups: summary.reasonGroups - summary.byReason.length, count: summary.reasonTotal - shownReasonCount }
      : null;

  // The breakdown is the top few reasons, so a reason filtered in from a link
  // (or an older bookmark) may not be among them — and a select whose value is
  // not an option silently shows the first one instead.
  const topReasons = summary.byReason.flatMap((row) => (row.reason ? [row.reason] : []));
  const reasonOptions = reason && !topReasons.includes(reason) ? [reason, ...topReasons] : topReasons;

  // The team's calendar months (`winback_trend_months`, twelve by default), not the months the query happened to emit —
  // `monthRange` says why. The keys are business months, as the buckets are;
  // a label is drawn from its key's UTC midnight, where no zone can move it.
  const monthFormat = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
  const monthLong = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" });
  const now = new Date();
  const lostByMonth = new Map(summary.byMonth.map((row) => [row.month, row.count]));
  const monthBuckets = monthRange(businessMonth(now, 1 - trendMonths), businessMonth(now)).map((key) => {
    const at = new Date(`${key}-01T00:00:00Z`);
    return { key, label: monthFormat.format(at), name: monthLong.format(at), count: lostByMonth.get(key) ?? 0 };
  });
  const monthMax = Math.max(1, ...monthBuckets.map((m) => m.count));

  // "Nothing matches these filters" leaves the reader hunting for the one they
  // set, so the empty state names them.
  const activeFilters = [
    query && `“${query}”`,
    ownerId && (people.get(ownerId)?.name ?? ownerId),
    reason && reasonLabel(reason),
    pipelineSlug && (pipelines.find((p) => p.slug === pipelineSlug)?.name ?? pipelineSlug),
    period && t("hub.lastDays", { count: period }),
    month && (monthBuckets.find((m) => m.key === month)?.name ?? month),
    tab && t(`hub.tabs.${tab}`),
  ].filter((v): v is string => Boolean(v));

  const multiPipeline = pipelines.length > 1;
  // Under the title: the company, and the pipeline where there is more than
  // one, so every row has the same two lines.
  const placeOf = (d: (typeof rows)[number]) =>
    [d.companyName, (multiPipeline || !d.companyName) && d.pipelineName].filter(Boolean).join(" · ");
  const ownerOf = (d: (typeof rows)[number]) =>
    d.ownerName ? (
      <Person name={d.ownerName} image={personAvatar(null, d.ownerId ? people.get(d.ownerId)?.email : null)} hue={personHue(d.ownerId)} person={d.ownerId} size="xs" />
    ) : null;
  const valueLost = summary.byCurrency.map((row) => formatCentimes(row.valueCentimes, row.currency)).join(" · ");

  // The Leads list's shape (Dorian's pattern): heading, the reasons and months
  // as buckets, one search bar with the filter and the view switch, tabs with
  // their counts, a results line, then the table, which fits the screen and
  // scrolls under its head.
  const pager = <Pager path="/deals/win-back" param="page" page={page} pageSize={PAGE_SIZE} total={total} shown={rows.length} />;

  return (
    <div className={cx("mx-auto w-full max-w-[1360px]", view !== "cards" && "fit-view")}>
      <HeadBand composition="collection">
        <PageHeader
          title={t("hub.title")}
          description={
            <>
              {t("hub.count", { count: tabs.all })} · {t("hub.callBack", { count: tabs.due, days: dueDays })}
            </>
          }
        />
      </HeadBand>

      {/* Drawn whatever the count ("Nothing lost in this view." when it is
          none), so moving between the tabs never moves the list and the page
          lands in its skeleton's shape (Corwin). */}
      <section
        aria-label={t("hub.breakdown")}
        className="fx-card mb-5 grid overflow-hidden border-t-2 border-t-[var(--fx-accent)] lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]"
      >
        <div className="min-w-0 border-b border-border px-4 py-3 lg:border-r lg:border-b-0">
          <h2 className="flex items-center gap-2 text-xs text-muted-foreground">
            <MessageSquareWarning size={15} className="shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
            {t("hub.reasons")}
          </h2>
          {reasonBuckets.length > 0 ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {reasonBuckets.map((b) => {
                const body = (
                  <>
                    <span className="max-w-56 truncate font-medium">{b.label}</span>
                    <span className="tabular-nums text-foreground">{b.count}</span>
                    <span className="tabular-nums text-muted-foreground">{b.share}%</span>
                  </>
                );
                const chip = "inline-flex max-w-full min-w-0 items-center gap-2 rounded-full border px-2.5 py-0.5 text-xs";
                return b.href ? (
                  <Link
                    key={b.key}
                    href={b.href}
                    scroll={false}
                    aria-current={b.on ? "true" : undefined}
                    title={b.on ? t("hub.showAll") : t("hub.showOnly", { name: b.label })}
                    className={cx(
                      chip,
                      "transition-colors",
                      b.on
                        ? "border-[var(--fx-accent)] bg-[var(--fx-accent-soft)] text-foreground"
                        : "border-border bg-card hover:border-accent-300 hover:text-foreground",
                    )}
                  >
                    {body}
                  </Link>
                ) : (
                  <span key={b.key} className={cx(chip, "border-dashed border-border text-muted-foreground")}>
                    {body}
                  </span>
                );
              })}
              {otherReasons ? (
                <span className="inline-flex items-center gap-2 rounded-full px-1 py-1 text-xs text-muted-foreground">
                  {t("hub.moreReasons", { count: otherReasons.groups })}
                  <span className="tabular-nums">{otherReasons.count}</span>
                </span>
              ) : null}
            </div>
          ) : (
            <p className="mt-2.5 text-xs text-muted-foreground">{summary.total > 0 ? t("hub.reasonsEmpty") : t("hub.noneInView")}</p>
          )}
        </div>
        <div className="min-w-0 px-4 py-3">
          <h2 className="flex items-center gap-2 text-xs text-muted-foreground">
            <CalendarX2 size={15} className="shrink-0 text-[var(--fx-accent-ink)]" aria-hidden />
            {t("hub.months", { months: trendMonths })}
            <span className="ml-auto">
              <WinbackSetting dueDays={dueDays} trendMonths={trendMonths} />
            </span>
          </h2>
          <ol className="mt-1.5 grid gap-1" style={{ gridTemplateColumns: `repeat(${trendMonths}, minmax(0, 1fr))` }}>
            {monthBuckets.map((m) => {
              const on = m.key === month;
              const body = (
                <>
                  <span className={cx("block text-xs tabular-nums", m.count > 0 ? "font-medium text-foreground" : "text-muted-foreground/60")}>
                    {m.count}
                  </span>
                  <span aria-hidden className="mx-auto mt-0.5 flex h-5 w-full max-w-3 items-end">
                    <span
                      className="block w-full rounded-sm"
                      style={{
                        height: m.count > 0 ? `${Math.max(15, (m.count / monthMax) * 100)}%` : 2,
                        background: m.count > 0 ? "var(--fx-accent)" : "var(--fx-line)",
                        opacity: m.count > 0 && month && !on ? 0.45 : 1,
                      }}
                    />
                  </span>
                  <span className="mt-0.5 block text-[11px] text-muted-foreground">{m.label}</span>
                </>
              );
              const cell = "block rounded-md px-0.5 py-1 text-center";
              return (
                <li key={m.key} className="min-w-0">
                  {m.count > 0 || on ? (
                    <Link
                      href={listHref({ month: on ? undefined : m.key })}
                      scroll={false}
                      aria-current={on ? "true" : undefined}
                      aria-label={t("hub.monthBucket", { month: m.name, count: m.count })}
                      title={on ? t("hub.showAll") : t("hub.showOnly", { name: m.name })}
                      className={cx(
                        cell,
                        "transition-colors hover:bg-[var(--fx-hover,var(--fx-accent-soft))]",
                        on && "bg-[var(--fx-accent-soft)] shadow-[inset_0_-2px_0_var(--fx-accent)]",
                      )}
                    >
                      {body}
                    </Link>
                  ) : (
                    <span className={cell} aria-label={t("hub.monthBucket", { month: m.name, count: 0 })}>
                      {body}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      </section>

      <ListFilterBar
        search={{ label: t("hub.search"), value: query }}
        trailing={<ViewSwitch path="/deals/win-back" params={params} view={view} />}
        carry={["tab", "month", "due"]}
      >
        <FilterMenu
          facets={[
            {
              name: "owner",
              label: t("hub.owner"),
              anyLabel: td("allOwners"),
              options: users.map((u) => ({ value: u.id, label: u.name, avatar: true })),
            },
            { name: "reason", label: t("hub.lostReason"), anyLabel: t("hub.allReasons"), options: reasonOptions.map((value) => ({ value, label: reasonLabel(value) })) },
            {
              name: "pipeline",
              label: t("hub.pipeline"),
              anyLabel: t("hub.allPipelines"),
              options: pipelines.map((p) => ({ value: p.slug, label: `${p.brandName} · ${p.name}` })),
            },
            {
              name: "days",
              label: t("hub.closedLost"),
              anyLabel: t("hub.anyTime"),
              options: PERIODS.map((days) => ({ value: days, label: t("hub.lastDays", { count: days }) })),
            },
          ]}
          defaultValue={{ owner: ownerId ?? "", reason: reason ?? "", pipeline: pipelineSlug ?? "", days: period ?? "" }}
          submitOnChange
          label={tc("filter")}
          clearLabel={tc("clearFilters")}
        />
      </ListFilterBar>

      <SegmentedLinks
        label={t("hub.title")}
        variant="underline"
        current="page"
        value={tab ?? ""}
        href={(value) => listHref({ tab: value || undefined })}
        options={[
          { value: "" as const, title: t("hub.tabs.all"), count: tabs.all },
          ...WINBACK_BUCKETS.map((bucket) => ({ value: bucket, title: t(`hub.tabs.${bucket}`), count: tabs[bucket] })),
        ].map((item) => ({
          value: item.value,
          label: (
            <span className="inline-flex items-center gap-2">
              {item.title}
              <span className="text-xs font-normal tabular-nums text-muted-foreground">{item.count.toLocaleString("en-GB")}</span>
            </span>
          ),
        }))}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs text-muted-foreground">
        <p>
          <strong className="font-medium text-foreground">{t("hub.count", { count: total })}</strong>
          {valueLost ? ` · ${t("hub.valueLost", { value: valueLost })}` : null}
        </p>
        {sort ? null : <span>{t("hub.order")}</span>}
      </div>

      {rows.length === 0 && total > 0 ? (
        <PagePastEnd href={listHref()} />
      ) : rows.length === 0 ? (
        tab && !query && !ownerId && !reason && !pipelineSlug && !period && !month ? (
          // A tab with nothing in it says what that means, not "no matches".
          <EmptyState
            filtered
            title={t(`hub.tabEmpty.${tab}`, { days: dueDays })}
            action={<LinkButton href={listHref({ tab: undefined })}>{t("hub.showAllLost")}</LinkButton>}
          />
        ) : filtered ? (
          <EmptyState
            filtered
            title={tc("noMatches")}
            hint={activeFilters.length > 0 ? t("hub.noMatchesHint", { filters: activeFilters.join(", ") }) : tc("noMatchesHint")}
            action={<LinkButton href="/deals/win-back">{tc("clearFilters")}</LinkButton>}
          />
        ) : (
          <EmptyState
            fox="sniff"
            title={t("hub.empty")}
            hint={t("hub.emptyHint", { stage: lostStage ?? "Lost" })}
            action={<LinkButton href="/deals">{t("hub.emptyAction")}</LinkButton>}
          />
        )
      ) : view === "cards" ? (
        <RecordCards
          items={rows.map((d) => ({
            id: d.id,
            href: `/deals/${d.id}`,
            title: d.title,
            mark: <CompanyMark name={d.companyName ?? d.title} image={d.companyId ? faces.logos.get(d.companyId) : null} size="md" />,
            subtitle: placeOf(d),
            amount: d.valueCentimes !== null ? formatCentimes(d.valueCentimes, d.currency) : undefined,
            badges: (
              <>
                {winbackBadge(d.suggestedWinbackDate)}
                {d.testRecord ? <TestBadge /> : null}
              </>
            ),
            facts: [
              { label: t("hub.lostReason"), value: d.lostReason ? reasonLabel(d.lostReason) : <NoValue /> },
              { label: t("hub.closedLost"), value: d.lostAt ? formatDate(d.lostAt, locale) : <NoValue /> },
              {
                label: t("hub.people"),
                value: (
                  <Person name={d.contactName} image={faces.photos.get(d.contactId)} hue={personHue(d.contactId)} person={d.contactId} size="xs">
                    {d.otherPeople > 0 ? `${d.contactName} ${t("hub.morePeople", { count: d.otherPeople })}` : d.contactName}
                  </Person>
                ),
              },
              { label: t("hub.owner"), value: ownerOf(d) ?? tc("unassigned") },
            ],
          }))}
        />
      ) : (
        // Fixed columns, so a long title or reason is cut short rather than
        // pushing the table wider than the screen; every cell holds one line,
        // or two that every row has, so the rows keep one height.
        <Table className="fx-table-stack table-fixed" footer={pager}>
          <thead>
            <tr>
              <SortableTh sortKey="title" defaultSort="winback" defaultDir="asc" className="w-[29%]">
                {t("hub.opportunity")}
              </SortableTh>
              <Th className="fx-col-optional w-[16%]">{t("hub.people")}</Th>
              <SortableTh sortKey="value" defaultSort="winback" defaultDir="asc" className="w-[11%] text-right">
                {t("hub.value")}
              </SortableTh>
              <SortableTh sortKey="lostAt" defaultSort="winback" defaultDir="asc" className="fx-col-secondary w-[17%]">
                {t("hub.lost")}
              </SortableTh>
              {/* Not sortable: it is the page's fixed default order (soonest
                  first, unscheduled last) and the results line says so. */}
              <Th className="w-[14%]">{t("hub.suggestedWinbackDate")}</Th>
              <Th className="fx-col-secondary w-[13%]">{t("hub.owner")}</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => (
              <tr key={d.id}>
                <Td className="fx-cell-primary">
                  <span className="flex items-center gap-3">
                    <CompanyMark name={d.companyName ?? d.title} image={d.companyId ? faces.logos.get(d.companyId) : null} size="sm" />
                    <span className="min-w-0">
                      <span className="flex items-center">
                        <Link href={`/deals/${d.id}`} title={d.title} className="row-link min-w-0 truncate font-medium text-foreground hover:text-accent-700">
                          {d.title}
                        </Link>
                        {/* Listed so it can be found and unflagged; no figure above counts it. */}
                        {d.testRecord ? <TestBadge className="ml-1.5" /> : null}
                      </span>
                      {/* The second line of every two-line cell is fx-cell-sub: one
                          line, or none when empty, in rows of one height. */}
                      <span className="fx-cell-sub max-sm:hidden">
                        {d.companyId && d.companyName ? (
                          <Link href={`/companies/${d.companyId}`} className="hover:text-accent-700">
                            {d.companyName}
                          </Link>
                        ) : (
                          d.companyName
                        )}
                        {multiPipeline || !d.companyName ? `${d.companyName ? " · " : ""}${d.pipelineName}` : null}
                      </span>
                    </span>
                  </span>
                </Td>
                <Td className="fx-col-optional">
                  <span className="flex min-w-0 items-center gap-2">
                    <Avatar name={d.contactName} image={faces.photos.get(d.contactId)} hue={personHue(d.contactId)} person={d.contactId} size="xs" />
                    <Link href={`/contacts/${d.contactId}`} className="min-w-0 truncate hover:text-accent-700">
                      {d.contactName}
                    </Link>
                    {d.otherPeople > 0 ? (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        <span aria-hidden>{t("hub.morePeople", { count: d.otherPeople })}</span>
                        <span className="sr-only">{t("hub.morePeopleTitle", { count: d.otherPeople })}</span>
                      </span>
                    ) : null}
                  </span>
                </Td>
                <Td className="fx-num font-medium">
                  {d.valueCentimes !== null ? formatCentimes(d.valueCentimes, d.currency) : <NoValue />}
                </Td>
                <Td className="fx-col-secondary">
                  <span className="block truncate">{d.lostReason ? reasonLabel(d.lostReason) : <NoValue />}</span>
                  <span className="fx-cell-sub tabular-nums">{d.lostAt ? formatDate(d.lostAt, locale) : null}</span>
                </Td>
                <Td className="fx-cell-end">
                  {winbackBadge(d.suggestedWinbackDate, "fx-chip-dot")}
                </Td>
                <Td className="fx-col-secondary">
                  {ownerOf(d) ?? <span className="text-xs capitalize text-muted-foreground">{tc("unassigned")}</span>}
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      {view === "cards" || (rows.length === 0 && total > 0) ? <div className="mt-4">{pager}</div> : null}
    </div>
  );
}
