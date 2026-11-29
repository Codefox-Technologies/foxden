import { columnLabels } from "@/modules/settings/columns";
import { hiddenPages } from "@/modules/settings/pages";
import { getTranslations } from "next-intl/server";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { seesTeam } from "@/modules/auth/sees-team";
import { features } from "@/config/env";
import { businessDateString } from "@/common/business-days";
import { listUsers } from "@/modules/auth/service";
import { personAvatar } from "@/modules/contacts/avatar";
import { BOARD_DEAL_LIMIT, listBoardDeals, type BoardDeal } from "@/modules/deals/repository";
import { boardFaces } from "@/modules/deals/board-faces";
import { FOCI, attentionReasons, focusRules, matchesFocus, ownerLoads, pipelinePulse, summaryOwner } from "@/modules/deals/board-focus";
import { percentOf } from "@/modules/reporting/sales-overview";
import { listContactOptions } from "@/modules/contacts/repository";
import { listDiscoveryLeads } from "@/modules/leads/repository";
import { leadStages, offeredOptions, optionLists } from "@/modules/settings/option-lists";
import { EditOptionList } from "@/components/edit-option-list";
import { stageLabel } from "@/modules/leads/stage-labels";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import { activeCustomFields, relationNames } from "@/modules/custom-fields/service";
import { customSortValue, customValueShown } from "@/modules/custom-fields/values";
import { customFacets, customListQuery } from "@/modules/custom-fields/lists";
import { CustomCell } from "@/components/record/custom-fields";
import { deals } from "@/db/schema";
import { getSettings } from "@/modules/settings/registry";
import { DealAttentionSetting } from "../../card-setting";
import { lostReasonLabel } from "@/modules/deals/lost-reasons";
import { LinkButton, cx, stageHues, warmthBand } from "@/components/ui";
import { RecordCalendar } from "@/components/record-calendar";
import { calendarProps, calendarSetup, fieldValue, recordDay } from "@/modules/calendar/service";
import { CALENDAR_PARAMS } from "@/modules/calendar/days";
import { ListFilterBar } from "@/components/list-filter-bar";
import { SavedViews } from "@/components/saved-views";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { FilterMenu } from "@brand/react/Filter";
import { ResponsiveModal } from "@/components/responsive-modal";
import { hiddenNow } from "../../page-switch";
import { NewDealForm } from "../new/new-deal-form";
import { Board } from "../board";
import { PipelineSummary, type OwnerChip } from "../pipeline-summary";
import { GROUPS, VIEWS, groupValue, type BoardGroup, type SerializedDeal } from "../deal-row";
import { customBoardField, groupable } from "@/modules/boards/columns";
import { SORT_KEYS, type SortKey } from "../sort";
import { ColumnsProvider, ListOptions } from "@/components/list-options";
import { columnFilters } from "@/modules/settings/column-choice";
import { columnSetup } from "@/modules/settings/column-choice";
import { BoardEdit } from "@/components/board-edit";
import { BOARD_FIELDS_PARAM, parseBoardFields } from "@/modules/boards/card-fields";
import { savedColumnChoice } from "@/modules/settings/list-columns";

// The Options menu's Sort (Corwin): the table's own sorts, in its words.
const DEAL_SORT_LABELS: Record<SortKey, string> = {
  company: "Company",
  stage: "Stage",
  value: "Value",
  expectedClose: "Expected close",
  owner: "Owner",
  lastActivity: "Last activity",
  createdAt: "Created",
  updatedAt: "Last updated",
};
import type { DiscoveryInfo } from "../discovery";
import { boardStages } from "@/modules/leads/discovery";
import styles from "../opportunities.module.css";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

export const dynamic = "force-dynamic";
export const metadata = { title: "Opportunities" };

const STATUSES = ["open", "won", "lost"] as const;
const SOURCES = ["website", "outbound", "referral", "import", "manual"] as const;

// The table's columns and the sort each heading's ⋯ offers (sort.ts' keys).
const DEAL_COLUMN_SORTS = { name: "company", stage: "stage", value: "value", expectedClose: "expectedClose", owner: "owner", lastActivity: "lastActivity" };

export default async function DealsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const [t, tc, tl, params, pipelines] = await Promise.all([
    getTranslations("deals"),
    getTranslations("common"),
    getTranslations("leads"),
    searchParams,
    listPipelinesWithStages(db),
  ]);

  const pipelineSlug =
    typeof params.pipeline === "string" && pipelines.some((p) => p.slug === params.pipeline)
      ? params.pipeline
      : pipelines[0]?.slug;
  const activePipeline = pipelines.find((p) => p.slug === pipelineSlug);
  const status = enumParam(params.status, STATUSES);
  // Only honour a stage slug that belongs to the active pipeline (slugs don't
  // carry across pipelines).
  const stageSlug =
    typeof params.stage === "string" && activePipeline?.stages.some((s) => s.slug === params.stage)
      ? params.stage
      : undefined;
  // A user id, or "unassigned" for the open deals nobody owns.
  const owner = textParam(params.owner);
  const source = textParam(params.source);
  const query = textParam(params.q);
  const focus = enumParam(params.focus, FOCI);
  const view = enumParam(params.view, VIEWS, "board");
  // The calendar (Corwin): the opportunities the list shows, on the days of one of their dates.
  const calendar = view === "calendar" ? await calendarSetup(db, "deals", params) : null;
  const builtinGroup = enumParam(params.group, GROUPS, "stage");
  // Referral working queue (PRD §10): partner-introduced deals whose percentage
  // isn't agreed yet. A URL toggle, so it composes with the other filters.
  const unconfirmedReferral = params.unconfirmed === "1";
  const partnerId = textParam(params.partner);

  // Two reads at most. The summary and the owners describe the pipeline as it
  // stands (open deals and the last 30 days of closures); search, channel,
  // status and the referral filters narrow only the list, so a second read
  // runs only when one of them is on.
  // The opportunity's own fields filter the list like any other filter (smoke test).
  const dealFields = await activeCustomFields(db, "deal");
  const custom = customListQuery("deals", dealFields, params, { tiebreak: deals.id });
  const customOn = custom.where.length > 0;
  // The board also groups by the opportunity's own dropdown or yes/no field, as `cf.<key>`.
  const groupFields = dealFields.filter(groupable);
  const groupField = groupFields.find((f) => `cf.${f.key}` === params.group);
  const group: BoardGroup = groupField ? `cf.${groupField.key}` : builtinGroup;
  const narrowing = Boolean(source || status || query || partnerId || unconfirmedReferral || customOn);
  const now = new Date();
  const today = businessDateString(now);
  // The board's first columns are the leads at the stages worked there
  // (Bastian, PROC-14). Search, channel and owner narrow them as they narrow
  // the deals; a stage, a focus, a referral filter or won/lost has no answer
  // for a lead, so they step aside then rather than show the wrong ones.
  const withDiscovery = Boolean(activePipeline) && !stageSlug && !focus && !partnerId && !unconfirmedReferral && (!status || status === "open");
  const [base, narrowed, users, contacts, settings, hidden, discoveryRows, lists, stages, choice, customFilter] = await Promise.all([
    listBoardDeals(db, { pipelineSlug }),
    narrowing
      ? listBoardDeals(db, { pipelineSlug, source, status, query, partnerId, unconfirmedReferral, custom })
      : Promise.resolve(null),
    listUsers(db),
    listContactOptions(db),
    getSettings(db),
    hiddenNow(),
    withDiscovery ? listDiscoveryLeads(db, { brandId: activePipeline!.brandId, source, query }, now) : Promise.resolve(null),
    optionLists(db),
    leadStages(db),
    // Their own columns on the table (Corwin: every list is arranged from its headers).
    savedColumnChoice(db, user.id, "deals"),
    customFacets(db, "deals", dealFields, params),
  ]);
  // The opportunity's own fields are columns too, each sorted in the browser like the rest.
  const setup = columnSetup("deals", settings.hiddenColumns, dealFields, choice, columnLabels("deals", settings), DEAL_COLUMN_SORTS);
  const cols = { ...setup, columns: setup.columns.map((c) => (c.custom ? { ...c, sort: c.key } : c)) };
  // The opportunities' own fields marked "on the list" are facts on each card,
  // as on the Leads, Contacts and Companies lists (Corwin).
  const listedFields = dealFields.filter((f) => f.inList);
  // The board's Card fields (Corwin): any of the opportunity's own fields, once picked; else the ones on the list.
  const pickedFields = parseBoardFields(textParam(params[BOARD_FIELDS_PARAM]));
  const cardCustom = pickedFields ? dealFields.filter((f) => pickedFields.includes(`cf.${f.key}`)) : listedFields;
  // Stuck and moved are the team's day counts (DEAL-10).
  const rules = focusRules(settings);
  const rows = new Map<string, BoardDeal>([...base, ...(narrowed ?? [])].map((d) => [d.id, d]));
  // The table's own-field columns, drawn here only while the table is on screen.
  const columnFields = view === "table" ? cols.listed : [];
  const [faces, names] = await Promise.all([
    boardFaces(db, [...rows.values()]),
    relationNames(db, [...cardCustom, ...columnFields], [...rows.values()].map((d) => d.customFields)),
  ]);
  const people = new Map(users.map((u) => [u.id, u]));
  const weightOf = new Map((activePipeline?.stages ?? []).map((s) => [s.id, s.probability]));
  const rotOf = new Map((activePipeline?.stages ?? []).map((s) => [s.id, s.rottingDays]));
  const hues = stageHues(activePipeline?.stages ?? []);

  const serialize = (d: BoardDeal): SerializedDeal => {
    const row = {
      id: d.id,
      title: d.title,
      valueCentimes: d.valueCentimes?.toString() ?? null,
      currency: d.currency,
      status: d.status,
      stageId: d.stageId,
      stageName: d.stageName,
      stageSlug: d.stageSlug,
      stagePosition: d.stagePosition,
      stageIsWon: d.stageIsWon,
      stageIsLost: d.stageIsLost,
      stageProbability: weightOf.get(d.stageId) ?? null,
      stageRottingDays: rotOf.get(d.stageId) ?? null,
      stageEnteredAt: d.stageEnteredAt.toISOString(),
      // Counted here, not on the card. The card is a client component, drawn
      // on the server and again as the browser hydrates, and a deal whose age
      // crossed a whole day in between would hydrate with a "days in stage"
      // the server never drew (see timeAgo in components/ui.tsx).
      stageAgeDays: Math.max(0, Math.floor((now.getTime() - d.stageEnteredAt.getTime()) / 86_400_000)),
      pipelineId: d.pipelineId,
      pipelineName: d.pipelineName,
      pipelineSlug: d.pipelineSlug,
      brandId: d.brandId,
      brandName: d.brandName,
      contactId: d.contactId,
      contactName: d.contactName,
      contactLanguage: d.contactLanguage,
      contactSource: d.contactSource,
      contactPhoto: faces.photos.get(d.contactId) ?? null,
      companyId: d.companyId,
      companyName: d.companyName,
      companyLogo: d.companyId ? (faces.logos.get(d.companyId) ?? null) : null,
      ownerId: d.ownerId,
      ownerName: d.ownerName,
      ownerPhoto: d.ownerId ? personAvatar(null, people.get(d.ownerId)?.email, settings.gravatarPhotos) : null,
      idleDays: d.idleDays,
      warmthScore: d.warmthScore,
      cold: warmthBand(d.warmthScore, settings.dealWarmthBands) === "cold",
      warm: warmthBand(d.warmthScore, settings.dealWarmthBands) === "warm",
      ageShown: Math.floor((now.getTime() - d.stageEnteredAt.getTime()) / 86_400_000) >= settings.dealStageAgeShownDays,
      lastActivityAt: d.lastActivityAt?.toISOString() ?? null,
      expectedClose: d.expectedClose,
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
      lostReason: lostReasonLabel(d.lostReason, lists.lost_reason),
      lostFrom: faces.lostFrom.get(d.id) ?? null,
      testRecord: d.testRecord,
      custom: cardCustom.flatMap((f) => {
        const value = customValueShown(f, d.customFields[f.key], names);
        return value === null ? [] : [{ key: `cf.${f.key}`, label: f.label, value }];
      }),
      ...(groupField ? { group: groupValue(d.customFields[groupField.key]) } : {}),
      ...(columnFields.length
        ? {
            cells: Object.fromEntries(columnFields.map((f) => [`cf.${f.key}`, <CustomCell key={f.key} field={f} values={d.customFields} recordId={d.id} names={names} />])),
            sorts: Object.fromEntries(columnFields.map((f) => [`cf.${f.key}`, customSortValue(f, d.customFields[f.key], names)])),
          }
        : {}),
    };
    return { ...row, attention: attentionReasons(row, today, rules) };
  };

  const owns = (who: string | undefined) => (d: { ownerId: string | null }) =>
    !who || (who === "unassigned" ? d.ownerId === null : d.ownerId === who);
  const ownedBy = owns(owner);
  const discoveryStage = (slug: string) => stageLabel(settings.leadStageLabels, slug, (k) => tl(`statuses.${k}`));
  // The stages a lead converts from (PROC-02); a drop that cannot convert names the nearest one.
  const convertsAt = stages.filter((s) => s.converts).map((s) => s.key);
  const convertFrom = convertsAt.find((key) => key === STAGE_KEY.meeting_held) ?? convertsAt[convertsAt.length - 1] ?? STAGE_KEY.meeting_held;
  const discovery: DiscoveryInfo | null = discoveryRows && {
    // The stages ticked "Worked on the Opportunities board" (PROC-14), in the strip's order.
    labels: Object.fromEntries(boardStages(stages).map((key) => [key, discoveryStage(key)])),
    convertsAt,
    // Each lead column's ⋯ for an admin: the stage's own menu, as on the Leads board.
    stages: user.role === "admin" ? stages : undefined,
    convertLabel: stageLabel(settings.leadStageLabels, convertFrom, (k) => tl(`statuses.${k}`)),
    reasons: offeredOptions(lists.disqualify_reason),
    leads: discoveryRows.filter(ownedBy).map((l) => {
      // The day "When did it happen?" offers first, as on the lead page: the
      // meeting still waiting for its outcome, else the sat one, else today.
      const offered = l.awaitingOutcomeAt ?? (l.status === STAGE_KEY.meeting_held ? l.meetingAt : null);
      return {
        id: l.id,
        status: l.status,
        contactName: l.contactName,
        contactPhoto: l.contactAvatarUrl,
        companyName: l.companyName,
        companyLogo: l.companyLogoUrl,
        ownerId: l.ownerId,
        ownerName: l.ownerName,
        ownerPhoto: l.ownerId ? personAvatar(null, l.ownerEmail, settings.gravatarPhotos) : null,
        stageAgeDays: Math.max(0, Math.floor((now.getTime() - l.stageEnteredAt.getTime()) / 86_400_000)),
        meetingAt: l.meetingAt?.toISOString() ?? null,
        awaitingOutcomeAt: l.awaitingOutcomeAt?.toISOString() ?? null,
        defaultDay: offered ? businessDateString(offered) : today,
        testRecord: l.testRecord,
      };
    }),
  };
  const pipelineRows = base.map(serialize);
  // The list's own count, over the rows it shows (records are team-wide).
  const listPulse = pipelinePulse(pipelineRows.filter(ownedBy), today, rules);
  // The summary is a report: the team's figures for an admin or a manager, a
  // member's own, as on the Overview (access-model §5c).
  const teamNumbers = seesTeam(user);
  const pulse = pipelinePulse(pipelineRows.filter(owns(summaryOwner(user, owner))), today, rules);
  const commissionPct = settings.expectedCommissionPct;
  const commission = commissionPct === null ? [] : pulse.weighted.map(({ currency, total }) => ({
    currency,
    total: BigInt(percentOf(total.toString(), commissionPct)),
  }));
  // The stage narrows the list in the browser, so the strip over the table can
  // still count every stage; the count beside the filters follows it.
  const listed = (narrowed ? narrowed.map(serialize) : pipelineRows)
    .filter(ownedBy)
    .filter((d) => !focus || matchesFocus(d, focus, today, rules));
  const listedCount = stageSlug ? listed.filter((d) => d.stageSlug === stageSlug).length : listed.length;

  // The board groups, totals and drags the whole result set client-side, so it
  // takes all of it rather than a page — but the set is capped, and a capped
  // set under a header that reads as the whole pipeline is the leads list's
  // 200-rows-under-a-header-saying-312 bug again. So when the cap bites, the
  // header says which slice this is instead of quietly miscounting.
  const capped = base.length >= BOARD_DEAL_LIMIT || (narrowed?.length ?? 0) >= BOARD_DEAL_LIMIT;

  // Every link on the page keeps the rest of the address: a press on an owner
  // or a tile changes that one thing.
  const here = (next: Record<string, string | null | undefined>) => {
    const qs = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (typeof value === "string" && value) qs.set(key, value);
    for (const [key, value] of Object.entries(next)) {
      if (value) qs.set(key, value);
      else qs.delete(key);
    }
    const q = qs.toString();
    return q ? `/deals?${q}` : "/deals";
  };
  const ownerName = owner === "unassigned" ? t("list.card.noOwner") : owner ? (people.get(owner)?.name ?? t("list.someone")) : null;
  const loads = ownerLoads(pipelineRows);
  const chips: OwnerChip[] = loads.map((load) => {
    const key = load.ownerId ?? "unassigned";
    const person = load.ownerId ? people.get(load.ownerId) : undefined;
    return {
      key,
      name: person?.name ?? t("list.card.noOwner"),
      photo: person ? personAvatar(null, person.email, settings.gravatarPhotos) : null,
      open: load.open,
      weighted: load.weighted,
      href: here({ owner: owner === key ? null : key }),
      on: owner === key,
    };
  });
  // Someone picked in the Filter menu with nothing open still gets their chip, pressed.
  if (owner && !chips.some((c) => c.on) && ownerName) {
    const person = owner === "unassigned" ? undefined : people.get(owner);
    chips.push({ key: owner, name: ownerName, photo: person ? personAvatar(null, person.email, settings.gravatarPhotos) : null, open: 0, weighted: [], href: here({ owner: null }), on: true });
  }

  const listFilters = {
    pipeline: pipelineSlug,
    owner,
    source,
    status,
    stage: stageSlug,
    q: query,
    // The referral filters and the focus narrow the list, so they narrow the
    // CSV too: the export follows what the list shows.
    partner: partnerId,
    unconfirmed: unconfirmedReferral && "1",
    focus,
    ...Object.fromEntries(Object.entries(customFilter.values).filter(([, v]) => v)),
  };
  const exportHref = hrefWith("/api/deals/export", listFilters);
  const filtered = Boolean(owner || source || status || stageSlug || query || partnerId || unconfirmedReferral || focus || customOn);
  // Toggle the working queue while KEEPING every other filter, so it composes rather than resets.
  const queueHref = here({ unconfirmed: unconfirmedReferral ? null : "1" });
  const month = new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(new Date(`${today}T12:00:00Z`));
  const subtitleArgs = {
    pipeline: activePipeline?.name ?? "",
    count: listPulse.open.count,
    who: ownerName ?? t("list.summary.wholeTeam"),
  };

  // The board is what scrolls, not the page (opportunities.module.css); the summary is in the head band.
  const board = view === "board";
  const summary = activePipeline ? (
    <PipelineSummary
      pulse={pulse}
      commission={commission}
      commissionPct={settings.expectedCommissionPct}
      month={month}
      focus={focus ?? null}
      // A member's tiles count their own deals, so pressing one lists those.
      focusHref={(next) => here(teamNumbers || !next ? { focus: next } : { focus: next, owner: user.id })}
      owners={teamNumbers ? chips : []}
      team={teamNumbers ? { href: here({ owner: null }), on: !owner, open: loads.reduce((sum, load) => sum + load.open, 0) } : null}
      scope={teamNumbers ? (ownerName ?? t("list.summary.wholeTeam")) : t("list.summary.yourPipeline")}
      movedDays={rules.movedDays}
      rulesEdit={user.role === "admin" ? <DealAttentionSetting rules={rules} bands={settings.dealWarmthBands} warmth={settings.dealWarmthScore} ageShown={settings.dealStageAgeShownDays} /> : undefined}
      rulesNote={t("list.summary.rules", { moved: rules.movedDays, stuck: rules.stuckDays, cold: settings.dealWarmthBands.cold, warm: settings.dealWarmthBands.warm })}
    />
  ) : null;

  // The Filter menu's facets, which each column's heading also filters by (Corwin).
  const facets = [
    {
      name: "focus",
      label: t("list.filters.focus"),
      anyLabel: t("list.filters.anyFocus"),
      options: FOCI.map((f) => ({ value: f, label: t(`list.focus.${f}`, { days: rules.movedDays }) })),
    },
    {
      name: "owner",
      label: t("groups.owner"),
      anyLabel: t("allOwners"),
      // Everyone, as before: a rep who has left can still own deals.
      options: [
        ...users.map((u) => ({ value: u.id, label: u.name, avatar: true })),
        { value: "unassigned", label: t("list.card.noOwner") },
      ],
    },
    {
      name: "stage",
      label: t("groups.stage"),
      anyLabel: t("allStages"),
      options: (activePipeline?.stages ?? []).map((s) => ({ value: s.slug, label: s.name })),
    },
    {
      name: "status",
      label: t("list.filters.status"),
      anyLabel: t("list.filters.anyStatus", { days: settings.closedOnBoardDays }),
      options: STATUSES.map((s) => ({ value: s, label: t(`list.filters.statuses.${s}`) })),
    },
    {
      name: "source",
      label: t("groups.source"),
      anyLabel: t("allSources"),
      options: SOURCES.map((s) => ({ value: s, label: tc(`sources.${s}`) })),
    },
    ...customFilter.facets,
  ];
  const headFilters = columnFilters(facets, { owner: "owner", stage: "stage" });

  return (
    <div className={cx("mx-auto w-full max-w-[1360px] space-y-5", board && styles.boardPage)}>
      {/* The head band (canon 4.1, a collection): the page head on the
          species' wash, the figures under it. */}
      <HeadBand composition="collection">
        <PageHeader
          data-deals-header
          title={t("title")}
          description={activePipeline ? (capped ? t("list.subtitleCapped", { ...subtitleArgs, limit: BOARD_DEAL_LIMIT }) : t("list.subtitle", subtitleArgs)) : undefined}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {pipelines.length > 1 ? (
                <SegmentedLinks
                  label={t("list.pipeline")}
                  value={pipelineSlug ?? ""}
                  // Stage slugs are pipeline-scoped, so a switch drops the stage filter.
                  href={(slug) => here({ pipeline: slug, stage: null })}
                  options={pipelines.map((p) => ({ value: p.slug, label: p.name, title: p.brandName }))}
                />
              ) : null}
              <LinkButton href={exportHref} variant="ghost" className="fx-desktop-only" prefetch={false}>
                {t("exportCsv")}
              </LinkButton>
              <LinkButton href="/deals/import" variant="secondary" className="fx-desktop-only">{t("importCsv")}</LinkButton>
              <LinkButton href="/notes/import?from=deals" variant="ghost" className="fx-desktop-only">{t("importNotes")}</LinkButton>
              {/* The referral working queue is a partners surface on a core page:
                  it filters deals by partner and its count comes from the referral
                  tables. With the module off, or the Partners page hidden from the
                  team, it reads as a queue of nothing (smoke test). */}
              {!hiddenPages(settings.pagesOff, features.enabledModules()).has("partners") ? (
                <LinkButton href={queueHref} variant={unconfirmedReferral ? "primary" : "secondary"} prefetch={false}>
                  {t("referralQueue")}
                </LinkButton>
              ) : null}
              <ResponsiveModal title={t("new.title")} description={t("new.subtitle")} triggerLabel={t("newDeal")} size="lg">
                <NewDealForm
                  defaultOwnerId={user.id}
                  embedded
                  customFields={dealFields}
                  rules={settings.requiredFields}
                  hidden={settings.hiddenFields}
                  currencies={settings.currencies}
                  defaultCurrency={settings.defaultCurrency}
                  pipelines={pipelines.map((p) => ({
                    id: p.id,
                    name: `${p.brandName} · ${p.name}`,
                    stages: p.stages.filter((s) => !s.isWon && !s.isLost).map((s) => ({ id: s.id, name: s.name })),
                  }))}
                  contacts={contacts.map((row) => ({
                    id: row.id,
                    label: `${row.firstName} ${row.lastName}`.trim() + (row.companyName ? `, ${row.companyName}` : ""),
                  }))}
                  users={users.filter((u) => !u.disabledAt && u.kind === "person").map((u) => ({ id: u.id, name: u.name }))}
                />
              </ResponsiveModal>
            </div>
          }
        />
        {/* The scope and the figures (canon 4.1, a collection: at most one strip of figures). */}
        {summary}
      </HeadBand>
      {/* Saved views as tabs above the list (Corwin). */}
      <SavedViews list="deals" />


      <section aria-label={t("list.listLabel")} className={board ? styles.boardList : undefined}>
        {/* One submit for the whole row, the way every other list filters.
            `pipeline`, `partner` and `unconfirmed` ride along as hidden fields:
            they are set from elsewhere (the pipeline switch, the referral
            queue button, a link off a partner), and a bar that rebuilt the
            query without them would drop you out of the view you were in. */}
        <ListFilterBar
          className="mb-3"
          search={{ label: t("searchPlaceholder"), value: query }}
          carry={["group", ...CALENDAR_PARAMS]}
          trailing={
            <>
            <ListOptions
              list="deals"
              columns={cols.columns}
              admin={user.role === "admin"}
              customize="/settings/customize/deals"
              path="/deals"
              modes={VIEWS.map((v) => ({ value: v, label: t(`views.${v}`) }))}
              view={view}
              defaultView="board"
              groups={[...GROUPS.map((g) => ({ key: g, label: t(`groups.${g}`) })), ...groupFields.map((f) => ({ key: `cf.${f.key}`, label: f.label }))]}
              group={group}
              sorts={[...SORT_KEYS.map((key) => ({ key, label: DEAL_SORT_LABELS[key] })), ...cols.listed.map((f) => ({ key: `cf.${f.key}`, label: f.label }))]}
            />
            <SegmentedLinks
              label="View"
              value={view}
              href={(next) => here({ view: next === "board" ? null : next })}
              options={VIEWS.map((v) => ({ value: v, label: t(`views.${v}`) }))}
            />
            </>
          }
          summary={
            filtered ? (
              <>
                {`${t("filteredCount", { count: listedCount })} `}
                <LinkButton href={hrefWith("/deals", { pipeline: pipelineSlug, view: view === "board" ? undefined : view })} variant="ghost" size="xs">
                  {t("clearFilters")}
                </LinkButton>
              </>
            ) : undefined
          }
        >
          <input type="hidden" name="pipeline" value={pipelineSlug ?? ""} />
          {partnerId ? <input type="hidden" name="partner" value={partnerId} /> : null}
          {unconfirmedReferral ? <input type="hidden" name="unconfirmed" value="1" /> : null}
          <FilterMenu
            facets={facets}
            defaultValue={{
              focus: focus ?? "",
              owner: owner ?? "",
              stage: stageSlug ?? "",
              status: status ?? "",
              source: source ?? "",
              ...customFilter.values,
            }}
            submitOnChange
            label={tc("filter")}
            clearLabel={tc("clearFilters")}
          />
        </ListFilterBar>

        {view === "board" ? (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              <span aria-hidden="true">{t("groupBy")}</span>
              <SegmentedLinks
                label={t("groupBy")}
                value={group}
                href={(next) => here({ group: next === "stage" ? null : next })}
                // The built-in four, and the own field it is grouped by now; every own field is in Options → Group by.
                options={[...GROUPS.map((g) => ({ value: g as string, label: t(`groups.${g}`) })), ...(groupField ? [{ value: group, label: groupField.label }] : [])]}
              />
            </span>
            {group === "stage" ? <span className="ml-auto text-xs text-muted-foreground max-sm:hidden">{t("list.board.dragHint")}</span> : null}
            <BoardEdit
              fields={[
                { key: "value", label: t("table.value") },
                { key: "expectedClose", label: t("table.expectedClose") },
                { key: "health", label: "Time in stage and warmth" },
                { key: "contact", label: t("table.contact") },
                ...listedFields.map((f) => ({ key: `cf.${f.key}`, label: f.label })),
                ...dealFields.filter((f) => !f.inList).map((f) => ({ key: `cf.${f.key}`, label: f.label })),
              ]}
              defaultCount={4 + listedFields.length}
            />
          </div>
        ) : null}

        {calendar ? (
          <RecordCalendar
            list="deals"
            {...calendarProps(calendar)}
            capped={capped ? BOARD_DEAL_LIMIT : null}
            chips={listed
              .filter((d) => !stageSlug || d.stageSlug === stageSlug)
              .map((d) => {
                const row = rows.get(d.id)!;
                return {
                  id: d.id,
                  href: `/deals/${d.id}`,
                  title: d.title,
                  day: recordDay(fieldValue(calendar.field, row, row.customFields)) ?? "",
                  face: d.ownerName ? { name: d.ownerName, image: d.ownerPhoto } : null,
                  hue: hues.get(d.stageId) ?? null,
                  movable: true,
                };
              })}
          />
        ) : (
          <ColumnsProvider value={{ list: "deals", columns: cols.columns, filters: headFilters, admin: user.role === "admin", customize: "/settings/customize/deals" }}>
          <Board
            tableColumns={{ hidden: cols.hidden, order: cols.order, widths: cols.widths, custom: columnFields.map((f) => ({ key: `cf.${f.key}`, label: f.label })) }}
            pipelines={pipelines.map((p) => ({
              slug: p.slug,
              name: p.name,
              brandName: p.brandName,
              stages: p.stages.map((s) => ({
                id: s.id,
                name: s.name,
                slug: s.slug,
                position: s.position,
                isWon: s.isWon,
                isLost: s.isLost,
                probability: s.probability,
                color: s.color,
                role: s.role,
                needsCompany: s.needsCompany,
              })),
            }))}
            activePipelineSlug={pipelineSlug ?? ""}
            deals={listed}
            filtered={filtered}
            view={view}
            group={group}
            groupField={groupField ? customBoardField(groupField) : undefined}
            stage={stageSlug ?? null}
            status={status ?? null}
            today={today}
            winBackHref={hidden.has("winback") ? null : "/deals/win-back"}
            admin={user.role === "admin"}
            discovery={discovery}
            closedDays={settings.closedOnBoardDays}
            lostReasons={offeredOptions(lists.lost_reason)}
            editLostReasons={user.role === "admin" ? <EditOptionList list="lost_reason" title={t("lostReasons")} items={lists.lost_reason} /> : undefined}
            owners={users.filter((u) => !u.disabledAt && u.kind === "person").map((u) => ({ value: u.id, label: u.name }))}
          />
          </ColumnsProvider>
        )}
      </section>
    </div>
  );
}

