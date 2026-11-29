import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CircleAlert, X } from "lucide-react";
import { db } from "@/db/client";
import { businessTimeZone } from "@/config/env";
import { requireUser } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { listPartnerLeads, partnerLeadCounts, PARTNER_LEADS_TO_WORK } from "@/modules/partner-leads/repository";
import { offeredOptions, optionLabel, optionList } from "@/modules/settings/option-lists";
import { EditOptionList } from "@/components/edit-option-list";
import { NotificationRuleBell } from "@/components/notification-rule-bell";
import { notificationRule } from "@/modules/notifications/rules";
import { partnerLeads } from "@/db/schema";
import { listRegions } from "@/modules/regions/service";
import { listUsers } from "@/modules/auth/service";
import { personAvatar } from "@/modules/contacts/avatar";
import { Badge, LinkButton, NoValue, Pager, cx, timeAgo } from "@/components/ui";
import { RecordCards, ViewSwitch, listView } from "@/components/record-cards";
import { EmptyState, PageHeader } from "@brand/react/feedback";
import { Avatar, Person } from "@brand/react/Avatar";
import { FilterMenu } from "@brand/react/Filter";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { CompanyMark } from "@/components/company-mark";
import { ListFilterBar } from "@/components/list-filter-bar";
import { SavedViews } from "@/components/saved-views";
import { PagePastEnd } from "@/components/page-past-end";
import { ResponsiveModal } from "@/components/responsive-modal";
import { TestBadge } from "@/components/test-record";
import { getSettings } from "@/modules/settings/registry";
import { columnsShown, columnLabels } from "@/modules/settings/columns";
import { columnSetup } from "@/modules/settings/column-choice";
import { savedColumnChoice } from "@/modules/settings/list-columns";
import { withRecordSorts } from "@/components/record-sorts";
import { ListOptions } from "@/components/list-options";
import { ListShell } from "@/components/list-shell";
import { columnFilters } from "@/modules/settings/column-choice";
import { NewPartnerLeadForm } from "../new-partner-lead-form";
import { partnerLeadStageTone as stageTone } from "@/modules/partner-leads/journey";
import { PartnerLeadTable, type PartnerLeadRowView } from "../partner-lead-table";
import { AddFieldTh } from "@/components/add-field";
import { CustomCell } from "@/components/record/custom-fields";
import { activeCustomFields, relationNames } from "@/modules/custom-fields/service";
import { customFacets, customListQuery, customParam, customSortKey, filterableFields, sortableField } from "@/modules/custom-fields/lists";
import { hueFor } from "@/common/tones";
import { dateLocale } from "@/common/date-format";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";
export const metadata = { title: "Partnership Leads" };

// One screen, not the whole bucket. The list was capped at 200 with no way
// past it, under a header that printed the real total — so a bucket of 312 said
// 312 over a table of 200 and the other 112 were unreachable.
const PAGE_SIZE = 100;

// The columns the table sorts by, for the Options menu's Sort and each heading's ⋯.
const PARTNER_LEAD_SORTS = { kind: "kind", status: "status", owner: "owner", lastTouch: "lastTouch", createdAt: "createdAt", company: "company", location: "location" };
const PARTNER_LEAD_MODES = [
  { value: "table", label: "Table" },
  { value: "cards", label: "Cards" },
];

/**
 * The Partnership Leads list in the Leads and Partners lists' shape (Dorian's
 * pattern): heading and actions, one search bar with Filter and the view
 * switch, tabs by stage with their counts, a results line, then the table,
 * which fits the screen and scrolls under its head. It opens on To work (new
 * and contacted), and each row says who they are, where they stand, when we
 * last spoke and what happens next; an open lead with nothing scheduled says
 * so, and the results line counts those and filters to them in one press.
 */
export default async function PartnerLeadsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const admin = user.role === "admin";
  const t = await getTranslations("partnerLeads");
  const tc = await getTranslations("common");
  const tp = await getTranslations("partners");
  const params = await searchParams;
  // The statuses and kinds are the instance's lists (PART-08 and PART-11): an admin edits them where they show.
  const [statusItems, kindItems] = await Promise.all([optionList(db, "partner_lead_status"), optionList(db, "partner_kind")]);
  /** The tabs, in a partnership's order: the open ones first, as Leads opens on To work, then each status on the list. */
  const TABS = [PARTNER_LEADS_TO_WORK, ...statusItems.filter((s) => s.active).map((s) => s.key)];
  const statusWord = (tab: string) => (tab === "" || tab === PARTNER_LEADS_TO_WORK ? t(`tabs.${tab || "all"}`) : optionLabel(statusItems, tab));
  const kindWord = (k: string) => optionLabel(kindItems, k);
  const view = listView(params.view);
  const page = pageParam(params.page);
  // No `status` in the address is To work, as on Leads; `status=` (empty) is All.
  const status = params.status === undefined ? PARTNER_LEADS_TO_WORK : enumParam(params.status, TABS);
  const kind = enumParam(params.kind, kindItems.map((k) => k.key));
  const needsNext = params.next === "none";
  const owner = textParam(params.owner);
  const region = textParam(params.region);
  const query = textParam(params.q);
  const sort = textParam(params.sort);
  const dir = textParam(params.dir);

  // Their own fields filter and sort the list as on the other records (K2).
  const custom = await activeCustomFields(db, "partner_lead");
  // Everything but the tab, so each tab says how many it would show before it is pressed.
  const common = { kind, ownerId: owner, region, query, custom: customListQuery("partner_leads", custom, params, { key: sort, dir, tiebreak: partnerLeads.id }) };
  // The address's own-field filters, kept by every link the page makes.
  const cf = Object.fromEntries(filterableFields(custom).map((f) => [customParam(f.key), textParam(params[customParam(f.key)])]));
  const [{ rows, total }, counts, userRows, regions, settings, choice, customFilter] = await Promise.all([
    listPartnerLeads(db, {
      ...common,
      status,
      needsNextStep: needsNext,
      sort,
      dir,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    }),
    partnerLeadCounts(db, common),
    listUsers(db),
    listRegions(db, partnerLeads),
    getSettings(db),
    // Their own columns (Corwin: every list is arranged from its headers).
    savedColumnChoice(db, user.id, "partnerLeads"),
    customFacets(db, "partner_leads", custom, params),
  ]);
  // An admin's own fields are columns too (PART-09).
  const cols = columnSetup("partnerLeads", settings.hiddenColumns, custom, choice, columnLabels("partnerLeads", settings), PARTNER_LEAD_SORTS);
  const names = await relationNames(db, cols.listed, rows.map((r) => r.partnerLead.customFields));
  const users = userRows.filter((u) => !u.disabledAt);
  const emails = new Map(userRows.map((u) => [u.id, u.email]));
  const shows = columnsShown(cols.hidden, "partnerLeads");
  const now = new Date();
  const zone = businessTimeZone();
  const dueDay = (at: Date) => new Intl.DateTimeFormat(dateLocale(), { weekday: "short", day: "numeric", month: "short", timeZone: zone }).format(at);

  const views: PartnerLeadRowView[] = rows.map((r) => {
    const name = r.contactName || r.email || "Unknown";
    const due = r.nextTask?.dueAt ? new Date(r.nextTask.dueAt) : null;
    return {
      id: r.partnerLead.id,
      name,
      company: r.companyName,
      logo: r.companyLogoUrl,
      face: personAvatar(r.avatarUrl, r.email),
      location: r.partnerLead.location,
      kind: r.partnerLead.kind,
      status: r.partnerLead.status,
      owner: r.ownerName && r.partnerLead.ownerId ? { name: r.ownerName, image: personAvatar(null, emails.get(r.partnerLead.ownerId)) } : null,
      lastTouchAt: r.lastTouchAt,
      nextTask: r.nextTask ? { id: r.nextTask.id, title: r.nextTask.title, due: due ? dueDay(due) : null, overdue: due ? due < now : false } : null,
      needsNextStep: r.needsNextStep,
      partner: r.convertedPartner ? { id: r.convertedPartner.id, name: r.convertedPartner.name } : null,
      testRecord: r.testRecord,
      createdAt: r.partnerLead.createdAt.toISOString(),
    };
  });

  // `next` is deliberately absent: the export route reads the stage, kind,
  // owner, region, search and own fields, and a parameter it ignored would promise a
  // filtered CSV it does not deliver.
  const exportHref = hrefWith("/api/partner-leads/export", { status: status ?? "", kind, owner, region, q: query, ...cf });
  /** This page with one filter changed, every other one and the view kept. `page`
   *  is dropped: a different filter is a different list. The stage is written
   *  even when empty, since `status=` is the All tab and no `status` is To work. */
  const listHref = (over: Record<string, string | null | undefined> = {}) => {
    const stage = "status" in over ? (over.status ?? "") : (status ?? "");
    const href = hrefWith("/partner-leads", {
      status: stage,
      kind,
      next: needsNext ? "none" : null,
      owner,
      region,
      q: query,
      ...cf,
      sort,
      dir,
      view: view === "cards" ? view : null,
      ...over,
    });
    return stage ? href : `${href}${href.includes("?") ? "&" : "?"}status=`;
  };

  const filtered = Boolean(status || kind || needsNext || owner || region || query || Object.values(cf).some(Boolean));
  // "Nothing matches these filters" leaves the reader hunting for the one they
  // set, so the empty state names them, the To work default included.
  const activeFilters = [
    query && `“${query}”`,
    status && statusWord(status),
    kind && kindWord(kind),
    needsNext && t("needsNextOn"),
    owner && users.find((u) => u.id === owner)?.name,
    region,
  ].filter((v): v is string => Boolean(v));

  // Shown in the header and, when the bucket is empty, as the way forward.
  const newPartnerLead = (
    <ResponsiveModal title={t("new.title")} description={t("new.subtitle")} triggerLabel={t("newPartnerLead")} size="lg">
      <NewPartnerLeadForm
        kinds={offeredOptions(kindItems)}
        editKinds={admin ? <EditOptionList list="partner_kind" title={tp("form.kind")} items={kindItems} /> : undefined}
      />
    </ResponsiveModal>
  );

  /** A card's next step, as its row says it: the task, the partner it became, or that there is none. */
  const nextStep = (r: PartnerLeadRowView) => {
    if (r.nextTask) {
      return <span className={r.nextTask.overdue ? "text-danger-700" : undefined}>{[r.nextTask.title, r.nextTask.due].filter(Boolean).join(" · ")}</span>;
    }
    if (r.partner) return r.partner.name;
    return r.needsNextStep ? <span className="text-warning-700">{t("table.noNextStep")}</span> : <NoValue />;
  };

  const tabCount = (tab: string) =>
    tab === "" ? counts.all : tab === PARTNER_LEADS_TO_WORK ? counts.toWork : (counts.byStatus[tab] ?? 0);
  const { figures } = counts;

  const pager = <Pager path="/partner-leads" param="page" page={page} pageSize={PAGE_SIZE} total={total} shown={rows.length} />;

  // The Filter menu's facets, which each column's heading also filters by (Corwin).
  const facets = [
    {
      name: "kind",
      label: t("table.kind"),
      anyLabel: t("allKinds"),
      options: kindItems.map((k) => ({ value: k.key, label: k.label })),
    },
    {
      name: "owner",
      label: t("table.owner"),
      anyLabel: t("allOwners"),
      options: users.map((u) => ({ value: u.id, label: u.name, avatar: true })),
    },
    { name: "region", label: t("table.region"), anyLabel: tc("allRegions"), options: regions },
    ...customFilter.facets,
  ];
  const headFilters = columnFilters(facets, { kind: "kind", owner: "owner", location: "region" });

  return (
    <div className={cx("mx-auto w-full max-w-[1360px]", view !== "cards" && "fit-view")}>
      <HeadBand composition="collection">
        <PageHeader
          title={t("title")}
          description={t("headerCount", { count: counts.all, toWork: counts.toWork })}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <LinkButton href={exportHref} variant="ghost" className="fx-desktop-only" prefetch={false}>Export CSV</LinkButton>
              <LinkButton href="/partner-leads/import" variant="secondary" className="fx-desktop-only">{t("importCsv")}</LinkButton>
              {newPartnerLead}
            </div>
          }
        />
      </HeadBand>
      {/* Saved views as tabs above the list (Corwin). */}
      <SavedViews list="partnerLeads" />

      <ListFilterBar
        search={{ label: t("searchPlaceholder"), value: query }}
        trailing={
          <>
            <ListOptions
              list="partnerLeads"
              columns={cols.columns}
              admin={admin}
              customize="/settings/options#columns"
              path="/partner-leads"
              modes={PARTNER_LEAD_MODES}
              view={view}
              sorts={withRecordSorts(cols.columns.flatMap((c) => (c.sort ? [{ key: c.sort, label: c.label }] : [])))}
            />
            <ViewSwitch path="/partner-leads" params={params} view={view} />
          </>
        }
        carry={["status", "next"]}
      >
        <FilterMenu
          facets={facets}
          defaultValue={{ kind: kind ?? "", owner: owner ?? "", region: region ?? "", ...customFilter.values }}
          submitOnChange
          label={tc("filter")}
          clearLabel={tc("clearFilters")}
        />
      </ListFilterBar>

      {/* A phone gives the stage strip its own row; "Edit list…" and the bell go under it, not squeezing it to one tab. */}
      <div className="flex items-end gap-2 max-sm:flex-wrap max-sm:gap-y-1">
      <SegmentedLinks
        label={t("title")}
        variant="underline"
        className="max-sm:basis-full"
        current="page"
        value={status ?? ""}
        href={(value) => listHref({ status: value })}
        options={[...TABS, ""].map((tab) => ({
          value: tab,
          label: (
            <span className="inline-flex items-center gap-2">
              {statusWord(tab)}
              <span className="text-xs font-normal tabular-nums text-muted-foreground">{tabCount(tab).toLocaleString("en-GB")}</span>
            </span>
          ),
        }))}
      />
        {/* "Edit list…" beside the status strip, for admins (PART-08). */}
        {admin ? <span className="mb-1.5 shrink-0"><EditOptionList list="partner_lead_status" title={t("statusList")} items={statusItems} /></span> : null}
        {/* Who hears of a new partnership lead, where they arrive (Day 4 PR 4, PART-14). */}
        {admin ? (
          <span className="mb-1.5 shrink-0">
            <NotificationRuleBell title={(await getTranslations("notificationRules"))("partnerLeadsTitle")} rules={[await notificationRule(db, "partner_lead")]} />
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 text-xs text-muted-foreground">
        <p>
          <strong className="font-medium text-foreground">{t("subtitle", { count: total })}</strong>
          {` · ${statusWord(status ?? "")} · ${owner ? (users.find((u) => u.id === owner)?.name ?? t("table.owner")) : t("allOwners")}`}
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {/* The cue a table cannot give: open leads nobody has a next step on. One press shows only them. */}
          {needsNext ? (
            <Link href={listHref({ next: null })} className="inline-flex items-center gap-1.5 rounded-full bg-warning-50 px-2.5 py-1 font-medium text-warning-700 hover:underline">
              <CircleAlert size={13} aria-hidden />
              {t("needsNextOn")}
              <X size={12} aria-label={t("showAll")} />
            </Link>
          ) : counts.needsNextStep > 0 ? (
            <Link href={listHref({ next: "none", status: PARTNER_LEADS_TO_WORK })} title={t("needsNextHint")} className="inline-flex items-center gap-1.5 font-medium text-warning-700 hover:underline">
              <CircleAlert size={13} aria-hidden />
              {t("needsNext", { count: counts.needsNextStep })}
            </Link>
          ) : null}
          {figures.total > 0 ? (
            <span title={t("becamePartnersHint", { converted: figures.converted, total: figures.total })}>
              {t("becamePartners", { rate: Math.round((figures.converted / figures.total) * 100) })}
            </span>
          ) : null}
        </div>
      </div>

      {rows.length === 0 && total > 0 ? (
        <PagePastEnd href={listHref()} />
      ) : rows.length === 0 ? (
        status === PARTNER_LEADS_TO_WORK && !kind && !needsNext && !owner && !region && !query && counts.all > 0 ? (
          <EmptyState fox="look-back" title={t("emptyToWork")} hint={t("emptyToWorkHint")} action={<LinkButton href={listHref({ status: "" })}>{t("showAll")}</LinkButton>} />
        ) : filtered && counts.all > 0 ? (
          <EmptyState
            filtered
            title={tc("noMatches")}
            hint={activeFilters.length > 0 ? t("noMatchesHint", { filters: activeFilters.join(", ") }) : tc("noMatchesHint")}
            action={<LinkButton href="/partner-leads?status=">{tc("clearFilters")}</LinkButton>}
          />
        ) : (
          <EmptyState fox="look-back" title={t("empty")} hint={t("emptyHint")} action={newPartnerLead} />
        )
      ) : view === "cards" ? (
        <RecordCards
          items={views.map((r) => ({
            id: r.id,
            href: `/partner-leads/${r.id}`,
            title: r.name,
            mark: r.logo ? <CompanyMark name={r.company ?? r.name} image={r.logo} size="md" /> : <Avatar name={r.name} image={r.face} size="lg" />,
            // Built from the same gate as the table, or an instance that hid a
            // column got it straight back by clicking Cards.
            subtitle: [shows("company") ? r.company : null, shows("location") ? r.location : null].filter(Boolean).join(" · ") || undefined,
            badges: (
              <>
                {shows("status") ? <Badge tone={stageTone(r.status)}>{statusWord(r.status)}</Badge> : null}
                {shows("kind") ? <Badge tone={hueFor(r.kind)}>{kindWord(r.kind)}</Badge> : null}
                {r.testRecord ? <TestBadge /> : null}
              </>
            ),
            facts: [
              ...(shows("owner") ? [{ label: t("table.owner"), value: r.owner ? <Person name={r.owner.name} image={r.owner.image} size="xs" /> : t("unassigned") }] : []),
              ...(shows("lastTouch") ? [{ label: t("table.lastTouch"), value: r.lastTouchAt ? timeAgo(new Date(r.lastTouchAt)) : t("table.never") }] : []),
              ...(shows("nextStep") ? [{ label: t("table.nextStep"), value: nextStep(r) }] : []),
              ...(shows("createdAt") ? [{ label: t("table.added"), value: timeAgo(new Date(r.createdAt)) }] : []),
            ],
          }))}
        />
      ) : (
        <ListShell list="partnerLeads" columns={cols.columns} filters={headFilters} admin={admin} customize="/settings/options#columns">
          <PartnerLeadTable
            hiddenColumns={cols.hidden}
            order={cols.order}
            widths={cols.widths}
            rows={views}
            footer={pager}
            words={{ status: Object.fromEntries(statusItems.map((s) => [s.key, s.label])), kind: Object.fromEntries(kindItems.map((k) => [k.key, k.label])) }}
            custom={{
              fields: cols.listed.map((f) => ({ key: f.key, label: f.label, sort: sortableField(f) ? customSortKey(f.key) : undefined })),
              cells: Object.fromEntries(
                rows.map(({ partnerLead }) => [
                  partnerLead.id,
                  Object.fromEntries(cols.listed.map((f) => [f.key, <CustomCell key={f.key} field={f} values={partnerLead.customFields} recordId={partnerLead.id} names={names} />])),
                ]),
              ),
              end: admin ? <AddFieldTh entity="partner_lead" noun="partnership leads" /> : null,
            }}
          />
        </ListShell>
      )}

      {view === "cards" || (rows.length === 0 && total > 0) ? <div className="mt-4">{pager}</div> : null}
    </div>
  );
}
