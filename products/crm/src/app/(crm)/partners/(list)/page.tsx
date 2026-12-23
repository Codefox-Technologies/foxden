import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { formatCentimes } from "@/common/money";
import { commissionTerms } from "@/modules/partners/commission";
import { requireUser } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import {
  listPartners,
  netPaidByPartner,
  partnerFigures,
  partnerRegionCounts,
  partnerStatusCounts,
  type CurrencyNet,
  type CurrencyTotal,
} from "@/modules/partners/repository";
import { portalStateByPartner } from "@/modules/partners/portal-accounts";
import { offeredOptions, optionLabel, optionList } from "@/modules/settings/option-lists";
import { EditOptionList } from "@/components/edit-option-list";
import type { Partner } from "@/modules/partners/service";
import { partners } from "@/db/schema";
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
import { getSettings } from "@/modules/settings/registry";
import { columnsShown, columnLabels } from "@/modules/settings/columns";
import { columnSetup } from "@/modules/settings/column-choice";
import { columnChoice } from "@/lib/list-setup";
import { withRecordSorts } from "@/components/record-sorts";
import { ListOptions } from "@/components/list-options";
import { ListShell } from "@/components/list-shell";
import { columnFilters } from "@/modules/settings/column-choice";
import { ProgrammeSettings } from "../programme-settings";
import { PartnerTabs } from "../partner-tabs";
import { NewPartnerLeadForm } from "../../partner-leads/new-partner-lead-form";
import { Money, PartnerTable, PortalIcon, type MoneyCell, type PartnerRowView } from "../partner-table";
import { hueFor } from "@/common/tones";
import { TestBadge } from "@/components/test-record";
import { AddFieldTh } from "@/components/add-field";
import { CustomCell } from "@/components/record/custom-fields";
import { activeCustomFields, relationNames } from "@/modules/custom-fields/service";
import { customFacets, customListQuery, customParam, customSortKey, filterableFields, sortableField } from "@/modules/custom-fields/lists";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";
export const metadata = { title: "Partners" };

// One screen, not the whole bucket. The list was capped at 200 with no way
// past it, under a header that printed the real total — so a bucket of 312 said
// 312 over a table of 200 and the other 112 were unreachable.
const PAGE_SIZE = 100;

const STATUSES: Partner["status"][] = ["active", "pending", "ended"];
const statusTone = (s: Partner["status"]) => (s === "active" ? "good" : s === "ended" ? "neutral" : "warning");
const AGREEMENT = ["yes", "no"] as const;

/** Per-currency money as one cell: the largest figure, the rest counted. */
function moneyCell(rows: Array<{ currency: string; amount: bigint }>): MoneyCell | null {
  const abs = (v: bigint) => (v < 0n ? -v : v);
  const sorted = [...rows].sort((a, b) => (abs(b.amount) > abs(a.amount) ? 1 : abs(b.amount) < abs(a.amount) ? -1 : 0));
  const top = sorted[0];
  if (!top) return null;
  return {
    top: formatCentimes(top.amount, top.currency),
    all: sorted.map((r) => formatCentimes(r.amount, r.currency)).join(" · "),
    more: sorted.length - 1,
    // The sign of the figure shown, not "any currency is negative": a +50 000
    // USD headline beside a −200 EUR clawback is not a red number.
    negative: top.amount < 0n,
  };
}
const totals = (rows: CurrencyTotal[]) => moneyCell(rows.map((r) => ({ currency: r.currency, amount: r.totalCentimes })));
const nets = (rows: CurrencyNet[] | undefined) => moneyCell((rows ?? []).map((r) => ({ currency: r.currency, amount: r.netCentimes })));

/**
 * The Partners list in the Leads list's shape (Dorian's pattern): heading and
 * actions, one search bar with the filter and the view switch, tabs by status
 * with their counts, a results line, then the table, which fits the screen and
 * scrolls under its head. Each row says what the partner brings: what they
 * introduced, the open pipeline and the won value from it, and what they have
 * been paid, each per currency.
 */
// The columns the table sorts by (its SortableTh and SortLinks), and the Options menu's Layout.
const PARTNER_SORTS = { name: "name", company: "company", location: "location", status: "status", commission: "commission", owner: "owner", createdAt: "createdAt" };
const PARTNER_MODES = [
  { value: "table", label: "Table" },
  { value: "cards", label: "Cards" },
];

export default async function PartnersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const t = await getTranslations("partners");
  const commissionWords = (p: Parameters<typeof commissionTerms>[0]) => {
    const terms = commissionTerms(p);
    if (terms.kind === "fixed") return formatCentimes(terms.amountCentimes, terms.currency);
    return terms.pct != null ? `${Number(terms.pct)}%` : null;
  };
  const tc = await getTranslations("common");
  const tpl = await getTranslations("partnerLeads");
  const tp = await getTranslations("portal.staff.states");
  const params = await searchParams;
  // The kinds are the instance's list (PART-11); a kind that earns needs no badge.
  const kindItems = await optionList(db, "partner_kind");
  const kindBadge = (k: string) => (kindItems.find((i) => i.key === k)?.role === "earns" ? null : optionLabel(kindItems, k));
  const view = listView(params.view);
  const page = pageParam(params.page);
  const status = enumParam(params.status, STATUSES);
  const kind = enumParam(params.kind, kindItems.map((k) => k.key));
  const agreement = enumParam(params.agreement, AGREEMENT);
  const owner = textParam(params.owner);
  const region = textParam(params.region);
  const query = textParam(params.q);
  const sort = textParam(params.sort);
  const dir = textParam(params.dir);
  const admin = user.role === "admin";

  // Their own fields filter and sort the list as on the other records (K2).
  const custom = await activeCustomFields(db, "partner");
  // Everything but the tab, so each tab says how many it would show before it is pressed.
  const common = {
    kind,
    agreement: agreement ? agreement === "yes" : undefined,
    ownerId: owner,
    region,
    query,
    custom: customListQuery("partners", custom, params, { key: sort, dir, tiebreak: partners.id }),
  };
  // The address's own-field filters, kept by every link the page makes.
  const cf = Object.fromEntries(filterableFields(custom).map((f) => [customParam(f.key), textParam(params[customParam(f.key)])]));
  const [{ rows, total }, { byStatus: counts, figures: headline }, byRegion, userRows, regions, settings, cookie, customFilter] = await Promise.all([
    listPartners(db, {
      ...common,
      status,
      sort,
      dir,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    }),
    partnerStatusCounts(db, common),
    partnerRegionCounts(db, { ...common, status }),
    listUsers(db),
    listRegions(db, partners),
    getSettings(db),
    columnChoice(db, user.id, "partners"),
    customFacets(db, "partners", custom, params),
  ]);
  const users = userRows.filter((u) => !u.disabledAt);
  const emails = new Map(userRows.map((u) => [u.id, u.email]));
  // The team's hidden columns, then each person's own choice (Corwin).
  // Portal access is an admin's column only.
  // An admin's own fields are columns too (PART-09).
  const cols = columnSetup("partners", settings.hiddenColumns, custom, cookie, columnLabels("partners", settings), PARTNER_SORTS);
  if (!admin) cols.columns = cols.columns.filter((c) => c.key !== "portal");
  const shows = columnsShown(cols.hidden, "partners");
  // Only the partners on this screen.
  const ids = rows.map((r) => r.partner.id);
  const [netPaid, figures, portal] = await Promise.all([
    netPaidByPartner(db, ids),
    partnerFigures(db, ids),
    // Portal access is an admin's to see, as on the partner page.
    admin ? portalStateByPartner(db, ids) : Promise.resolve(null),
  ]);
  const names = await relationNames(db, cols.listed, rows.map((r) => r.partner.customFields));
  const all = STATUSES.reduce((n, s) => n + counts[s], 0);
  const regionCount = new Map(byRegion.map((r) => [r.region, r.count]));

  const views: PartnerRowView[] = rows.map(({ partner, companyName, companyLogoUrl, avatarUrl, email, ownerName, testRecord }) => {
    const f = figures.get(partner.id);
    return {
      id: partner.id,
      name: partner.name,
      company: companyName,
      companyId: partner.companyId,
      logo: companyLogoUrl,
      face: personAvatar(avatarUrl, email),
      status: partner.status,
      kind: partner.kind,
      kindBadge: kindBadge(partner.kind),
      // The share, or a fixed amount per won deal (PART-12), as the partner page says it.
      commission: commissionWords(partner),
      perWin: partner.commissionKind === "fixed",
      location: partner.location,
      agreementSigned: partner.agreementSigned,
      leads: f?.leads ?? 0,
      deals: f?.deals ?? 0,
      pipeline: totals(f?.open ?? []),
      won: totals(f?.won ?? []),
      netPaid: nets(netPaid.get(partner.id)),
      portal: portal ? (portal.get(partner.id) ?? null) : undefined,
      owner: ownerName && partner.ownerId ? { name: ownerName, image: personAvatar(null, emails.get(partner.ownerId)) } : null,
      createdAt: partner.createdAt.toISOString(),
      testRecord,
    };
  });

  // `kind` and `agreement` are deliberately absent: /api/partners/export does
  // not read them yet, and a parameter the route ignores would promise a
  // filtered CSV it does not deliver.
  const exportHref = hrefWith("/api/partners/export", { status, owner, region, q: query, ...cf });
  const filtered = Boolean(status || kind || agreement || owner || region || query || Object.values(cf).some(Boolean));
  /** This page with one filter changed, every other one and the view kept. `page`
   *  is dropped: a different filter is a different list. */
  const listHref = (over: Record<string, string | null | undefined> = {}) =>
    hrefWith("/partners", {
      status,
      kind,
      agreement,
      owner,
      region,
      q: query,
      ...cf,
      sort,
      dir,
      view: view === "cards" ? view : null,
      ...over,
    });

  // "Nothing matches these filters" leaves the reader hunting for the one they
  // set, so the empty state names them.
  const activeFilters = [
    query && `“${query}”`,
    status && t(`tabs.${status}`),
    kind && optionLabel(kindItems, kind),
    agreement && t(`agreements.${agreement}`),
    owner && users.find((u) => u.id === owner)?.name,
    region,
  ].filter((v): v is string => Boolean(v));

  // A partner starts as a partnership lead and becomes one when converted, as
  // a person starts as a lead: this opens the Partnership Leads list's own form.
  const newPartnerLead = (
    <ResponsiveModal title={tpl("new.title")} description={tpl("new.subtitle")} triggerLabel={tpl("newPartnerLead")} size="lg">
      <NewPartnerLeadForm
        kinds={offeredOptions(kindItems)}
        editKinds={admin ? <EditOptionList list="partner_kind" title={t("form.kind")} items={kindItems} /> : undefined}
      />
    </ResponsiveModal>
  );

  const pager = <Pager path="/partners" param="page" page={page} pageSize={PAGE_SIZE} total={total} shown={rows.length} />;

  // The Filter menu's facets, which each column's heading also filters by (Corwin).
  const facets = [
    {
      name: "kind",
      label: t("form.kind"),
      anyLabel: t("allKinds"),
      options: kindItems.map((k) => ({ value: k.key, label: k.label })),
    },
    {
      name: "agreement",
      label: t("agreement"),
      anyLabel: t("allAgreements"),
      options: AGREEMENT.map((a) => ({ value: a, label: t(`agreements.${a}`) })),
    },
    {
      name: "owner",
      label: t("table.owner"),
      anyLabel: t("allOwners"),
      options: users.map((u) => ({ value: u.id, label: u.name, avatar: true })),
    },
    {
      name: "region",
      label: t("table.region"),
      anyLabel: tc("allRegions"),
      options: regions.map((r) => ({ value: r, label: r, hint: regionCount.get(r) ?? 0 })),
    },
    ...customFilter.facets,
  ];
  const headFilters = columnFilters(facets, { owner: "owner", location: "region" });

  return (
    <div className={cx("mx-auto w-full max-w-[1360px]", view !== "cards" && "fit-view")}>
      <HeadBand composition="collection">
        <PageHeader
          title={t("title")}
          description={
            <>
              {/* The partner totals leave test partners out; the tabs count the rows they list (Bastian). */}
              {t("subtitle", { count: headline.partners })} · {t("activeCount", { count: headline.active })}
              {all > headline.partners ? ` · ${t("testLeftOut", { count: all - headline.partners })}` : null}
            </>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <LinkButton href={exportHref} variant="ghost" className="fx-desktop-only" prefetch={false}>{t("exportCsv")}</LinkButton>
              <LinkButton href="/import?type=partners" variant="secondary" className="fx-desktop-only">{t("importCsv")}</LinkButton>
              {admin ? <ProgrammeSettings /> : null}
              {newPartnerLead}
            </div>
          }
        />
      </HeadBand>
      {/* Saved views as tabs above the list (Corwin). */}
      <PartnerTabs tab="partners" />
      <SavedViews list="partners" />

      <ListFilterBar
        search={{ label: t("searchPlaceholder"), value: query }}
        trailing={
          <>
            <ListOptions
              list="partners"
              columns={cols.columns}
              admin={admin}
              customize="/settings/customize?object=columns"
              path="/partners"
              modes={PARTNER_MODES}
              view={view}
              sorts={withRecordSorts(cols.columns.flatMap((c) => (c.sort ? [{ key: c.sort, label: c.label }] : [])))}
            />
            <ViewSwitch path="/partners" params={params} view={view} />
          </>
        }
        carry={["status"]}
      >
        {/* The region options say how many each would show: the counts the
            By region chart drew above the list. The status chart is the tabs. */}
        <FilterMenu
          facets={facets}
          defaultValue={{ kind: kind ?? "", agreement: agreement ?? "", owner: owner ?? "", region: region ?? "", ...customFilter.values }}
          submitOnChange
          label={tc("filter")}
          clearLabel={tc("clearFilters")}
        />
      </ListFilterBar>

      <SegmentedLinks label={t("title")} variant="underline" current="page" value={status ?? ""} href={(value) => listHref({ status: value || null })}
        options={[
          { value: "", title: t("tabs.all"), count: all },
          ...STATUSES.map((s) => ({ value: s, title: t(`tabs.${s}`), count: counts[s] })),
        ].map((item) => ({ value: item.value, label: <span className="inline-flex items-center gap-2">{item.title}<span className="text-xs font-normal tabular-nums text-muted-foreground">{item.count.toLocaleString("en-GB")}</span></span> }))}
      />
      <div className="h-3" />

      {rows.length === 0 && total > 0 ? (
        <PagePastEnd href={listHref()} />
      ) : rows.length === 0 ? (
        filtered ? (
          <EmptyState
            filtered
            title={tc("noMatches")}
            hint={activeFilters.length > 0 ? t("noMatchesHint", { filters: activeFilters.join(", ") }) : tc("noMatchesHint")}
            action={<LinkButton href="/partners">{tc("clearFilters")}</LinkButton>}
          />
        ) : (
          // The hint already names partnership leads as where a Partner comes
          // from; this is the link it was missing.
          <EmptyState fox="wave"
            title={t("empty")}
            hint={t("emptyHint")}
            action={<LinkButton href="/partner-leads">{t("emptyAction")}</LinkButton>}
          />
        )
      ) : view === "cards" ? (
        <RecordCards
          items={views.map((r) => ({
            id: r.id,
            href: `/partners/${r.id}`,
            title: r.name,
            mark: r.companyId ? <CompanyMark name={r.company ?? r.name} image={r.logo} size="md" /> : <Avatar name={r.name} image={r.face} size="lg" />,
            // Built from the same gate as the table, or an instance that hid a
            // column got it straight back by clicking Cards.
            subtitle: [shows("company") ? r.company : null, shows("location") ? r.location : null].filter(Boolean).join(" · ") || undefined,
            // The largest currency only; the rest reads in the facts below.
            amount: shows("netPaid") && r.netPaid ? <Money cell={r.netPaid} /> : undefined,
            badges: (
              <>
                {shows("status") ? (
                  <>
                    <Badge tone={statusTone(r.status)} className="capitalize">{t(`statuses.${r.status}`)}</Badge>
                    {r.kindBadge ? <Badge tone={hueFor(r.kind)}>{r.kindBadge}</Badge> : null}
                    {r.agreementSigned ? <Badge tone="outline">{t("agreements.yes")}</Badge> : null}
                  </>
                ) : null}
                {r.testRecord ? <TestBadge /> : null}
              </>
            ),
            facts: [
              ...(shows("commission") ? [{ label: t("table.commission"), value: r.commission ? (r.perWin ? t("table.fixedPerWin", { amount: r.commission }) : r.commission) : <NoValue /> }] : []),
              ...(shows("introduced") ? [{ label: t("table.introduced"), value: r.leads + r.deals ? t("table.introducedHint", { leadCount: r.leads, dealCount: r.deals }) : <NoValue /> }] : []),
              ...(shows("pipeline") ? [{ label: t("table.pipeline"), value: r.pipeline?.all ?? <NoValue /> }] : []),
              ...(shows("won") ? [{ label: t("table.won"), value: r.won?.all ?? <NoValue /> }] : []),
              ...(shows("netPaid") && r.netPaid && r.netPaid.more > 0 ? [{ label: t("table.netPaid"), value: r.netPaid.all }] : []),
              ...(admin && shows("portal") ? [{ label: t("table.portal"), value: r.portal ? <span className="inline-flex items-center gap-1.5"><PortalIcon state={r.portal} label={tp(r.portal)} />{tp(r.portal)}</span> : <NoValue /> }] : []),
              ...(shows("owner") ? [{ label: t("table.owner"), value: r.owner ? <Person name={r.owner.name} image={r.owner.image} size="xs" /> : t("detail.noOwner") }] : []),
              ...(shows("createdAt") ? [{ label: t("table.since"), value: timeAgo(new Date(r.createdAt)) }] : []),
            ],
          }))}
        />
      ) : (
        <ListShell list="partners" columns={cols.columns} filters={headFilters} admin={admin} customize="/settings/customize?object=columns">
          <PartnerTable
            hiddenColumns={cols.hidden}
            order={cols.order}
            widths={cols.widths}
            rows={views}
            portal={admin}
            footer={pager}
            custom={{
              fields: cols.listed.map((f) => ({ key: f.key, label: f.label, sort: sortableField(f) ? customSortKey(f.key) : undefined })),
              cells: Object.fromEntries(
                rows.map(({ partner }) => [
                  partner.id,
                  Object.fromEntries(cols.listed.map((f) => [f.key, <CustomCell key={f.key} field={f} values={partner.customFields} recordId={partner.id} names={names} />])),
                ]),
              ),
              end: admin ? <AddFieldTh entity="partner" noun="partners" /> : null,
            }}
          />
        </ListShell>
      )}

      {view === "cards" || (rows.length === 0 && total > 0) ? <div className="mt-4">{pager}</div> : null}
    </div>
  );
}
