import { NO_SHOW_STEP, REACHED_DEAL_STEPS, reachedStep } from "@/modules/leads/progression-stages";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import { roleOf } from "@/modules/pipelines/roles";
import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { features } from "@/config/env";
import { requireUser } from "@/lib/session";
import { pageParam } from "@/lib/pager";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { LEADS_TO_WORK, leadCounts, leadGroupCounts, listLeads } from "@/modules/leads/repository";
import { countsOf } from "@/modules/boards/service";
import { columnSetup } from "@/modules/settings/column-choice";
import { boardTotal, columnChoice, listGroupFields, listView, listWindow, tableTotals } from "@/lib/list-setup";
import { withRecordSorts } from "@/components/record-sorts";
import { ListOptions } from "@/components/list-options";
import { ListShell } from "@/components/list-shell";
import { columnFilters } from "@/modules/settings/column-choice";
import { AddFieldTh } from "@/components/add-field";
import { boardColumns } from "@/modules/boards/columns";
import { RecordBoard } from "@/components/record-board";
import { RecordCalendar } from "@/components/record-calendar";
import { CALENDAR_CAP, calendarProps, fieldValue, recordDay } from "@/modules/calendar/service";
import { CALENDAR_PARAMS } from "@/modules/calendar/days";
import { leads } from "@/db/schema";
import { listRegions } from "@/modules/regions/service";
import { listUsers } from "@/modules/auth/service";
import { renameLead, renameOpportunity } from "@/modules/leads/noun";
import { hiddenColumnsWithFields } from "@/modules/data-model/hidden-fields";
import { getSettings } from "@/modules/settings/registry";
import { leadStagesHeld, offeredOptions, optionList } from "@/modules/settings/option-lists";
import { EditOptionList } from "@/components/edit-option-list";
import { NotificationRuleBell } from "@/components/notification-rule-bell";
import { LEAD_EVENTS, listNotificationRules } from "@/modules/notifications/rules";
import { columnsOf, columnsShown, columnLabels } from "@/modules/settings/columns";
import { stageLabel } from "@/modules/leads/stage-labels";
import { leadSourceLabel, lookOf, optionsWithStored } from "@/modules/leads/constants";
import { picklistLooks } from "@/modules/settings/picklists";
import { activeCustomFields, relationNames } from "@/modules/custom-fields/service";
import { customFacets, customListQuery, customSortKey, sortableField } from "@/modules/custom-fields/lists";
import { customValueInput, customValueShown } from "@/modules/custom-fields/values";
import type { Lead } from "@/modules/leads/service";
import { Badge, LinkButton, OptionLabel, Pager, cx, leadStatusTone, timeAgo } from "@/components/ui";
import { ViewSwitch, type RecordCardItem } from "@/components/record-cards";
import { EmptyState, PageHeader } from "@brand/react/feedback";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { CompanyMark } from "@/components/company-mark";
import { Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { ListFilterBar } from "@/components/list-filter-bar";
import { SavedViews } from "@/components/saved-views";
import { FilterMenu } from "@brand/react/Filter";
import { ResponsiveModal } from "@/components/responsive-modal";
import { NewLeadForm } from "../new-lead-form";
import { LeadTable } from "../lead-table";
import { LeadDeck } from "../lead-deck";
import { TestBadge } from "@/components/test-record";
import { LEAD_INVENTORY_STAGES } from "@/modules/leads/inventory";
import { hueFor, isHue } from "@/common/tones";
import { boardStages } from "@/modules/leads/discovery";
import { cellInputFor } from "@/components/record/custom-fields";
import { totalColumns } from "@/modules/totals/service";
import { ladderOf, STAGE_KEY } from "@/modules/leads/stage-roles";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";

// From the catalogue rather than a constant, so the tab says this instance's word.
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("leads"))("title") };
}

// One screen, not the whole bucket. The list was capped at 200 with no way
// past it, under a header that printed the real total — so a bucket of 312 said
// 312 over a table of 200 and the other 112 were unreachable.
const PAGE_SIZE = 100;

// `leads.source` is the contact_source enum, and `common.sources` already names
// every value — so the Source filter is a closed list, not a distinct scan.
const SOURCES: Lead["source"][] = ["website", "outbound", "referral", "import", "manual"];

// Every leads column sorts by its own key (lead-table.tsx's SortLinks).
const LEAD_SORTS = Object.fromEntries(columnsOf("leads").map((key) => [key, key]));
// The Options menu's Layout; a view added to `?view=` is one more entry.
const LEAD_VIEWS = ["table", "compact", "cards", "board", "calendar"] as const;
const LEAD_MODES = [
  { value: "table", label: "Table" },
  { value: "compact", label: "Compact" },
  { value: "cards", label: "Cards" },
  { value: "board", label: "Board" },
  { value: "calendar", label: "Calendar" },
];

export default async function LeadsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const t = await getTranslations("leads");
  const tc = await getTranslations("common");
  const params = await searchParams;
  const page = pageParam(params.page);
  // The lead stages in the list's order and words: the filter, the
  // board's columns and their ⋯ menus, and "Edit list…" beside the strip,
  // each with the leads at it, which an archive moves first.
  const stages = await leadStagesHeld(db);
  const STATUSES = stages.map((s) => s.key as Lead["status"]);
  // Default to the leads still to be worked (New and Outreach attempted) when the
  // page is opened with no filter: Bastian's New bucket, which Fennec now moves
  // leads out of on their first call or email. An explicit "All statuses" pick
  // submits `status=` (empty) so it stays "all".
  const status = params.status === undefined && !params.stageReached ? LEADS_TO_WORK : enumParam(params.status, [LEADS_TO_WORK, ...STATUSES]);
  const source = enumParam(params.source, SOURCES);
  // Free text, not a closed list: a lead source no longer configured, or one an
  // import spelled its own way, is still a filter ("-" is the leads with none).
  const leadSource = textParam(params.leadSource);
  const owner = textParam(params.owner);
  const region = textParam(params.region);
  // Any lead stage of the instance's, an admin's own included, or an opportunity role (PROC-09); an old step name reads as its role.
  const stageReached = reachedStep(textParam(params.stageReached), stages.map((s) => s.key)) ?? undefined;
  const inventoryStage = enumParam(params.inventoryStage, LEAD_INVENTORY_STAGES);
  const realOnly = textParam(params.realOnly) === "1";
  const query = textParam(params.q);
  const sort = textParam(params.sort);
  const dir = textParam(params.dir);

  // An admin's money and relation fields filter and sort the list too (Corwin).
  const custom = await activeCustomFields(db, "lead");
  const filters = {
    status, source, leadSource, ownerId: owner, region, query, inventoryStage, stageReached, realOnly,
    custom: customListQuery("leads", custom, params, { key: sort, dir, tiebreak: leads.id }),
  };
  // "All leads" is the bucket (Bastian): Discovery booked and Discovery
  // sat are worked on the Opportunities board, so they are not listed here
  // twice. A link that names one of them (a report's row, an Overview bucket,
  // "ever reached") still lists exactly what it counted.
  const bucket = !status && !inventoryStage && !stageReached;
  const { view, board, calendar } = await listView(db, "leads", params, LEAD_VIEWS);
  const [{ rows, total }, counts, userRows, regions, settings, looks, customFilter, grouped, groupFields, cookie, totalCols, totals, reasonItems] = await Promise.all([
    listLeads(db, {
      ...filters,
      bucket,
      sort,
      dir,
      ...listWindow({ board, calendar }, page, PAGE_SIZE),
    }),
    // The shape of the bucket, under the same filters — two grouped counts, so
    // the strip costs one round trip beside the list rather than six.
    leadCounts(db, { ...filters, inventoryStage: undefined }),
    listUsers(db),
    listRegions(db, leads),
    getSettings(db),
    picklistLooks(db),
    customFacets(db, "leads", custom, params),
    board ? leadGroupCounts(db, { ...filters, bucket }, board.key) : null,
    listGroupFields(db, "leads", board),
    columnChoice(db, user.id, "leads"),
    totalColumns(db, "leads"),
    // Over every lead the filters match, not this page.
    tableTotals(db, { list: "leads", filters: { ...filters, bucket } }, params, !(board || calendar || view === "cards")),
    // The disqualify reasons the bulk bar offers (Anselm).
    optionList(db, "disqualify_reason"),
  ]);
  // The columns: the team's (hidden columns and fields, an admin's own fields
  // on the list, Corwin), then each person's own choice (Corwin).
  const cols = columnSetup("leads", hiddenColumnsWithFields(settings.hiddenColumns, settings.hiddenFields), custom, cookie, columnLabels("leads", settings), LEAD_SORTS);
  // The board's total under each column (Corwin): what Edit offers to add up, and the one in the address.
  const boardTotals = await boardTotal(db, { list: "leads", filters: { ...filters, bucket } }, board, params, cols.columns);
  const admin = user.role === "admin";
  const listed = cols.listed;
  // A relation shows its record's name (Corwin).
  const names = await relationNames(db, listed, rows.map((r) => r.lead.customFields));
  const customText = (values: Record<string, unknown>) =>
    Object.fromEntries(listed.map((f) => [f.key, customValueShown(f, values[f.key], names)]));
  const customHref = (values: Record<string, unknown>) =>
    Object.fromEntries(listed.flatMap((f) => (f.type === "relation" && names.get(String(values[f.key])) ? [[f.key, names.get(String(values[f.key]))!.href]] : [])));
  const users = userRows.filter((u) => !u.disabledAt);
  const shows = columnsShown(cols.hidden, "leads");
  const opportunities = renameOpportunity("Opportunities", settings.opportunityNoun);
  // This page writes its own copy rather than reading the catalogue, so it says the workspace's word itself.
  const leadWord = (text: string) => renameLead(text, settings.leadNoun);
  // "Ever reached" (PROC-09, N5): the lead stages in the strip's order, then each opportunity role a
  // pipeline's stage holds, named as the pipelines name it, then a no-show.
  const pipelineStages = (await listPipelinesWithStages(db)).flatMap((p) => p.stages);
  const reachedOptions = [
    ...stages.filter((s) => s.active || s.key === stageReached).map((s) => ({ value: s.key, label: s.label })),
    ...REACHED_DEAL_STEPS.flatMap((role) => {
      const names = [...new Set(pipelineStages.filter((st) => roleOf(st) === role).map((st) => st.name))];
      return names.length ? [{ value: role, label: `${opportunities}: ${names.join(" / ")}` }] : [];
    }),
    { value: NO_SHOW_STEP, label: "No-show" },
  ];
  const reachedLabel = reachedOptions.find((o) => o.value === stageReached)?.label ?? stageReached;

  const exportHref = hrefWith("/api/leads/export", { status, source, leadSource, owner, region, q: query, inventoryStage, stageReached, realOnly: realOnly ? "1" : undefined });
  // The strip counts every stage under the other filters; the stages worked
  // on the Opportunities board (PROC-14) are pointed at there instead of counted as a tab.
  const onBoard = boardStages(stages);
  const isOnBoard = (s: string) => onBoard.includes(s);
  const inDiscovery = onBoard.reduce((n, s) => n + (counts.byStatus[s] ?? 0), 0);
  const bucketTotal = counts.total - inDiscovery;
  const boardHref = hrefWith("/deals", { owner, q: query });
  const stage = (s: string) => stageLabel(settings.leadStageLabels, s, (k) => t(`statuses.${k}`));
  const label = (s: string) =>
    s === LEADS_TO_WORK ? "To work" : stage(s);
  const sourceLabel = (s: string) => (tc.has(`sources.${s}`) ? tc(`sources.${s}`) : s);
  // What a lead source is called: its label on Settings → Picklists, else the
  // catalogue's ("sales_navigator" → Sales Navigator), else a configured option
  // tidied ("trade_show" → Trade show), else the text exactly as typed — an
  // import's "Lusha; mobile DNC-flagged" is never re-cased into words nobody wrote.
  const leadSourceName = (v: string | null) => leadSourceLabel(v, settings.leadSources, t, looks);
  // Every breakdown row is a link into its own filtered list, which is the only
  // reason to draw the numbers rather than print them. It keeps the rest of the
  // URL (owner, region, search, view) and drops the page, because page 4 of the
  // bucket you just left is not page 4 of the one you asked for. An empty value
  // is written, not dropped: on Leads `status=` means "All statuses" and an
  // absent `status` means the to-work view (New and Outreach attempted).
  const narrowTo = (key: "status" | "source", value: string) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (k === key || k === "page" || (key === "status" && (k === "inventoryStage" || k === "stageReached"))) continue;
      if (typeof v === "string") qs.set(k, v);
      else if (Array.isArray(v)) for (const one of v) qs.append(k, one);
    }
    qs.set(key, value);
    return `/leads?${qs.toString()}`;
  };

  // Shown in the header and, when the bucket is empty, as the way forward.
  // The header's opens on arrival from the command menu's New lead (`?new=1`).
  const newLead = (open?: boolean) => (
    <ResponsiveModal
      defaultOpen={open}
      title={t("new.title")}
      description={t("new.subtitle")}
      triggerLabel={t("newLead")}
      size="lg"
    >
      <NewLeadForm hidden={settings.hiddenFields} rules={settings.requiredFields} leadSources={settings.leadSources} companySizes={settings.companySizes} looks={looks} customFields={custom} routingHref={admin ? "/settings/rules?trigger=lead_created&new=routing" : undefined} />
    </ResponsiveModal>
  );
  // `status` is the to-work view unless the URL names one, so a first visit is already
  // filtered — which is why an untouched bucket used to claim the CRM had no
  // leads at all. Clearing goes to `?status=` (empty), the same "all statuses"
  // the select submits; a bare /leads would just re-apply the default.
  const filtered = Boolean(status || source || leadSource || owner || region || query || inventoryStage || stageReached || realOnly);
  // A workspace with no leads at all, under nothing but the stage default, says how to start rather than
  // "Nothing matches" (the strip counts every stage under the other filters, so its total is the whole CRM here).
  const noLeadsYet = counts.total === 0 && !(source || leadSource || owner || region || query || inventoryStage || stageReached || realOnly);
  // Named rather than counted: "nothing matches" leaves a rep guessing which of
  // the four controls did it, and the stage default is one they never set.
  const activeFilters = [
    status === LEADS_TO_WORK ? label(status) : status ? `${t("allStatuses")}: ${label(status)}` : null,
    source ? `${t("table.source")}: ${sourceLabel(source)}` : null,
    leadSource
      ? `${t("table.leadSource")}: ${leadSourceName(leadSource === "-" ? null : leadSource) ?? t("leadSourceNotSet")}`
      : null,
    owner ? `${t("table.owner")}: ${users.find((u) => u.id === owner)?.name ?? owner}` : null,
    region ? `${tc("allRegions")}: ${region === "-" ? "Not set" : region}` : null,
    inventoryStage ? `Overview bucket: ${inventoryStage === "no_show" ? "No-show" : stage(inventoryStage)}` : null,
    stageReached ? `Ever reached: ${reachedLabel}` : null,
    realOnly ? "Test records excluded" : null,
    query ? `“${query}”` : null,
  ].filter(Boolean) as string[];

  // A lead as the Cards view and the board draw it. Built from the same gate as
  // the table, or an instance that hid a column got it straight back by
  // clicking Cards. The email and the switchboard chip belong to the name,
  // which is always shown.
  const cardOf = ({ lead, contactName, jobTitle, email, contactChannel, companyName, companyLogoUrl, contactAvatarUrl, ownerName, ownerAvatarUrl, lastContacted, testRecord }: (typeof rows)[number]): RecordCardItem => ({
    id: lead.id,
    href: `/leads/${lead.id}`,
    title: contactName || email || "Unknown",
    image: contactAvatarUrl,
    subtitle: [shows("jobTitle") ? jobTitle : null, email].filter(Boolean).join(" · "),
    badges: (
      <>
        {shows("status") ? <Badge tone={leadStatusTone(lead.status)}>{label(lead.status)}</Badge> : null}
        {/* Cased as the table's Channel column shows it. */}
        {shows("source") ? <Badge tone={hueFor(lead.source)}>{sourceLabel(lead.source)}</Badge> : null}
        {contactChannel === "switchboard" ? (
          <Badge tone="outline" title={t("switchboardHint")}>{t("switchboard")}</Badge>
        ) : null}
        {testRecord ? <TestBadge /> : null}
      </>
    ),
    facts: [
      ...(shows("company") ? [{ key: "company", label: t("table.company"), value: companyName ? <span className="inline-flex items-center gap-2"><CompanyMark name={companyName} image={companyLogoUrl} size="sm" />{companyName}</span> : "Not set" }] : []),
      ...(shows("leadSource")
        ? [{ key: "leadSource", label: t("table.leadSource"), value: <OptionLabel label={leadSourceName(lead.leadSource) ?? "—"} tone={lookOf(looks, "lead_source", lead.leadSource)?.tone} /> }]
        : []),
      ...(shows("location") ? [{ key: "location", label: t("table.region"), value: lead.location || "—" }] : []),
      ...(shows("owner")
        ? [{ key: "owner", label: t("table.owner"), value: ownerName ? <Person name={ownerName} image={settings.gravatarPhotos ? ownerAvatarUrl : null} hue={personHue(lead.ownerId)} person={lead.ownerId} size="xs" /> : tc("unassigned") }]
        : []),
      ...(shows("lastContacted")
        ? [{ key: "lastContacted", label: t("table.lastContacted"), value: lastContacted ? timeAgo(new Date(lastContacted)) : t("table.never") }]
        : []),
      ...(shows("createdAt") ? [{ key: "createdAt", label: t("table.received"), value: timeAgo(lead.createdAt) }] : []),
      ...listed.map((f) => ({ key: `cf.${f.key}`, label: f.label, value: customValueShown(f, lead.customFields[f.key], names) ?? "—" })),
    ],
  });

  // The stage board wears the colours the lists give a lead's status.
  const boardField = board?.field.key === "status"
    ? { ...board.field, options: board.field.options.map((o) => ({ ...o, tone: leadStatusTone(o.value as Lead["status"]) })) }
    : board?.field;

  const pager = <Pager path="/leads" param="page" page={page} pageSize={PAGE_SIZE} total={total} shown={rows.length} />;

  // The Filter menu's facets, which each column's heading also filters by (Corwin).
  const facets = [
    {
      name: "status",
      label: t("table.status"),
      anyLabel: t("allStatuses"),
      // The board's stages are worked there; one stays offered only
      // while a link has it chosen, so the chip still names it.
      options: [LEADS_TO_WORK, ...STATUSES]
        .filter((s) => !isOnBoard(s) || s === status)
        .map((s) => ({ value: s, label: label(s) })),
    },
    {
      name: "source",
      label: t("table.source"),
      anyLabel: t("allSources"),
      options: SOURCES.map((s) => ({ value: s, label: sourceLabel(s) })),
    },
    {
      name: "leadSource",
      label: t("table.leadSource"),
      anyLabel: t("allLeadSources"),
      // The configured list, plus whatever this URL already filters by so
      // it still shows as chosen, plus the leads with none.
      options: [
        ...optionsWithStored(
          settings.leadSources,
          leadSource === "-" ? "" : (leadSource ?? ""),
          (s) => leadSourceName(s) ?? s,
        ),
        { value: "-", label: t("leadSourceNotSet") },
      ],
    },
    {
      name: "owner",
      label: t("table.owner"),
      anyLabel: t("allOwners"),
      options: users.map((u) => ({ value: u.id, label: u.name, avatar: true })),
    },
    { name: "region", label: t("table.region"), anyLabel: tc("allRegions"), options: [...regions, { value: "-", label: "Region not set" }] },
    { name: "stageReached", label: "Ever reached", anyLabel: "Any step", options: reachedOptions },
    ...(inventoryStage ? [{ name: "inventoryStage", label: "Overview bucket", options: LEAD_INVENTORY_STAGES.map((value) => ({ value, label: value === "no_show" ? "No-show" : stage(value) })) }] : []),
    ...(realOnly ? [{ name: "realOnly", label: "Records", options: [{ value: "1", label: "Exclude test records" }] }] : []),
    ...customFilter.facets,
  ];
  const headFilters = columnFilters(facets, { status: "status", source: "source", leadSource: "leadSource", owner: "owner", location: "region" });

  return (
    <div className={cx("mx-auto w-full max-w-[1360px]", view !== "cards" && view !== "calendar" && "fit-view")}>
      <HeadBand composition="collection">
        <PageHeader
          data-leads-toolbar
          title={t("title")}
          description={
            <>
              {total === bucketTotal
                ? `${bucketTotal.toLocaleString("en-GB")} ${leadWord(bucketTotal === 1 ? "lead" : "leads")}`
                : `${total.toLocaleString("en-GB")} of ${bucketTotal.toLocaleString("en-GB")} ${leadWord("leads")}${status === LEADS_TO_WORK ? ", to work" : ", matching your filters"}`}
              {inDiscovery > 0 ? (
                <>
                  {" · "}
                  <Link href={boardHref} className="font-medium text-accent-700 hover:underline">
                    {inDiscovery.toLocaleString("en-GB")} on the {opportunities} board
                  </Link>
                </>
              ) : null}
            </>
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <LinkButton href={exportHref} variant="ghost" className="fx-desktop-only" prefetch={false}>{t("exportCsv")}</LinkButton>
              <LinkButton href="/leads/import" variant="secondary" className="fx-desktop-only">{t("importCsv")}</LinkButton>
              {features.lusha() ? <LinkButton href="/leads/prospect" variant="secondary" className="fx-desktop-only">{t("prospectLusha")}</LinkButton> : null}
              {newLead(params.new === "1")}
            </div>
          }
        />
      </HeadBand>
      {/* Saved views as tabs above the list (Corwin). */}
      <SavedViews list="leads" />

      <ListFilterBar
        search={{ label: t("searchPlaceholder"), value: query }}
        trailing={
          <>
            <ListOptions
              list="leads"
              columns={cols.columns}
              admin={admin}
              customize="/settings/customize/leads"
              path="/leads"
              modes={LEAD_MODES}
              view={view}
              groups={groupFields.map((f) => ({ key: f.key, label: f.label }))}
              group={board?.field.key}
              sorts={withRecordSorts(cols.columns.flatMap((c) => (c.sort ? [{ key: c.sort, label: c.label }] : [])))}
            />
            <ViewSwitch path="/leads" params={params} view={view} modes={["table", "compact", "cards", "board", "calendar"]} showOnMobile />
          </>
        }
        carry={["group", ...CALENDAR_PARAMS]}
      >
        <FilterMenu
          facets={facets}
          defaultValue={{
            status: status ?? "",
            source: source ?? "",
            leadSource: leadSource ?? "",
            owner: owner ?? "",
            region: region ?? "",
            inventoryStage: inventoryStage ?? "",
            stageReached: stageReached ?? "",
            realOnly: realOnly ? "1" : "",
            ...customFilter.values,
          }}
          submitOnChange
          label={tc("filter")}
          clearLabel={tc("clearFilters")}
        />
      </ListFilterBar>

      {/* A phone gives the stage strip its own row; "Edit list…" and the bell go under it, not squeezing it to one tab. */}
      <div className="flex items-end gap-2 max-sm:flex-wrap max-sm:gap-y-1">
      <SegmentedLinks label={leadWord("Lead stages")} variant="underline" current="page" className="max-sm:basis-full"
        value={inventoryStage || stageReached ? "overview" : status ?? ""} href={(value) => narrowTo("status", value)}
        options={[
          { value: LEADS_TO_WORK, title: "To work", count: (counts.byStatus[STAGE_KEY.start] ?? 0) + (counts.byStatus[STAGE_KEY.attempted] ?? 0) },
          { value: STAGE_KEY.reached, title: stage(STAGE_KEY.reached), count: counts.byStatus[STAGE_KEY.reached] ?? 0 },
          { value: "", title: leadWord("All leads"), count: bucketTotal },
        ].map((item) => ({ value: item.value, label: <span className="inline-flex items-center gap-2">{item.title}<span className="text-xs font-normal tabular-nums text-muted-foreground">{item.count.toLocaleString("en-GB")}</span></span> }))}
      />
        {admin ? <span className="mb-1.5 shrink-0"><EditOptionList list="lead_stage" title={t("stageList")} items={stages} /></span> : null}
        {/* The new-lead pop-ups and the outreach moves, where the leads they act on are (Day 4 PR 4). */}
        {admin ? (
          <span className="mb-1.5 shrink-0">
            <NotificationRuleBell
              title={(await getTranslations("notificationRules"))("leadsTitle")}
              rules={(await listNotificationRules(db)).filter((r) => r.event === "outreach_move" || LEAD_EVENTS.includes(r.event))}
            />
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs text-muted-foreground" data-leads-results>
        <p><strong className="font-medium text-foreground">{total.toLocaleString("en-GB")} {leadWord(total === 1 ? "lead" : "leads")}</strong>
          {inventoryStage ? ` · ${inventoryStage === "no_show" ? "No-show" : stage(inventoryStage)}` : status ? ` · ${label(status)}` : onBoard.length ? ` · Every stage but ${onBoard.map(stage).join(" and ")}` : " · Every stage"}
          {owner ? ` · ${users.find((u) => u.id === owner)?.name ?? "Selected owner"}` : " · All owners"}
        </p>
        <span>{status === LEADS_TO_WORK ? null : leadWord("Select a lead to review its activity")}</span>
      </div>

      {stageReached && <p className="mb-3 text-xs text-muted-foreground">{leadWord("Showing leads")} that ever reached {reachedLabel}. Their current statuses may differ.</p>}
      {status && isOnBoard(status) ? (
        <p className="mb-3 text-xs text-muted-foreground">
          {stage(status)} {leadWord("leads")} are worked on the{" "}
          <Link href={boardHref} className="font-medium text-accent-700 hover:underline">{opportunities} board</Link>.
        </p>
      ) : null}
      {calendar ? (
        <RecordCalendar
          list="leads"
          {...calendarProps(calendar)}
          capped={rows.length >= CALENDAR_CAP ? CALENDAR_CAP : null}
          chips={rows.map(({ lead, contactName, email, ownerName, ownerAvatarUrl }) => {
            const tone = leadStatusTone(lead.status);
            return {
              id: lead.id,
              href: `/leads/${lead.id}`,
              title: contactName || email || "Unknown",
              day: recordDay(fieldValue(calendar.field, lead, lead.customFields)) ?? "",
              face: ownerName ? { name: ownerName, image: settings.gravatarPhotos ? ownerAvatarUrl : null } : null,
              hue: isHue(tone) ? tone : null,
              movable: true,
            };
          })}
        />
      ) : rows.length === 0 ? (
        filtered && !noLeadsYet ? (
          <EmptyState
            filtered
            title={tc("noMatches")}
            hint={
              activeFilters.length
                ? t("noMatchesIn", { filters: activeFilters.join(" · ") })
                : tc("noMatchesHint")
            }
            action={
              <span className="flex flex-wrap justify-center gap-2">
                {/* A search for somebody at a board stage finds them on the board. */}
                {bucket && inDiscovery > 0 ? <LinkButton href={boardHref} variant="primary">{inDiscovery.toLocaleString("en-GB")} on the {opportunities} board</LinkButton> : null}
                <LinkButton href="/leads?status=">{tc("clearFilters")}</LinkButton>
              </span>
            }
          />
        ) : (
          <EmptyState title={t("empty")} hint={t("emptyHint")} action={newLead()} />
        )
      ) : board && boardField && grouped ? (
        <RecordBoard
          list="leads"
          field={boardField}
          fields={board.fields.map((f) => ({ key: f.key, label: f.label }))}
          columns={boardColumns(boardField, countsOf(grouped))}
          cards={rows.map((row) => ({ ...cardOf(row), group: row.groupKey ?? "" }))}
          cap={board.cap}
          stages={admin && boardField.key === "status" ? stages : undefined}
          totals={boardTotals}
        />
      ) : view === "cards" ? (
        <LeadDeck key={JSON.stringify(params)} items={rows.map(cardOf)} />
      ) : (
        <ListShell list="leads" columns={cols.columns} filters={headFilters} admin={admin} totals={{ columns: totalCols, results: totals }}>
        <LeadTable
          // Remounted on any change of view, which is what drops the row
          // selection. Every pager link, sort heading and breakdown bar is a
          // client nav into the same tree, so a selection made on page 1 used to
          // survive onto page 2 with every checkbox unticked — and "Disqualify
          // selected" then hit leads the rep could not see. A revalidate after a
          // bulk action leaves `params` alone, so the enrich result line stays.
          key={JSON.stringify(params)}
          compact={view === "compact"}
          footer={pager}
          lushaEnabled={features.lusha()}
          hiddenColumns={cols.hidden}
          order={cols.order}
          widths={cols.widths}
          addField={admin ? <AddFieldTh entity="lead" noun="leads" /> : undefined}
          stageLabels={settings.leadStageLabels}
          reasons={offeredOptions(reasonItems)}
          moveStages={ladderOf(stages).map((key) => ({ value: key, label: stages.find((s) => s.key === key)?.label ?? key }))}
          customColumns={listed.map((f) => ({ key: f.key, label: f.label, ...(sortableField(f) ? { sortKey: customSortKey(f.key) } : {}) }))}
          totals
          // Edited where they sit (Corwin), through the lead page's own saves.
          edit={{
            leadSources: settings.leadSources.map((v) => ({ value: v, label: leadSourceName(v) ?? v })),
            owners: users.map((u) => ({ value: u.id, label: u.name })),
            custom: Object.fromEntries(listed.map((f) => [f.key, cellInputFor(f)])),
          }}
          rows={rows.map(
            ({ lead, contactName, jobTitle, lastContacted, email, contactChannel, companyName, companyLogoUrl, contactAvatarUrl, ownerName, ownerAvatarUrl, dealTitle, testRecord }) => ({
              id: lead.id,
              name: contactName || email || "Unknown",
              contactAvatarUrl,
              companyLogoUrl,
              jobTitle,
              lastContacted,
              email,
              switchboard: contactChannel === "switchboard",
              company: companyName,
              companyId: lead.companyId,
              dealId: lead.qualifiedDealId,
              dealTitle,
              leadSource: leadSourceName(lead.leadSource),
              leadSourceTone: lookOf(looks, "lead_source", lead.leadSource)?.tone ?? null,
              source: lead.source,
              status: lead.status,
              location: lead.location,
              ownerName,
              ownerAvatarUrl: settings.gravatarPhotos ? ownerAvatarUrl : null,
              createdAt: lead.createdAt.toISOString(),
              custom: customText(lead.customFields),
              customHref: customHref(lead.customFields),
              customInput: Object.fromEntries(listed.map((f) => [f.key, customValueInput(f, lead.customFields[f.key])])),
              leadSourceValue: lead.leadSource,
              ownerId: lead.ownerId,
              contactId: lead.contactId,
              testRecord,
            }),
          )}
        />
        </ListShell>
      )}

      {view === "cards" || (rows.length === 0 && total > 0) ? <div className="mt-4">{pager}</div> : null}
    </div>
  );
}
