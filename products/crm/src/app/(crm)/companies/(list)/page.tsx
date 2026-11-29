import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import { domainOf } from "@/lib/utils";
import { barFraction } from "@codefox/shared/charts/geometry";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { companyGroupCounts, companyListStats, countCompanies, listCompanies } from "@/modules/companies/repository";
import { countsOf } from "@/modules/boards/service";
import { boardColumns } from "@/modules/boards/columns";
import { RecordBoard } from "@/components/record-board";
import { RecordCalendar } from "@/components/record-calendar";
import { CALENDAR_CAP, calendarProps, fieldValue, recordDay } from "@/modules/calendar/service";
import { CALENDAR_PARAMS } from "@/modules/calendar/days";
import { listUsers } from "@/modules/auth/service";
import { personAvatar } from "@/modules/contacts/avatar";
import { companyLogo } from "@/modules/brand-kit/logo";
import { companies } from "@/db/schema";
import { listRegions } from "@/modules/regions/service";
import { Badge, LinkButton, NoValue, Pager, Table, Td, Th, cx, formatDateTime, timeAgo } from "@/components/ui";
import { RecordCards, ViewSwitch, type RecordCardItem } from "@/components/record-cards";
import { EmptyState, PageHeader } from "@brand/react/feedback";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { CompanyMark } from "@/components/company-mark";
import { ListFilterBar } from "@/components/list-filter-bar";
import { SavedViews } from "@/components/saved-views";
import { PagePastEnd } from "@/components/page-past-end";
import { FilterMenu } from "@brand/react/Filter";
import { SortableTh } from "@/components/sortable-th";
import { columnsShown, columnLabels } from "@/modules/settings/columns";
import { columnSetup } from "@/modules/settings/column-choice";
import { boardTotal, columnChoice, listGroupFields, listView, listWindow, tableTotals, viewParams } from "@/lib/list-setup";
import { withRecordSorts } from "@/components/record-sorts";
import { ListOptions } from "@/components/list-options";
import { ListShell } from "@/components/list-shell";
import { columnFilters } from "@/modules/settings/column-choice";
import { OrderedRow } from "@/components/list-columns";
import { AddFieldTh } from "@/components/add-field";
import { hiddenColumnsWithFields } from "@/modules/data-model/hidden-fields";
import { getSettings } from "@/modules/settings/registry";
import { activeCustomFields, relationNames } from "@/modules/custom-fields/service";
import { customFacets, customListQuery, customSortKey, sortableField } from "@/modules/custom-fields/lists";
import { customValueShown } from "@/modules/custom-fields/values";
import { ResponsiveModal } from "@/components/responsive-modal";
import { NewCompanyForm } from "../new-company-form";
import { TestBadge } from "@/components/test-record";
import { RegionCellEdit } from "@/components/region-field";
import { TotalsCell } from "@/components/column-totals";
import { CustomCell } from "@/components/record/custom-fields";
import { totalColumns } from "@/modules/totals/service";
import { patchCompanyFieldAction } from "../actions";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";
export const metadata = { title: "Companies" };

// One screen, not the whole bucket. The list was capped at 200 with no way
// past it, under a header that printed the real total — so a bucket of 312 said
// 312 over a table of 200 and the other 112 were unreachable.
const PAGE_SIZE = 100;

// The columns the table sorts by (its SortableTh), and the Options menu's Layout.
const COMPANY_SORTS = { name: "name", contacts: "contacts", openDeals: "openDeals", location: "location", createdAt: "createdAt" };
const COMPANY_MODES = [
  { value: "table", label: "Table" },
  { value: "cards", label: "Cards" },
  { value: "board", label: "Board" },
  { value: "calendar", label: "Calendar" },
];

export default async function CompaniesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const admin = user.role === "admin";
  const t = await getTranslations("companies");
  const tc = await getTranslations("common");
  const locale = await getLocale();
  const params = await searchParams;
  const page = pageParam(params.page);
  const query = textParam(params.q);
  const hasOpenDeals = params.hasOpenDeals === "1";
  const withoutContacts = params.noContacts === "1";
  const region = textParam(params.region);
  const sort = textParam(params.sort);
  const dir = textParam(params.dir);

  // One object, so the table, its count and the tiles above it are counted
  // over exactly the same set.
  // An admin's money and relation fields filter and sort the list too (Corwin).
  const custom = await activeCustomFields(db, "company");
  const customQuery = customListQuery("companies", custom, params, { key: sort, dir, tiebreak: companies.id });
  const filters = { query, hasOpenDeals, withoutContacts, region, custom: customQuery };

  // The tabs count under everything but themselves (search, region), so each
  // tab says how many it would show before it is pressed.
  const tabFilters = { query, region, custom: customQuery };
  const { view, board, calendar } = await listView(db, "companies", params);
  const [rows, total, stats, all, regions, settings, customFilter, grouped, users, groupFields, cookie, totalCols, totals] = await Promise.all([
    listCompanies(db, {
      ...filters,
      sort,
      dir,
      ...listWindow({ board, calendar }, page, PAGE_SIZE),
    }),
    countCompanies(db, filters),
    companyListStats(db, tabFilters),
    countCompanies(db, tabFilters),
    listRegions(db, companies),
    getSettings(db),
    customFacets(db, "companies", custom, params),
    board ? companyGroupCounts(db, filters, board.key) : null,
    calendar ? listUsers(db) : [],
    listGroupFields(db, "companies", board),
    columnChoice(db, user.id, "companies"),
    totalColumns(db, "companies"),
    // The totals under the table (Corwin): over every company the filters match, from the address.
    tableTotals(db, { list: "companies", filters }, params, view === "table"),
  ]);
  // The team's columns (an admin's own fields on the list, Corwin), then
  // each person's own choice (Corwin).
  const cols = columnSetup("companies", hiddenColumnsWithFields(settings.hiddenColumns, settings.hiddenFields), custom, cookie, columnLabels("companies", settings), COMPANY_SORTS);
  // The board's total under each column (Corwin): what Edit offers to add up, and the one in the address.
  const boardTotals = await boardTotal(db, { list: "companies", filters }, board, params, cols.columns);
  const shows = columnsShown(cols.hidden, "companies");
  const listed = cols.listed;
  const names = await relationNames(db, listed, rows.map((r) => r.company.customFields));

  const exportHref = hrefWith("/api/companies/export", {
    q: query,
    hasOpenDeals: hasOpenDeals && "1",
    region,
    // The CSV has to be the list on screen. "Nobody on it yet" narrowed the
    // table and not the file, so exporting that view handed back every
    // company; the sort was dropped the same way. Read back in
    // src/app/api/companies/export/route.ts.
    noContacts: withoutContacts && "1",
    sort,
    dir,
  });
  const filtered = Boolean(query || hasOpenDeals || withoutContacts || region);

  /** This page with one filter changed — every other one, and the view, kept.
   *  `page` is deliberately absent: a different filter is a different list. */
  const listHref = (extra: Record<string, string | false | undefined> = {}) =>
    hrefWith("/companies", {
      q: query,
      hasOpenDeals: hasOpenDeals && "1",
      noContacts: withoutContacts && "1",
      region,
      sort,
      dir,
      ...viewParams(view, params, calendar),
      ...extra,
    });

  // The two count columns are measured against the biggest value on THIS page,
  // not against the bucket: the question a reader asks scrolling a screenful is
  // "which of these", and a scale set by a company on page 4 would flatten
  // every bar here to nothing.
  const maxContacts = Math.max(0, ...rows.map((r) => r.contactCount));
  const maxOpenDeals = Math.max(0, ...rows.map((r) => r.openDeals));
  const tab = hasOpenDeals ? "open" : withoutContacts ? "empty" : "";
  const tabHref = (value: string) =>
    listHref({ hasOpenDeals: value === "open" && "1", noContacts: value === "empty" && "1" });

  // "Nothing matches these filters" over a four-control bar leaves the reader
  // hunting for the one they set, so the empty state names them.
  const activeFilters = [
    query && `“${query}”`,
    hasOpenDeals && t("hasOpenDeals"),
    withoutContacts && t("noContacts"),
    region,
  ].filter((v): v is string => Boolean(v));

  // A company as the Cards view and the board draw it.
  const cardOf = ({ company, contactCount, openDeals }: (typeof rows)[number]): RecordCardItem => ({
    id: company.id,
    href: `/companies/${company.id}`,
    title: company.name,
    mark: <CompanyMark name={company.name} image={companyLogo(company.brandKit)} size="md" />,
    subtitle: [company.vertical && company.vertical[0]!.toUpperCase() + company.vertical.slice(1), shows("website") && company.website ? domainOf(company.website) : null].filter(Boolean).join(" · ") || undefined,
    // Null when there is nothing to wear: a fragment is truthy, and
    // RecordCards would draw an empty badge row for it.
    badges:
      (shows("openDeals") && openDeals > 0) || company.isTest ? (
        <>
          {shows("openDeals") && openDeals > 0 ? <Badge tone="accent">{openDeals} open</Badge> : null}
          {company.isTest ? <TestBadge /> : null}
        </>
      ) : null,
    // Built from the same gate as the table, or an instance that hid a
    // column got it straight back by clicking Cards.
    facts: [
      ...(shows("location")
        ? [{ key: "location", label: t("table.region"), value: company.location || <NoValue /> }]
        : []),
      ...(shows("contacts")
        ? [{ key: "contacts", label: t("table.contacts"), value: <CountBar value={contactCount} max={maxContacts} /> }]
        : []),
      ...(shows("openDeals")
        ? [{ key: "openDeals", label: t("table.openDeals"), value: <CountBar value={openDeals} max={maxOpenDeals} solid /> }]
        : []),
      ...(shows("createdAt")
        ? [{ key: "createdAt", label: t("table.added"), value: timeAgo(company.createdAt) }]
        : []),
      ...listed.map((f) => ({ key: `cf.${f.key}`, label: f.label, value: customValueShown(f, company.customFields[f.key], names) ?? <NoValue /> })),
    ],
  });

  const pager = <Pager path="/companies" param="page" page={page} pageSize={PAGE_SIZE} total={total} shown={rows.length} />;

  // The header's opens on arrival from the command menu's New company (`?new=1`).
  const newCompany = (open?: boolean) => (
    <ResponsiveModal defaultOpen={open} title={t("newTitle")} description={t("newSubtitle")} triggerLabel={t("newCompany")}>
      <NewCompanyForm customFields={custom} rules={settings.requiredFields} companySizes={settings.companySizes} />
    </ResponsiveModal>
  );

  // The Filter menu's facets, which each column's heading also filters by (Corwin).
  const facets = [{ name: "region", label: t("table.region"), anyLabel: tc("allRegions"), options: regions }, ...customFilter.facets];
  const headFilters = columnFilters(facets, { location: "region" });

  // The Leads list's shape (Dorian's pattern): heading and actions, one search
  // bar with the filter and the view switch, tabs with their counts, a results
  // line, then the table, which fits the screen and scrolls under its head.

  return (
    <div className={cx("mx-auto w-full max-w-[1360px]", view !== "cards" && view !== "calendar" && "fit-view")}>
      <HeadBand composition="collection">
        <PageHeader
          title={t("title")}
          description={t("count", { count: all })}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <LinkButton href={exportHref} variant="ghost" className="fx-desktop-only" prefetch={false}>{t("exportCsv")}</LinkButton>
              <LinkButton href="/companies/import" variant="secondary" className="fx-desktop-only">{t("importCsv")}</LinkButton>
              {newCompany(params.new === "1")}
            </div>
          }
        />
      </HeadBand>
      {/* Saved views as tabs above the list (Corwin). */}
      <SavedViews list="companies" />

      <ListFilterBar
        search={{ label: t("searchPlaceholder"), value: query }}
        trailing={
          <>
            <ListOptions
              list="companies"
              columns={cols.columns}
              admin={admin}
              customize="/settings/customize/companies"
              path="/companies"
              modes={COMPANY_MODES}
              view={view}
              groups={groupFields.map((f) => ({ key: f.key, label: f.label }))}
              group={board?.field.key}
              sorts={withRecordSorts(cols.columns.flatMap((c) => (c.sort ? [{ key: c.sort, label: c.label }] : [])))}
            />
            <ViewSwitch path="/companies" params={params} view={view} modes={["table", "cards", "board", "calendar"]} />
          </>
        }
        carry={["hasOpenDeals", "noContacts", "group", ...CALENDAR_PARAMS]}
      >
        <FilterMenu
          facets={facets}
          defaultValue={{ region: region ?? "", ...customFilter.values }}
          submitOnChange
          label={tc("filter")}
          clearLabel={tc("clearFilters")}
        />
      </ListFilterBar>

      <SegmentedLinks label={t("title")} variant="underline" current="page" value={tab} href={tabHref}
        options={[
          { value: "", title: t("tabs.all"), count: all },
          { value: "open", title: t("tabs.open"), count: stats.withOpenDeals },
          { value: "empty", title: t("tabs.empty"), count: stats.withoutContacts },
        ].map((item) => ({ value: item.value, label: <span className="inline-flex items-center gap-2">{item.title}<span className="text-xs font-normal tabular-nums text-muted-foreground">{item.count.toLocaleString("en-GB")}</span></span> }))}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs text-muted-foreground">
        <p><strong className="font-medium text-foreground">{t("count", { count: total })}</strong>{region ? ` · ${region}` : " · All regions"}</p>
        <span>{t("selectHint")}</span>
      </div>

      {calendar ? (
        <RecordCalendar
          list="companies"
          {...calendarProps(calendar)}
          capped={rows.length >= CALENDAR_CAP ? CALENDAR_CAP : null}
          chips={rows.map(({ company }) => {
            const owner = company.accountOwnerId ? users.find((u) => u.id === company.accountOwnerId) : undefined;
            return {
              id: company.id,
              href: `/companies/${company.id}`,
              title: company.name,
              day: recordDay(fieldValue(calendar.field, company, company.customFields)) ?? "",
              // The account owner's face, else the company's logo.
              face: owner
                ? { name: owner.name, image: personAvatar(null, owner.email, settings.gravatarPhotos) }
                : { name: company.name, image: companyLogo(company.brandKit) },
              movable: true,
            };
          })}
        />
      ) : rows.length === 0 && total > 0 ? (
        <PagePastEnd href={listHref()} />
      ) : rows.length === 0 ? (
        filtered ? (
          <EmptyState
            filtered
            title={tc("noMatches")}
            hint={
              activeFilters.length > 0
                ? t("noMatchesHint", { filters: activeFilters.join(", ") })
                : tc("noMatchesHint")
            }
            action={<LinkButton href="/companies">{tc("clearFilters")}</LinkButton>}
          />
        ) : (
          <EmptyState fox="walk"
            title={t("empty")}
            hint={t("emptyHint")}
            action={newCompany()}
          />
        )
      ) : board && grouped ? (
        <RecordBoard
          list="companies"
          field={board.field}
          fields={board.fields.map((f) => ({ key: f.key, label: f.label }))}
          columns={boardColumns(board.field, countsOf(grouped))}
          cards={rows.map((row) => ({ ...cardOf(row), group: row.groupKey ?? "" }))}
          cap={board.cap}
          totals={boardTotals}
        />
      ) : view === "cards" ? (
        <RecordCards items={rows.map(cardOf)} />
      ) : (
        // Fixed columns, as on Contacts: a long name or region is cut short on
        // one line rather than wrapping its row taller than the rest.
        <ListShell list="companies" columns={cols.columns} filters={headFilters} admin={admin} totals={{ columns: totalCols, results: totals }}>
        <Table className="fx-table-stack table-fixed" footer={pager} wide={listed.length}>
          <thead>
            <OrderedRow head order={cols.order} widths={cols.widths} end={admin ? <AddFieldTh entity="company" noun="companies" /> : null}>
              <SortableTh sortKey="name" className="w-[28%] fx-col-name">{t("table.company")}</SortableTh>
              {shows("website") && <Th data-col="website" className="fx-col-optional w-[17%]">{t("table.website")}</Th>}
              {shows("contacts") && <SortableTh data-col="contacts" sortKey="contacts" className="w-[12%]">{t("table.contacts")}</SortableTh>}
              {shows("openDeals") && <SortableTh data-col="openDeals" sortKey="openDeals" className="w-[18%]">{t("table.openDeals")}</SortableTh>}
              {shows("location") && <SortableTh data-col="location" sortKey="location" className="fx-col-secondary w-[15%]">{t("table.region")}</SortableTh>}
              {shows("createdAt") && (
                <SortableTh data-col="createdAt" sortKey="createdAt" className="w-[10%] text-right fx-col-secondary">
                  {t("table.added")}
                </SortableTh>
              )}
              {listed.map((f) =>
                sortableField(f) ? (
                  <SortableTh key={f.key} data-col={`cf.${f.key}`} sortKey={customSortKey(f.key)} className="fx-col-secondary w-[12%]">{f.label}</SortableTh>
                ) : (
                  <Th key={f.key} data-col={`cf.${f.key}`} className="fx-col-secondary w-[12%]">{f.label}</Th>
                ),
              )}
            </OrderedRow>
          </thead>
          <tbody>
            {rows.map(({ company, contactCount, openDeals }) => (
              <OrderedRow key={company.id} order={cols.order} end={admin ? <Td className="max-sm:hidden" /> : null}>
                <Td className="fx-cell-primary fx-col-name">
                  <span className="flex items-center gap-3">
                    <CompanyMark name={company.name} image={companyLogo(company.brandKit)} size="sm" />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5">
                        <Link
                          href={`/companies/${company.id}`}
                          title={company.name}
                          className="row-link min-w-0 truncate font-medium text-foreground hover:text-accent-700"
                        >
                          {company.name}
                        </Link>
                        {company.isTest ? <TestBadge /> : null}
                      </span>
                      <span className="fx-cell-sub capitalize">{company.vertical}</span>
                    </span>
                  </span>
                </Td>
                {shows("website") && (
                  <Td data-col="website" className="truncate text-muted-foreground fx-col-optional">
                    {company.website ? (
                      <a
                        href={company.website.startsWith("http") ? company.website : `https://${company.website}`}
                        target="_blank"
                        rel="noreferrer"
                        title={company.website}
                        className="hover:text-accent-600"
                      >
                        {domainOf(company.website)}
                      </a>
                    ) : (
                      <NoValue />
                    )}
                  </Td>
                )}
                {shows("contacts") && (
                <Td data-col="contacts" className="text-foreground" data-label={t("table.contacts")}>
                  {/* The count is every `contacts` row at this company, but
                      /contacts shows only people already converted into an
                      Opportunity — so a company whose five people are all still
                      leads linked "5" to "Nothing matches these filters", with
                      nothing anywhere saying the five exist. The company page's
                      related list is exactly this set (each row labelled Lead or
                      Contact), so the number lands on the people it counted. */}
                  {contactCount > 0 ? (
                    <Link href={`/companies/${company.id}`} className="hover:text-accent-700">
                      <CountBar value={contactCount} max={maxContacts} />
                    </Link>
                  ) : (
                    <CountBar value={contactCount} max={maxContacts} />
                  )}
                </Td>
                )}
                {shows("openDeals") && (
                  <Td data-col="openDeals" className="text-foreground" data-label={t("table.openDeals")}>
                    {openDeals > 0 ? (
                      // A count that invites a click should answer one: the
                      // deals list searches company name as well as deal title.
                      <Link
                        href={hrefWith("/deals", { q: company.name, status: "open" })}
                        className="hover:text-accent-700"
                      >
                        <CountBar value={openDeals} max={maxOpenDeals} solid />
                      </Link>
                    ) : (
                      <CountBar value={openDeals} max={maxOpenDeals} solid />
                    )}
                  </Td>
                )}
                {shows("location") && (
                  <Td data-col="location" className="truncate text-muted-foreground fx-col-secondary">
                    <RegionCellEdit value={company.location} label={t("table.region")} action={patchCompanyFieldAction.bind(null, company.id, "location")}>
                      <span className="block truncate" title={company.location ?? undefined}>{company.location || <NoValue />}</span>
                    </RegionCellEdit>
                  </Td>
                )}
                {shows("createdAt") && (
                  <Td data-col="createdAt" className="fx-num text-xs text-muted-foreground/70 fx-col-secondary">
                    <span title={formatDateTime(company.createdAt, locale)}>
                      {timeAgo(company.createdAt, locale)}
                    </span>
                  </Td>
                )}
                {listed.map((f) => (
                  <Td key={f.key} data-col={`cf.${f.key}`} className="truncate text-muted-foreground fx-col-secondary">
                    <CustomCell field={f} values={company.customFields} recordId={company.id} names={names} />
                  </Td>
                ))}
              </OrderedRow>
            ))}
          </tbody>
          <tfoot>
            <OrderedRow order={cols.order} end={admin ? <Td className="max-sm:hidden" /> : null}>
              <TotalsCell className="fx-col-name" columns={[{ key: "name", label: t("table.company") }]} />
              {shows("website") && <TotalsCell data-col="website" className="fx-col-optional" columns={[{ key: "website", label: t("table.website") }]} />}
              {shows("contacts") && <TotalsCell data-col="contacts" columns={[{ key: "contacts", label: t("table.contacts") }]} />}
              {shows("openDeals") && <TotalsCell data-col="openDeals" columns={[{ key: "openDeals", label: t("table.openDeals") }]} />}
              {shows("location") && <TotalsCell data-col="location" className="fx-col-secondary" columns={[{ key: "location", label: t("table.region") }]} />}
              {shows("createdAt") && <TotalsCell data-col="createdAt" className="fx-col-secondary" columns={[{ key: "createdAt", label: t("table.added") }]} />}
              {listed.map((f) => <TotalsCell key={f.key} data-col={`cf.${f.key}`} className="fx-col-secondary" columns={[{ key: `cf.${f.key}`, label: f.label }]} />)}
            </OrderedRow>
          </tfoot>
        </Table>
        </ListShell>
      )}

      {view === "cards" || (!calendar && rows.length === 0 && total > 0) ? <div className="mt-4">{pager}</div> : null}
      {/* Logo.dev's free plan asks a commercial product for a link back. */}
      {settings.logoDevKey && !settings.brandfetchClientId ? (
        <p className="mt-3 text-xs text-muted-foreground">
          <a href="https://logo.dev" target="_blank" rel="noreferrer" className="hover:text-accent-700">Logos provided by Logo.dev</a>
        </p>
      ) : null}
    </div>
  );
}

/**
 * A count with its own size beside it.
 *
 * Down a hundred rows "3" and "17" carried the same visual weight, so the
 * accounts actually holding the pipeline did not stand out and the only way to
 * find them was to sort and read. The rail is `aria-hidden`: the number is
 * right there, and a screen reader gains nothing from hearing it twice.
 */
function CountBar({ value, max, solid = false }: { value: number; max: number; solid?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 align-middle">
      <span className="tabular-nums">{value}</span>
      <span aria-hidden className="h-1.5 w-12 shrink-0 max-sm:hidden overflow-hidden rounded-full bg-muted">
        <span
          className="block h-full rounded-full"
          style={{
            width: `${barFraction(value, max) * 100}%`,
            background: "var(--viz-focus)",
            opacity: solid ? 1 : 0.35,
          }}
        />
      </span>
    </span>
  );
}
