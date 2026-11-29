import Link from "next/link";
import { Mail, Phone } from "lucide-react";
import { hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { getLocale, getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import {
  contactBreakdowns,
  contactGroupCounts,
  contactPeople,
  contactListStats,
  listContactCompanyOptions,
  listContacts,
} from "@/modules/contacts/repository";
import { personAvatar } from "@/modules/contacts/avatar";
import { contacts } from "@/db/schema";
import { listRegions } from "@/modules/regions/service";
import { listUsers } from "@/modules/auth/service";
import { Badge, LinkButton, NoValue, Pager, Table, Td, Th, cx, formatDateTime, timeAgo } from "@/components/ui";
import { RecordCards, ViewSwitch, type RecordCardItem } from "@/components/record-cards";
import { RecordBoard } from "@/components/record-board";
import { RecordCalendar } from "@/components/record-calendar";
import { CALENDAR_CAP, calendarProps, fieldValue, recordDay } from "@/modules/calendar/service";
import { CALENDAR_PARAMS } from "@/modules/calendar/days";
import { countsOf } from "@/modules/boards/service";
import { boardColumns } from "@/modules/boards/columns";
import { EmptyState, PageHeader } from "@brand/react/feedback";
import { Avatar, Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { CompanyMark } from "@/components/company-mark";
import { ListFilterBar } from "@/components/list-filter-bar";
import { SavedViews } from "@/components/saved-views";
import { PagePastEnd } from "@/components/page-past-end";
import { FilterMenu } from "@brand/react/Filter";
import { SortableTh, SortLink } from "@/components/sortable-th";
import { ResponsiveModal } from "@/components/responsive-modal";
import { NewLeadForm } from "../../leads/new-lead-form";
import { columnsShown, columnLabels } from "@/modules/settings/columns";
import { columnSetup } from "@/modules/settings/column-choice";
import { boardTotal, columnChoice, listGroupFields, listView, listWindow, tableTotals, viewParams } from "@/lib/list-setup";
import { withRecordSorts } from "@/components/record-sorts";
import { ListOptions } from "@/components/list-options";
import { ListShell } from "@/components/list-shell";
import { columnFilters } from "@/modules/settings/column-choice";
import { OrderedRow } from "@/components/list-columns";
import { AddFieldTh } from "@/components/add-field";
import { picklistLooks } from "@/modules/settings/picklists";
import { activeCustomFields, relationNames } from "@/modules/custom-fields/service";
import { customFacets, customListQuery, customSortKey, sortableField } from "@/modules/custom-fields/lists";
import { customValueShown } from "@/modules/custom-fields/values";
import { hiddenColumnsWithFields } from "@/modules/data-model/hidden-fields";
import { getSettings } from "@/modules/settings/registry";
import { TestBadge } from "@/components/test-record";
import { PageSwitch } from "../../page-switch";
import { hueFor } from "@/common/tones";
import { CellEdit } from "@/components/cell-edit";
import { RegionCellEdit } from "@/components/region-field";
import { TotalsCell } from "@/components/column-totals";
import { CustomCell } from "@/components/record/custom-fields";
import { totalColumns } from "@/modules/totals/service";
import { patchContactFieldAction } from "../actions";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";
export const metadata = { title: "Contacts" };

const PAGE_SIZE = 50;
/** How many companies the company filter offers. The page said so when it hits
 *  this, rather than quietly ending the list at an alphabetical cliff. */
const COMPANY_OPTIONS = 200;

const SOURCES = ["website", "outbound", "referral", "import", "manual"] as const;

// The columns the table sorts by (its SortableTh and SortLinks), and the Options menu's Layout.
const CONTACT_SORTS = { name: "name", company: "company", location: "location", source: "source", createdAt: "createdAt" };
const CONTACT_MODES = [
  { value: "table", label: "Table" },
  { value: "cards", label: "Cards" },
  { value: "board", label: "Board" },
  { value: "calendar", label: "Calendar" },
];

/** "This page is switched off" in place of the list while an admin has Contacts off. */
export default function ContactsPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <PageSwitch page="contacts">
      <ContactsList {...props} />
    </PageSwitch>
  );
}

async function ContactsList({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const admin = user.role === "admin";
  const t = await getTranslations("contacts");
  const tc = await getTranslations("common");
  const td = await getTranslations("deals");
  const tl = await getTranslations("leads");
  const locale = await getLocale();
  const params = await searchParams;
  const page = pageParam(params.page);
  const query = textParam(params.q);
  const source = textParam(params.source);
  const companyId = textParam(params.companyId);
  const region = textParam(params.region);
  // The tabs, in place of the open-opportunity filter and the "Include
  // archived" box, which mixed the archived in with everyone else.
  const tab = params.archived === "1" ? "archived" : params.hasOpenDeals === "1" ? "open" : "";
  // People on an opportunity, or everyone (PLAT-06, Corwin): the Filter menu's People.
  const who = contactPeople(params.people);
  const sort = textParam(params.sort);
  const dir = textParam(params.dir);

  // Go-live #3: a person shows in Contacts only once converted into an
  // Opportunity, unless the list is set to Everyone (PLAT-06). An admin's money and relation fields filter and sort the list too (Corwin).
  const custom = await activeCustomFields(db, "contact");
  const tabFilters = {
    query, source, companyId, region, converted: who === "opportunity",
    custom: customListQuery("contacts", custom, params, { key: sort, dir, tiebreak: contacts.id }),
  };
  // One object, so the table, its count and the counts in the Filter menu are
  // counted over exactly the same set.
  const filters = { ...tabFilters, hasOpenDeals: tab === "open", archivedOnly: tab === "archived" };

  const { view, board, calendar } = await listView(db, "contacts", params);
  const [{ rows, total }, stats, breakdowns, companies, regions, users, settings, looks, customFilter, leadFields, grouped, groupFields, cookie, totalCols, totals] = await Promise.all([
    listContacts(db, {
      ...filters,
      sort,
      dir,
      ...listWindow({ board, calendar }, page, PAGE_SIZE),
    }),
    // Under everything but the tabs, so each tab says how many it would show
    // before it is pressed.
    contactListStats(db, tabFilters),
    contactBreakdowns(db, filters),
    listContactCompanyOptions(db, COMPANY_OPTIONS, who),
    listRegions(db, contacts),
    listUsers(db),
    getSettings(db),
    picklistLooks(db),
    customFacets(db, "contacts", custom, params),
    activeCustomFields(db, "lead"),
    board ? contactGroupCounts(db, filters, board.key) : null,
    listGroupFields(db, "contacts", board),
    columnChoice(db, user.id, "contacts"),
    totalColumns(db, "contacts"),
    // The totals under the table (Corwin): over everyone the filters match, from the address.
    tableTotals(db, { list: "contacts", filters }, params, view === "table"),
  ]);
  // The team's columns (an admin's own fields on the list, Corwin), then
  // each person's own choice (Corwin).
  const cols = columnSetup("contacts", hiddenColumnsWithFields(settings.hiddenColumns, settings.hiddenFields), custom, cookie, columnLabels("contacts", settings), CONTACT_SORTS);
  // The board's total under each column (Corwin): what Edit offers to add up, and the one in the address.
  const boardTotals = await boardTotal(db, { list: "contacts", filters }, board, params, cols.columns);
  const shows = columnsShown(cols.hidden, "contacts");
  const listed = cols.listed;
  const names = await relationNames(db, listed, rows.map((r) => r.contact.customFields));
  // Company and region share a cell, as on the Leads list.
  const companyVisible = shows("company") || shows("location");
  const people = new Map(users.map((u) => [u.id, u]));

  // A zero-result search used to render the "no contacts exist yet" state and
  // point the rep at Leads, with no hint a filter was even applied.
  const filtered = Boolean(query || source || companyId || region || tab);

  /** This page with one filter changed — every other one, and the view, kept.
   *  `page` is deliberately absent: a different filter means a different list,
   *  and page 4 of it is somebody else's rows. */
  const listHref = (extra: Record<string, string | false | undefined> = {}) =>
    hrefWith("/contacts", {
      q: query,
      source,
      companyId,
      region,
      people: who === "everyone" && who,
      hasOpenDeals: tab === "open" && "1",
      archived: tab === "archived" && "1",
      sort,
      dir,
      ...viewParams(view, params, calendar),
      ...extra,
    });
  const tabHref = (value: string) =>
    listHref({ hasOpenDeals: value === "open" && "1", archived: value === "archived" && "1" });

  const exportHref = hrefWith("/api/contacts/export", {
    q: query,
    source,
    companyId,
    hasOpenDeals: tab === "open" && "1",
    region,
    people: who === "everyone" && who,
    // The CSV has to be the list on screen, so the tab and the column you
    // sorted by ride along with the rest.
    archived: tab === "archived" && "1",
    sort,
    dir,
  });

  // "Nothing matches these filters" leaves the reader hunting for the one they
  // set, so the empty state names them.
  const activeFilters = [
    query && `“${query}”`,
    source && tc(`sources.${source}`),
    companyId && companies.find((c) => c.id === companyId)?.name,
    region,
    tab && t(`tabs.${tab}`),
  ].filter((v): v is string => Boolean(v));

  // Go-live #3: new people start as Leads, so this opens the Leads list's own
  // form, and the lead it makes lands in the Leads bucket. Its button says so: "New contact" opened "New lead".
  const newLead = (
    <ResponsiveModal title={tl("new.title")} description={tl("new.subtitle")} triggerLabel={tl("newLead")} size="lg">
      <NewLeadForm hidden={settings.hiddenFields} rules={settings.requiredFields} leadSources={settings.leadSources} companySizes={settings.companySizes} looks={looks} customFields={leadFields} />
    </ResponsiveModal>
  );
  const ownerOf = (id: string | null) => {
    const owner = id ? people.get(id) : undefined;
    return owner ? <Person name={owner.name} image={personAvatar(null, owner.email, settings.gravatarPhotos)} hue={personHue(owner.id)} person={owner.id} size="xs" /> : null;
  };

  // A person as the Cards view and the board draw them.
  const cardOf = ({ contact, companyName, companyLogoUrl, openDeals, ownerId, testRecord }: (typeof rows)[number]): RecordCardItem => ({
    id: contact.id,
    href: `/contacts/${contact.id}`,
    title: nameOf(contact),
    image: personAvatar(contact.avatarUrl, contact.email),
    // The job title sits under the name in the table, so it always
    // shows; the email standing in for it is the Email / phone column.
    subtitle: contact.jobTitle || (shows("emailPhone") ? contact.email : null),
    badges: (
      <>
        {contact.archivedAt ? <Badge tone="neutral">{t("archivedBadge")}</Badge> : null}
        {testRecord ? <TestBadge person /> : null}
        {shows("source") && contact.source ? <Badge tone={hueFor(contact.source)} className="capitalize">{tc(`sources.${contact.source}`)}</Badge> : null}
        {shows("deals") && openDeals > 0 ? <Badge tone="accent">{t("openBadge", { count: openDeals })}</Badge> : null}
      </>
    ),
    // Built from the same gate as the table, or an instance that hid a
    // column got it straight back by clicking Cards.
    facts: [
      ...(shows("company")
        ? [{ key: "company", label: t("table.company"), value: companyName ? <span className="flex min-w-0 items-center gap-2"><CompanyMark name={companyName} image={companyLogoUrl} size="xs" /><span className="truncate">{companyName}</span></span> : <NoValue /> }]
        : []),
      ...(shows("location") ? [{ key: "location", label: t("table.region"), value: contact.location || <NoValue /> }] : []),
      ...(shows("emailPhone")
        ? [{ key: "emailPhone", label: t("table.emailPhone"), value: contact.email || contact.phone || <NoValue /> }]
        : []),
      ...(shows("owner") ? [{ key: "owner", label: t("table.owner"), value: ownerOf(ownerId) ?? tc("unassigned") }] : []),
      ...(shows("createdAt")
        ? [{ key: "createdAt", label: t("table.added"), value: timeAgo(contact.createdAt) }]
        : []),
      ...listed.map((f) => ({ key: `cf.${f.key}`, label: f.label, value: customValueShown(f, contact.customFields[f.key], names) ?? <NoValue /> })),
    ],
  });

  // The Leads list's shape (Dorian's pattern): heading and actions, one search
  // bar with the filter and the view switch, tabs with their counts, a results
  // line, then the table, which fits the screen and scrolls under its head.
  const pager = <Pager path="/contacts" param="page" page={page} pageSize={PAGE_SIZE} total={total} shown={rows.length} />;

  // The Filter menu's facets, which each column's heading also filters by (Corwin).
  const facets = [
    // Who the list holds (PLAT-06): its default is the people on an opportunity.
    {
      name: "people",
      label: t("people.label"),
      anyLabel: t("people.opportunity"),
      options: [{ value: "everyone", label: t("people.everyone") }],
    },
    {
      name: "source",
      label: t("table.source"),
      anyLabel: td("allSources"),
      options: SOURCES.map((s) => ({ value: s, label: tc(`sources.${s}`), hint: breakdowns.bySource[s] ?? 0 })),
    },
    {
      name: "companyId",
      label: t("table.company"),
      anyLabel: t("allCompanies"),
      options: companies.map((c) => ({ value: c.id, label: c.name })),
    },
    {
      name: "region",
      label: t("table.region"),
      anyLabel: tc("allRegions"),
      options: regions.map((r) => ({ value: r, label: r, hint: breakdowns.byRegion[r] ?? 0 })),
    },
    ...customFilter.facets,
  ];
  const headFilters = columnFilters(facets, { source: "source", company: "companyId", location: "region" });

  return (
    <div className={cx("mx-auto w-full max-w-[1360px]", view !== "cards" && view !== "calendar" && "fit-view")}>
      <HeadBand composition="collection">
        <PageHeader
          title={t("title")}
          description={
            <>
              {t("count", { count: stats.all })} · {t("addedThisMonth", { count: stats.addedThisMonth })}
            </>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <LinkButton href={exportHref} variant="ghost" className="fx-desktop-only" prefetch={false}>{t("exportCsv")}</LinkButton>
              <LinkButton href="/contacts/import" variant="secondary" className="fx-desktop-only">{t("importCsv")}</LinkButton>
              <LinkButton href="/notes/import?from=contacts" variant="ghost" className="fx-desktop-only">{t("importNotes")}</LinkButton>
              {newLead}
            </div>
          }
        />
      </HeadBand>
      {/* Saved views as tabs above the list (Corwin). */}
      <SavedViews list="contacts" />

      <ListFilterBar
        search={{ label: t("searchPlaceholder"), value: query }}
        trailing={
          <>
            <ListOptions
              list="contacts"
              columns={cols.columns}
              admin={admin}
              customize="/settings/customize/contacts"
              path="/contacts"
              modes={CONTACT_MODES}
              view={view}
              groups={groupFields.map((f) => ({ key: f.key, label: f.label }))}
              group={board?.field.key}
              sorts={withRecordSorts(cols.columns.flatMap((c) => (c.sort ? [{ key: c.sort, label: c.label }] : [])))}
            />
            <ViewSwitch path="/contacts" params={params} view={view} modes={["table", "cards", "board", "calendar"]} />
          </>
        }
        carry={["hasOpenDeals", "archived", "group", ...CALENDAR_PARAMS]}
        // The company filter is capped, so the one you want may not be in it.
        summary={companies.length === COMPANY_OPTIONS ? t("companyOptionsCapped", { count: COMPANY_OPTIONS }) : undefined}
      >
        {/* Each option says how many it would show: the counts the By channel
            and By region charts drew above the list. */}
        <FilterMenu
          facets={facets}
          defaultValue={{ people: who === "everyone" ? who : "", source: source ?? "", companyId: companyId ?? "", region: region ?? "", ...customFilter.values }}
          submitOnChange
          label={tc("filter")}
          clearLabel={tc("clearFilters")}
        />
      </ListFilterBar>

      <SegmentedLinks label={t("title")} variant="underline" current="page" value={tab} href={tabHref}
        options={[
          { value: "", title: t("tabs.all"), count: stats.all },
          { value: "open", title: t("tabs.open"), count: stats.withOpenDeals },
          { value: "archived", title: t("tabs.archived"), count: stats.archived },
        ].map((item) => ({ value: item.value, label: <span className="inline-flex items-center gap-2">{item.title}<span className="text-xs font-normal tabular-nums text-muted-foreground">{item.count.toLocaleString("en-GB")}</span></span> }))}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs text-muted-foreground">
        <p><strong className="font-medium text-foreground">{t("count", { count: total })}</strong>{` · ${region ?? tc("allRegions")}`}</p>
        <span>{t("selectHint")}</span>
      </div>

      {calendar ? (
        <RecordCalendar
          list="contacts"
          {...calendarProps(calendar)}
          capped={rows.length >= CALENDAR_CAP ? CALENDAR_CAP : null}
          chips={rows.map(({ contact, ownerId }) => {
            const owner = ownerId ? people.get(ownerId) : undefined;
            return {
              id: contact.id,
              href: `/contacts/${contact.id}`,
              title: nameOf(contact),
              day: recordDay(fieldValue(calendar.field, contact, contact.customFields)) ?? "",
              // Their owner's face, else their own.
              face: owner
                ? { name: owner.name, image: personAvatar(null, owner.email, settings.gravatarPhotos) }
                : { name: nameOf(contact), image: personAvatar(contact.avatarUrl, contact.email) },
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
            action={<LinkButton href="/contacts">{tc("clearFilters")}</LinkButton>}
          />
        ) : (
          <EmptyState
            fox="sniff"
            title={t("empty")}
            hint={t("convertedHint")}
            action={<LinkButton href="/leads">{t("goToLeads")}</LinkButton>}
          />
        )
      ) : board && grouped ? (
        <RecordBoard
          list="contacts"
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
        // Fixed columns, so a long email or company name is cut short rather
        // than pushing the table wider than the screen. Below 640px each row
        // stacks (`fx-table-stack`) into the person, their open opportunities
        // and one muted line with the company; the secondary columns return on
        // wider screens and all of it is on the contact page.
        <ListShell list="contacts" columns={cols.columns} filters={headFilters} admin={admin} totals={{ columns: totalCols, results: totals }}>
        <Table className="fx-table-stack table-fixed" footer={pager} wide={listed.length}>
          <thead>
            <OrderedRow head order={cols.order} widths={cols.widths} end={admin ? <AddFieldTh entity="contact" noun="contacts" /> : null}>
              <SortableTh sortKey="name" className="w-[21%] fx-col-name">{t("table.name")}</SortableTh>
              {companyVisible && (
                <Th data-col="company,location" className="w-[19%]">
                  <span className="inline-flex items-center gap-3">
                    {shows("company") && <SortLink sortKey="company">{t("table.company")}</SortLink>}
                    {shows("location") && <SortLink sortKey="location">{t("table.region")}</SortLink>}
                  </span>
                </Th>
              )}
              {shows("emailPhone") && <Th data-col="emailPhone" className="fx-col-optional w-[17.5%]">{t("table.emailPhone")}</Th>}
              {shows("source") && <SortableTh data-col="source" sortKey="source" className="fx-col-secondary w-[9%]">{t("table.source")}</SortableTh>}
              {shows("deals") && <Th data-col="deals" className="w-[12.5%]">{t("table.deals")}</Th>}
              {shows("owner") && <Th data-col="owner" className="fx-col-secondary w-[13%]">{t("table.owner")}</Th>}
              {shows("createdAt") && (
                <SortableTh data-col="createdAt" sortKey="createdAt" className="fx-col-secondary w-[8%] text-right">
                  {t("table.added")}
                </SortableTh>
              )}
              {listed.map((f) =>
                sortableField(f) ? (
                  <SortableTh key={f.key} data-col={`cf.${f.key}`} sortKey={customSortKey(f.key)} className="fx-col-secondary w-[10%]">{f.label}</SortableTh>
                ) : (
                  <Th key={f.key} data-col={`cf.${f.key}`} className="fx-col-secondary w-[10%]">{f.label}</Th>
                ),
              )}
            </OrderedRow>
          </thead>
          <tbody>
            {rows.map(({ contact, companyName, companyLogoUrl, openDeals, ownerId, testRecord }) => {
              // Null while the column is hidden; "" when it shows and nobody set one.
              const company = shows("company") ? (companyName ?? "") : null;
              return (
                <OrderedRow key={contact.id} order={cols.order} end={admin ? <Td className="max-sm:hidden" /> : null}>
                  <Td className="fx-cell-primary fx-col-name">
                    {/* The photo when there is one, the monogram when there is
                        not (or when the link has expired), so every row has a
                        face to land on. */}
                    <span className="flex items-center gap-3">
                      <Avatar name={nameOf(contact)} image={personAvatar(contact.avatarUrl, contact.email)} hue={personHue(contact.id)} person={contact.id} size="md" />
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5">
                          <Link
                            href={`/contacts/${contact.id}`}
                            title={nameOf(contact)}
                            className="row-link min-w-0 truncate font-medium text-foreground hover:text-accent-700"
                          >
                            {nameOf(contact)}
                          </Link>
                          {contact.archivedAt ? <Badge tone="neutral">{t("archivedBadge")}</Badge> : null}
                          {testRecord ? <TestBadge person /> : null}
                        </span>
                        <span className="fx-cell-sub max-sm:hidden" title={contact.jobTitle ?? undefined}>{contact.jobTitle}</span>
                      </span>
                    </span>
                  </Td>
                  {companyVisible && (
                    <Td data-col="company,location">
                      <span className="flex items-center gap-2.5">
                        {company ? <CompanyMark name={company} image={companyLogoUrl} size="sm" /> : null}
                        <span className="min-w-0">
                          {company && contact.companyId ? (
                            <Link href={`/companies/${contact.companyId}`} title={company} className="block truncate hover:text-accent-700">
                              {company}
                            </Link>
                          ) : company !== null ? (
                            <span className="block truncate text-muted-foreground">{company || <NoValue />}</span>
                          ) : null}
                          {shows("location") ? (
                            <RegionCellEdit value={contact.location} label={t("table.region")} action={patchContactFieldAction.bind(null, contact.id, "location")}>
                              <span className="fx-cell-sub" title={contact.location ?? undefined}>{contact.location || <NoValue />}</span>
                            </RegionCellEdit>
                          ) : null}
                        </span>
                      </span>
                    </Td>
                  )}
                  {shows("emailPhone") && (
                    <Td data-col="emailPhone" className="fx-col-optional">
                      {/* Each edited where it sits (Corwin); a person with neither gets the email box. */}
                      {contact.email || !contact.phone ? (
                        <CellEdit value={contact.email} label="Email" inputType="email" action={patchContactFieldAction.bind(null, contact.id, "email")}>
                          {contact.email ? (
                            <span className="flex items-center gap-1.5">
                              <Mail aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                              <span className="truncate" title={contact.email}>{contact.email}</span>
                            </span>
                          ) : <NoValue />}
                        </CellEdit>
                      ) : null}
                      {contact.phone ? (
                        <CellEdit value={contact.phone} label="Phone" inputType="tel" action={patchContactFieldAction.bind(null, contact.id, "phone")}>
                          <span className="flex items-center gap-1.5 text-xs leading-4 text-muted-foreground">
                            <Phone aria-hidden className="size-3.5 shrink-0" />
                            <span className="truncate" title={contact.phone}>{contact.phone}</span>
                          </span>
                        </CellEdit>
                      ) : null}
                    </Td>
                  )}
                  {shows("source") && (
                    // Plain text, not a chip: the same word in a pill on every
                    // row read as noise, not as a value to compare.
                    <Td data-col="source" className="capitalize text-muted-foreground fx-col-secondary">{tc(`sources.${contact.source}`)}</Td>
                  )}
                  {shows("deals") && (
                    <Td data-col="deals" className="fx-cell-end">
                      {openDeals > 0 ? (
                        <Badge tone="accent">{t("openBadge", { count: openDeals })}</Badge>
                      ) : (
                        <NoValue />
                      )}
                    </Td>
                  )}
                  {shows("owner") && (
                    <Td data-col="owner" className="fx-col-secondary" title={(ownerId && people.get(ownerId)?.name) || undefined}>
                      {ownerOf(ownerId) ?? <span className="text-xs capitalize text-muted-foreground">{tc("unassigned")}</span>}
                    </Td>
                  )}
                  {shows("createdAt") && (
                    <Td data-col="createdAt" className="fx-num text-xs text-muted-foreground fx-col-secondary">
                      <span title={formatDateTime(contact.createdAt, locale)}>
                        {timeAgo(contact.createdAt, locale)}
                      </span>
                    </Td>
                  )}
                  {listed.map((f) => (
                    <Td key={f.key} data-col={`cf.${f.key}`} className="truncate text-muted-foreground fx-col-secondary">
                      <CustomCell field={f} values={contact.customFields} recordId={contact.id} names={names} />
                    </Td>
                  ))}
                </OrderedRow>
              );
            })}
          </tbody>
          <tfoot>
            <OrderedRow order={cols.order} end={admin ? <Td className="max-sm:hidden" /> : null}>
              <TotalsCell className="fx-col-name" columns={[{ key: "name", label: t("table.name") }]} />
              {companyVisible && (
                <TotalsCell data-col="company,location" columns={[
                  ...(shows("company") ? [{ key: "company", label: t("table.company") }] : []),
                  ...(shows("location") ? [{ key: "location", label: t("table.region") }] : []),
                ]} />
              )}
              {shows("emailPhone") && <TotalsCell data-col="emailPhone" className="fx-col-optional" columns={[{ key: "emailPhone", label: t("table.emailPhone") }]} />}
              {shows("source") && <TotalsCell data-col="source" className="fx-col-secondary" columns={[{ key: "source", label: t("table.source") }]} />}
              {shows("deals") && <TotalsCell data-col="deals" columns={[{ key: "deals", label: t("table.deals") }]} />}
              {shows("owner") && <TotalsCell data-col="owner" className="fx-col-secondary" columns={[{ key: "owner", label: t("table.owner") }]} />}
              {shows("createdAt") && <TotalsCell data-col="createdAt" className="fx-col-secondary" columns={[{ key: "createdAt", label: t("table.added") }]} />}
              {listed.map((f) => <TotalsCell key={f.key} data-col={`cf.${f.key}`} className="fx-col-secondary" columns={[{ key: `cf.${f.key}`, label: f.label }]} />)}
            </OrderedRow>
          </tfoot>
        </Table>
        </ListShell>
      )}

      {view === "cards" || (rows.length === 0 && total > 0) ? <div className="mt-4">{pager}</div> : null}
    </div>
  );
}

/** "First Last", else the email: what a contact is called in the table and on a card. */
function nameOf(contact: { firstName: string; lastName: string; email: string | null }) {
  return `${contact.firstName} ${contact.lastName}`.trim() || contact.email || "Unknown";
}
