import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache, type ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import {
  ArrowLeft,
  ArrowUpRight,
  Banknote,
  CalendarCheck,
  CalendarClock,
  CalendarX,
  GitMerge,
  Globe,
  Kanban,
  ListChecks,
  Mail,
  MapPin,
  NotebookPen,
  Pencil,
  Phone,
  PhoneCall,
  Plus,
  Trophy,
  Users,
} from "lucide-react";
import { db } from "@/db/client";
import { env, features } from "@/config/env";
import { CAPE_DIAL_WINDOW, capeDialHref } from "@/modules/calls/cape-dial";
import { requireUser } from "@/lib/session";
import { domainOf, externalHref } from "@/lib/utils";
import { pageParam } from "@/lib/pager";
import { toTaskItems } from "@/lib/task-items";
import { enumParam, hrefWith } from "@codefox/shared/list/params.ts";
import { businessDateString } from "@/common/business-days";
import { formatCentimes, sumByCurrency } from "@/common/money";
import { normalizePhone } from "@/common/normalize";
import { stageLabel } from "@/modules/leads/stage-labels";
import { humanizeOption, lookOf } from "@/modules/leads/constants";
import { listPicklists, picklistLooks } from "@/modules/settings/picklists";
import { EditCompanySizes } from "@/components/edit-picklist";
import { ACTIVITY_GROUPS, touchGroup } from "@/modules/leads/detail-summary";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { getSettings } from "@/modules/settings/registry";
import { fieldShown } from "@/modules/data-model/hidden-fields";
import { dealsForCompany, getCompanyDetail, type CompanyPersonRef } from "@/modules/companies/repository";
import { companyPeopleForView } from "@/modules/companies/people";
import { timelineFor } from "@/modules/activities/service";
import { tasksForSubject } from "@/modules/tasks/service";
import { getAttributionOptions } from "@/modules/partners/repository";
import { listUsers } from "@/modules/auth/service";
import { companyLogo } from "@/modules/brand-kit/logo";
import { personAvatar } from "@/modules/contacts/avatar";
import { companySteps } from "@/modules/milestones/service";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import type { BrandKit } from "@/modules/brand-kit/types";
import { Badge, Pager, formatDate, leadStatusTone, timeAgo } from "@/components/ui";
import { FluidBarList, FluidStackBar } from "@brand/react/FluidCharts";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { CompanyMark } from "@/components/company-mark";
import { Popup } from "@/components/popup";
import { Composer } from "@/components/composer";
import { EnrichButton } from "@/components/enrich-button";
import { TestBadge } from "@/components/test-record";
import { SalesCycleCard } from "@/components/sales-cycle";
import { RecordActivity } from "@/components/record/activity";
import { RecordCommitments } from "@/components/record/commitments";
import { RecordMenu } from "@/components/record/record-menu";
import { OwnerPicker } from "@/components/record/owner-picker";
import { ReferralPartner } from "@/components/record/referral-partner";
import { ContactChips, Fact, Facts, MetricStrip, RecordCard, RecordColumns, RecordHeader, Unset } from "@/components/record/parts";
import { FieldsCard } from "@/components/record/custom-fields";
import { recordColumn } from "@/components/record/layout";
import { LayoutEditing } from "@/components/record/layout-editor";
import { layoutFor } from "@/modules/settings/record-cards";
import { ownRecordLayout } from "@/modules/settings/record-layout";
import { EditLayoutButton } from "@/components/record/edit-layout-button";
import { EmptyState } from "@brand/react/feedback";
import { Avatar, Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { MenuItem } from "@brand/react/Popover";
import { assignCompanyOwnerAction, enrichCompanyAction, patchCompanyFieldAction } from "../actions";
import { NewDealForm } from "../../deals/new/new-deal-form";
import { NewLeadForm } from "../../leads/new-lead-form";
import { EditCompanyForm } from "./edit-company-form";
import { BrandKitCard } from "./brand-kit-card";
import { SitesPanel } from "./sites-panel";
import { ModalRecord } from "@/components/modal";
import { companyProfile, documentsCard } from "@/modules/client-record/documents";
import { listDecisions } from "@/modules/client-record/decisions";
import { DocumentsCard } from "@/components/client-record/documents-card";
import { ClientSpaceCard } from "@/components/client-record/client-space-card";
import { clientSpaceUrl } from "@/modules/library/pair";
import { DecisionsCard } from "@/components/client-record/decisions-card";
import { ProfileCard } from "@/components/client-record/profile-card";
import { decisionItems, documentItems, namesOf, pickerOptions } from "@/components/client-record/data";
import { EditOptionList } from "@/components/edit-option-list";
import { optionList } from "@/modules/settings/option-lists";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";

// Cached per request so the tab title and the page body share one query —
// every detail page in the app titled its tab "Fennec" (or, here, "Company"),
// which is no help with five of them open.
const companyDetail = cache((id: string) => getCompanyDetail(db, id));

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const detail = await companyDetail(id);
  return { title: detail?.company.name ?? "Company" };
}

const PEOPLE_PAGE_SIZE = 25;
// The activity reads a page at a time, as on the lead and opportunity pages: a
// full page probably has more behind it, and "Show earlier" reads one deeper.
const ACTIVITY_PAGE_SIZE = 200;
/** Entries shown before the fold. The rest are one click away. */
const ACTIVITY_HEAD = 20;

const PEOPLE_KINDS = ["leads", "contacts"] as const;
/** The status mix is drawn once there are more leads than the list shows at a
 *  glance; below that each row's own badge already says it. */
const MIX_AFTER = 6;

/**
 * A company, in the lead's and the opportunity's layout (components/record):
 * who it is on the header card, the account in five numbers, then what is next,
 * its opportunities, its people and its sales cycle, with its facts in the side
 * column and everything that happened at it under the work.
 */
export default async function CompanyDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  const peopleKind = enumParam(sp.people, PEOPLE_KINDS);
  const peoplePage = pageParam(sp.ppl);
  const activityPages = pageParam(sp.act);
  const activityLimit = ACTIVITY_PAGE_SIZE * activityPages;
  const activityFilter = enumParam(sp.activity, ACTIVITY_GROUPS) ?? null;
  const documentsOn = features.module("documents");
  const actor = { userId: user.id, role: user.role };
  const [t, tc, tl, tr, td, locale, detail, users, settings, deals, timeline, tasks, milestones, pipelines, looks, leadFields, dealFields, profile, documentRows, decisionRows, kindItems, topicItems] = await Promise.all([
    getTranslations("companies.detail"),
    getTranslations("common"),
    getTranslations("leads"),
    getTranslations("record"),
    getTranslations("deals"),
    getLocale(),
    companyDetail(id),
    listUsers(db),
    getSettings(db),
    dealsForCompany(db, id),
    // The company's own activities, every contact's and every deal's.
    timelineFor(db, { companyId: id }, activityLimit),
    // The same reach: its own tasks, its people's and its opportunities'.
    tasksForSubject(db, { companyId: id }),
    companySteps(db, id),
    listPipelinesWithStages(db),
    picklistLooks(db),
    // The two create forms on this page ask for their records' own fields (Corwin).
    activeCustomFields(db, "lead"),
    activeCustomFields(db, "deal"),
    documentsOn ? companyProfile(db, actor, id) : Promise.resolve(null),
    documentsOn ? documentsCard(db, actor, { companyId: id }) : Promise.resolve([]),
    documentsOn ? listDecisions(db, { companyId: id, includeSuperseded: true }) : Promise.resolve({ rows: [], total: 0 } as Awaited<ReturnType<typeof listDecisions>>),
    // The kinds and topics, as the instance orders and names them, edited beside their pickers.
    documentsOn ? optionList(db, "document_kind") : Promise.resolve([]),
    documentsOn ? optionList(db, "decision_topic") : Promise.resolve([]),
  ]);
  if (!detail) notFound();
  const { company } = detail;
  const partners = features.module("partners");
  const attribution = partners
    ? await getAttributionOptions(db, { partnerId: company.partnerId, forCompanyId: company.id })
    : null;
  const admin = user.role === "admin";
  const now = new Date();
  const notSet = <Unset>{tl("detail.notSet")}</Unset>;

  const websiteHref = externalHref(company.website);
  const liHref = externalHref(company.linkedinUrl);
  const sizeName = company.companySize
    ? (lookOf(looks, "company_size", company.companySize)?.label ??
      tl.has(`new.companySizeOptions.${company.companySize}`)
      ? tl(`new.companySizeOptions.${company.companySize}`)
      : humanizeOption(company.companySize))
    : null;
  const owners = users.filter((u) => u.kind === "person" || u.id === company.accountOwnerId).map((u) => ({ id: u.id, name: u.name }));
  const sizeBands = admin
    ? (await listPicklists(db, "company_size"))[0]!.options.map((o) => ({
        value: o.value,
        label: o.label,
        tone: o.tone ?? ("neutral" as const),
        archived: o.archived,
        isDefault: o.isDefault,
        text: o.minHeadcount === null ? null : String(o.minHeadcount),
      }))
    : null;
  const ownerEmail = users.find((u) => u.id === company.accountOwnerId)?.email;
  const label = (status: string) => stageLabel(settings.leadStageLabels, status, (key) => tl(`statuses.${key}`));

  // The built-in fields an admin hid on Settings → Customize (Corwin).
  const shown = (key: string) => fieldShown(settings.hiddenFields, "company", key);
  // One form: the header's Edit, the About card's pencil and the empty channels open it.
  const editForm = (
    <EditCompanyForm
      companyId={company.id}
      hidden={settings.hiddenFields}
      rules={settings.requiredFields}
      companySizes={settings.companySizes}
      looks={looks}
      defaults={{
        name: company.name,
        website: company.website ?? "",
        phone: company.phone ?? "",
        notes: company.notes ?? "",
        linkedinUrl: company.linkedinUrl ?? "",
        vertical: company.vertical ?? "",
        companySize: company.companySize ?? "",
        location: company.location ?? "",
        accountOwnerId: company.accountOwnerId ?? "",
        primaryContactId: company.primaryContactId ?? "",
        decisionMakerId: company.decisionMakerId ?? "",
      }}
      owners={owners}
      contacts={detail.relatedContacts.map((c) => ({ id: c.contactId, name: c.personName }))}
    />
  );

  // A note, a meeting or a call about the company itself, from the header and from Activity.
  const logActivity = (size: "default" | "sm") => (
    <Popup size={size} icon={<NotebookPen className={size === "sm" ? "size-3.5" : "size-4"} aria-hidden />} label={td("page.logActivity")} title={td("page.logActivity")} description={t("logActivityHint")}>
      <Composer companyId={company.id} dialog />
    </Popup>
  );

  // The account in five numbers. Money is summed PER CURRENCY and the largest
  // shown, with how many others there are: adding AED into USD is the mistake
  // the reports made.
  const openDeals = deals.filter((d) => d.status === "open");
  const wonDeals = deals.filter((d) => d.status === "won");
  const lostCount = deals.filter((d) => d.status === "lost").length;
  const openTotals = sumByCurrency(openDeals);
  const wonTotals = sumByCurrency(wonDeals);
  const moneyOf = (totals: typeof openTotals, count: number) =>
    totals[0] ? formatCentimes(totals[0].total, totals[0].currency) : count ? tl("detail.notSet") : t("tiles.none");
  const otherCurrencies = (totals: typeof openTotals) => (totals.length > 1 ? t("otherCurrencies", { count: totals.length - 1 }) : null);
  // The newest call, email or meeting with anybody here that has happened, from the page of activity read.
  const lastTouch = timeline.find((item) => touchGroup(item, now));
  const openTasks = tasks.filter((task) => !task.completedAt);
  const overdueTasks = openTasks.filter((task) => task.dueAt && task.dueAt < now).length;
  const leadCount = detail.relatedLeads.length;
  const contactCount = detail.people.filter((person) => person.isContact).length;

  // The account's people. The repository groups identities before filtering
  // and paging, so one person cannot be split across pages or lose their lead
  // status in the Contact view; both lists come back whole, so the counts are
  // the real ones and only the rendering is paged.
  const shownRows = companyPeopleForView(detail.people, peopleKind);
  const pagedRows = shownRows.slice((peoplePage - 1) * PEOPLE_PAGE_SIZE, peoplePage * PEOPLE_PAGE_SIZE);
  const callable = features.cloudtalk();
  // A person's row dials as their own page does (review F6 I-3): Cape's hand-off once "Call with Cape" is on.
  const capeOrigin = features.capeDial() ? env().CAPE_ORIGIN ?? null : null;
  // Where this account's leads are, as one strip rather than a column of badges
  // to count by eye. The leads list searches company name as well as person,
  // so the drill-down lands on this account's leads in that status.
  const statusCounts = new Map<string, number>();
  for (const lead of detail.relatedLeads) statusCounts.set(lead.status, (statusCounts.get(lead.status) ?? 0) + 1);
  const statusRows = [...statusCounts].map(([status, value]) => ({
    label: label(status),
    value,
    href: hrefWith("/leads", { status, q: company.name }),
  }));

  // Open first, the soonest close first; then the won and lost, the latest first.
  const today = businessDateString();
  const closedAt = (deal: (typeof deals)[number]) => deal.wonAt ?? deal.lostAt;
  const dealRows = [...deals].sort((a, b) => {
    if ((a.status === "open") !== (b.status === "open")) return a.status === "open" ? -1 : 1;
    if (a.status === "open") {
      const [x, y] = [a.expectedClose ?? "~", b.expectedClose ?? "~"];
      return x < y ? -1 : x > y ? 1 : 0;
    }
    return (closedAt(b)?.getTime() ?? 0) - (closedAt(a)?.getTime() ?? 0);
  });

  /** This page with some of its state changed; the rest of it kept. */
  const base = `/companies/${company.id}`;
  const keep = {
    people: peopleKind,
    ppl: peoplePage > 1 ? String(peoplePage) : undefined,
    act: activityPages > 1 ? String(activityPages) : undefined,
    activity: activityFilter ?? undefined,
  };
  // `ppl` is dropped: a different slice of people has a different page 1.
  const peopleHref = (kind: (typeof PEOPLE_KINDS)[number] | "all") =>
    hrefWith(base, { ...keep, people: kind === "all" ? undefined : kind, ppl: undefined });
  const activityHref = (group: string) => hrefWith(base, { ...keep, activity: group === "all" ? undefined : group });
  const moreHref = hrefWith(base, { ...keep, act: String(activityPages + 1) });

  const chips =
    company.phone || liHref || !websiteHref || features.lusha() ? (
      <>
        {company.phone || liHref ? (
          <ContactChips
            email={null}
            numbers={[{ field: "hqPhone", icon: Phone, label: t("phone"), value: company.phone, e164: null }]}
            linkedin={liHref ? { href: liHref, label: t("linkedin") } : null}
            callMode="off"
          />
        ) : null}
        {!websiteHref && !company.phone && !liHref ? (
          <Popup variant="link" label={t("addChannels")} title={t("editTitle")} description={t("editHint")} dialogSize="lg">
            {editForm}
          </Popup>
        ) : null}
        {features.lusha() ? <EnrichButton action={enrichCompanyAction.bind(null, company.id)} /> : null}
      </>
    ) : undefined;

  const face = <CompanyMark name={company.name} image={companyLogo(company.brandKit)} size="md" />;
  // The person's own layout of the page, else the team's (Corwin).
  const layout = layoutFor(settings.recordLayout, await ownRecordLayout(db, user.id), "company");
  // "Edit layout" on the page (Corwin): this page in edit mode, for the person or, by an admin, the team.
  const editing = sp.customise === "1";
  return (
    <ModalRecord face={face} name={company.name}>
    <div className="mx-auto w-full max-w-[1360px] space-y-6">
      <HeadBand composition="record">
        <Link href="/companies" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-accent-700">
          <ArrowLeft size={14} aria-hidden />
          {t("breadcrumb")}
        </Link>

        <RecordHeader
          kind="company"
          face={face}
          title={company.name}
          favourite={company.id}
          // A flagged company takes everything under it out of the numbers, so the
          // badge says so here and on each of its leads and opportunities.
          badges={company.isTest ? <TestBadge /> : null}
          subtitle={
            <>
              {company.vertical && shown("vertical") ? <span className="capitalize">{company.vertical}</span> : null}
              {websiteHref ? (
                <a href={websiteHref} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-foreground hover:text-accent-700">
                  <Globe size={13} aria-hidden />
                  {domainOf(company.website!)}
                </a>
              ) : null}
              {websiteHref && company.websiteSource === "email_domain" ? (
                <span title={t("websiteFromEmailHint")} className="text-xs text-muted-foreground">{t("websiteFromEmail")}</span>
              ) : null}
              {company.location && shown("location") ? (
                <span className="inline-flex items-center gap-1">
                  <MapPin size={13} aria-hidden />
                  {company.location}
                </span>
              ) : null}
              {sizeName && shown("companySize") ? (
                <span className="inline-flex items-center gap-1">
                  <Users size={13} aria-hidden />
                  {sizeName}
                </span>
              ) : null}
            </>
          }
          actions={
            <>
              {logActivity("default")}
              <Popup size="default" label={tc("edit")} title={t("editTitle")} description={t("editHint")} dialogSize="lg">
                {editForm}
              </Popup>
              {/* Merging and aliases live in Settings, an admin's page. */}
              <EditLayoutButton href={`/companies/${company.id}`} editing={editing} />
              <RecordMenu kind="company" id={company.id} admin={admin} isTest={company.isTest} flaggedCompany={null} canDelete={admin}>
                {admin ? (
                  <MenuItem asChild>
                    <Link href="/settings/company-matching">
                      <GitMerge size={15} aria-hidden />
                      {t("matching")}
                    </Link>
                  </MenuItem>
                ) : null}
              </RecordMenu>
            </>
          }
          facts={
            <>
              <OwnerPicker
                assign={assignCompanyOwnerAction.bind(null, company.id)}
                owner={
                  company.accountOwnerId && detail.accountOwnerName
                    ? { id: company.accountOwnerId, name: detail.accountOwnerName, image: personAvatar(null, ownerEmail, settings.gravatarPhotos) }
                    : null
                }
                people={owners}
                label={t("fields.accountOwner")}
                unassigned={tl("unassigned")}
              />
              <span>{t("addedAgo", { ago: timeAgo(company.createdAt, locale) })}</span>
            </>
          }
          chips={chips}
        />
      </HeadBand>

      <MetricStrip
        label={tr("glance")}
        metrics={[
          {
            key: "open",
            icon: Banknote,
            label: t("tiles.openPipeline"),
            value: moneyOf(openTotals, openDeals.length),
            hint: [t("tiles.openCount", { count: openDeals.length }), otherCurrencies(openTotals)].filter(Boolean).join(" · "),
            href: "#opportunities",
          },
          {
            key: "won",
            icon: Trophy,
            label: t("tiles.won"),
            value: moneyOf(wonTotals, wonDeals.length),
            hint: [t("tiles.wonHint", { won: wonDeals.length, lost: lostCount }), otherCurrencies(wonTotals)].filter(Boolean).join(" · "),
            href: "#opportunities",
          },
          {
            key: "people",
            icon: Users,
            label: t("tiles.people"),
            value: detail.people.length,
            hint: t("peopleCounts", { leadCount, contacts: contactCount }),
            href: "#people",
          },
          {
            key: "lastContact",
            icon: PhoneCall,
            label: tl("detail.tiles.lastContact"),
            value: lastTouch ? timeAgo(lastTouch.occurredAt, locale) : tl("table.never"),
            hint: lastTouch ? formatDate(lastTouch.occurredAt, locale) : null,
            href: "#activity",
          },
          {
            key: "openTasks",
            icon: ListChecks,
            label: tl("detail.tiles.openTasks"),
            value: openTasks.length,
            hint: overdueTasks ? tl("detail.tiles.overdue", { count: overdueTasks }) : null,
            href: "#next-steps",
          },
        ]}
      />

      <LayoutEditing editing={editing} object="company" layout={layout} admin={user.role === "admin"} own={layout.own}>
      <RecordColumns
        work={
          recordColumn(layout, "work", {
            // The client's business in one living document, first.
            // Drawn only for a company that has one (the risk review).
            profile: documentsOn && profile ? <ProfileCard companyId={company.id} profile={profile} /> : null,

            // Its tasks span its people and opportunities, so each says whose it is.
            commitments: <RecordCommitments
              tasks={toTaskItems(tasks, locale).map((item, i) => {
                const task = tasks[i]!;
                return {
                  ...item,
                  about: task.dealId
                    ? { href: `/deals/${task.dealId}`, label: task.dealTitle ?? t("deals") }
                    : task.contactId
                      ? { href: `/contacts/${task.contactId}`, label: task.contactName ?? t("relatedTitle") }
                      : null,
                };
              })}
              subject={{ companyId: company.id }}
              attention={[]}
              call={null}
              email={null}
            />,

            opportunities: <RecordCard
              id="opportunities"
              title={t("deals")}
              head={
                <>
                  {deals.length > 6 ? (
                    <Link href={hrefWith("/deals", { q: company.name })} className="inline-flex items-center gap-1 text-xs font-medium text-accent-700">
                      {t("allDeals", { count: deals.length })}
                      <ArrowUpRight size={14} aria-hidden />
                    </Link>
                  ) : null}
                  {/* An opportunity is with a person, so it waits for the first one here. */}
                  {detail.people.length > 0 ? (
                    <Popup icon={<Plus className="size-3.5" aria-hidden />} label={td("new.title")} title={td("new.title")} description={t("newDealHint")} dialogSize="lg">
                      <NewDealForm
                        defaultOwnerId={user.id}
                        embedded
                        customFields={dealFields}
                        rules={settings.requiredFields}
                        hidden={settings.hiddenFields}
                        currencies={settings.currencies}
                        defaultCurrency={settings.defaultCurrency}
                        defaultContactId={detail.people.length === 1 ? detail.people[0]!.contactId : undefined}
                        pipelines={pipelines.map((pipeline) => ({
                          id: pipeline.id,
                          name: `${pipeline.brandName} · ${pipeline.name}`,
                          stages: pipeline.stages.filter((stage) => !stage.isWon && !stage.isLost).map((stage) => ({ id: stage.id, name: stage.name })),
                        }))}
                        contacts={detail.people.map((person) => ({ id: person.contactId, label: person.name }))}
                        users={users.filter((u) => u.kind === "person")}
                      />
                    </Popup>
                  ) : null}
                </>
              }
            >
              {deals.length === 0 ? (
                <p className="px-5 py-4 text-sm text-muted-foreground">{t("dealsEmpty")}</p>
              ) : (
                <>
                  {/* Counts are currency-free, so the split is honest where summed money would not be. */}
                  {deals.length > 1 ? (
                    <div className="border-b border-border/60 px-5 py-4">
                      <FluidStackBar
                        height="sm"
                        parts={[
                          { key: "open", label: tc("open"), value: openDeals.length, tone: "accent" },
                          { key: "won", label: tc("won"), value: wonDeals.length, tone: "success" },
                          { key: "lost", label: tc("lost"), value: lostCount, tone: "danger" },
                        ]}
                      />
                    </div>
                  ) : null}
                  {/* Drawn as the contact page draws its opportunities, plus where each closes. */}
                  <ul className="max-h-[440px] divide-y divide-border/60 overflow-y-auto overscroll-contain">
                    {dealRows.map((deal) => {
                      const passed = deal.status === "open" && deal.expectedClose !== null && deal.expectedClose < today;
                      const ended = closedAt(deal);
                      const Closed = deal.status === "won" ? CalendarCheck : CalendarX;
                      return (
                        <li key={deal.id}>
                          <Link href={`/deals/${deal.id}`} className={`${ROW_LINK} flex-wrap`}>
                            {/* On a phone the value and status drop under the title. */}
                            <div className="min-w-0 flex-1 basis-60">
                              <p className="truncate text-sm font-medium">{deal.title}</p>
                              <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                                <span className="inline-flex items-center gap-1">
                                  <Kanban size={12} aria-hidden />
                                  {deal.stageName ?? "—"}
                                </span>
                                {deal.status === "open" ? (
                                  <span className={passed ? "inline-flex items-center gap-1 font-medium text-danger-700" : "inline-flex items-center gap-1"}>
                                    <CalendarClock size={12} aria-hidden />
                                    {deal.expectedClose
                                      ? t(passed ? "dealClosePassed" : "dealCloses", { date: formatDate(deal.expectedClose, locale) })
                                      : t("dealNoClose")}
                                  </span>
                                ) : ended ? (
                                  <span className="inline-flex items-center gap-1">
                                    <Closed size={12} aria-hidden />
                                    {formatDate(ended, locale)}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                            <span className="flex shrink-0 items-center gap-3">
                              {deal.valueCentimes !== null ? (
                                <span className="text-sm font-semibold tabular-nums">{formatCentimes(deal.valueCentimes, deal.currency)}</span>
                              ) : null}
                              <Badge tone={deal.status === "won" ? "good" : deal.status === "lost" ? "serious" : "accent"}>{tc(deal.status)}</Badge>
                              <ArrowUpRight size={14} className="text-accent-700" aria-hidden />
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </RecordCard>,

            people: <RecordCard
              id="people"
              title={t("relatedTitle")}
              head={
                <>
                  {detail.people.length > 0 ? (
                    <span className="text-xs tabular-nums text-muted-foreground">{t("peopleCounts", { leadCount, contacts: contactCount })}</span>
                  ) : null}
                  {/* People start as leads (CLAUDE.md), so a new one here is a lead at this company. */}
                  <Popup icon={<Plus className="size-3.5" aria-hidden />} label={t("addPerson")} title={t("addPerson")} description={t("addPersonHint", { company: company.name })} dialogSize="lg">
                    <NewLeadForm hidden={settings.hiddenFields} rules={settings.requiredFields} leadSources={settings.leadSources} companySizes={settings.companySizes} looks={looks} defaultCompany={company.name} next={base} customFields={leadFields} />
                  </Popup>
                </>
              }
            >
              {/* The filter opens the card's body, as Activity's does. */}
              {detail.people.length > 0 ? (
                <div className="px-5 pt-4 pb-1">
                  <SegmentedLinks
                    label={t("peopleFilterLabel")}
                    className="w-fit"
                    value={peopleKind ?? "all"}
                    href={peopleHref}
                    options={[
                      { value: "all", label: tc("all") },
                      { value: "leads", label: t("recordType.lead") },
                      { value: "contacts", label: t("recordType.contact") },
                    ]}
                  />
                </div>
              ) : null}
              {statusRows.length > 1 && leadCount > MIX_AFTER ? (
                <div className="border-b border-border/60 px-5 py-4">
                  <h3 className="mb-3 text-xs font-medium text-muted-foreground">{t("statusMix")}</h3>
                  <FluidBarList rows={statusRows} share limit={6} />
                </div>
              ) : null}
              {detail.people.length === 0 ? (
                <p className="px-5 py-4 text-sm text-muted-foreground">{t("relatedEmpty")}</p>
              ) : shownRows.length === 0 ? (
                <div className="px-5 py-4">
                  <EmptyState
                    bare
                    filtered
                    headingLevel={3}
                    title={t("peopleNoneOfKind")}
                    action={
                      <Link href={peopleHref("all")} className="text-xs font-medium text-accent-700 hover:underline">
                        {t("peopleShowAll")}
                      </Link>
                    }
                  />
                </div>
              ) : pagedRows.length === 0 ? (
                // People exist and this page has none of them: `?ppl=` past the end.
                <div className="px-5 py-4">
                  <EmptyState
                    bare
                    filtered
                    headingLevel={3}
                    title={t("peoplePagePastEnd")}
                    action={
                      <Link href={peopleHref(peopleKind ?? "all")} className="text-xs font-medium text-accent-700 hover:underline">
                        {t("peopleBackToStart")}
                      </Link>
                    }
                  />
                </div>
              ) : (
                // A container, so the row gives up the owner's name and then the
                // channels as the card narrows, never the person's own name.
                <ul className="@container max-h-[520px] divide-y divide-border/60 overflow-y-auto overscroll-contain">
                  {pagedRows.map((person) => {
                    const role =
                      person.contactId === detail.decisionMaker?.id ? "decision" : person.contactId === detail.primaryContact?.id ? "primary" : null;
                    const e164 = person.doNotCall ? null : normalizePhone(person.phone);
                    const linkedin = externalHref(person.linkedinUrl);
                    return (
                      <li key={person.contactId} className="row-host flex items-center gap-3 px-5 py-3 transition-colors hover:bg-[var(--fx-hover,var(--fx-accent-soft))]">
                        <Avatar name={person.name} image={personAvatar(person.avatarUrl, person.email)} hue={personHue(person.contactId)} person={person.contactId} size="md" />
                        {/* Two lines tall whatever it holds, so every row is one
                            height, and a name with no job title sits centred. */}
                        <div className="flex min-h-11 min-w-0 flex-1 flex-col justify-center">
                          <div className="flex min-w-0 items-center gap-2">
                            <Link
                              href={person.isContact ? `/contacts/${person.contactId}` : `/leads/${person.lead!.leadId}`}
                              className="row-link truncate text-sm font-semibold hover:text-accent-700"
                            >
                              {person.name}
                            </Link>
                            {role ? (
                              <Badge tone={role === "decision" ? "accent" : "outline"}>{t(role === "decision" ? "decisionBadge" : "primaryBadge")}</Badge>
                            ) : null}
                          </div>
                          {person.jobTitle ? (
                            <p className="truncate text-xs text-muted-foreground" title={person.jobTitle}>
                              {person.jobTitle}
                            </p>
                          ) : null}
                        </div>
                        {/* One slot per channel, so the icons line up down the list. */}
                        <span className="hidden shrink-0 grid-cols-[repeat(3,1.75rem)] text-muted-foreground @lg:grid">
                          {person.email ? (
                            <a href={`mailto:${person.email}`} title={person.email} aria-label={person.email} className={CHANNEL}>
                              <Mail size={14} aria-hidden />
                            </a>
                          ) : (
                            <span />
                          )}
                          {/* ponytail: a dialler link, not the API ring; that is the person's own page's Call. */}
                          {e164 && capeOrigin ? (
                            <a href={capeDialHref({ capeOrigin, e164, contactId: person.contactId, doNotCall: false }) ?? undefined} target={CAPE_DIAL_WINDOW} rel="noopener" title={person.phone ?? e164} aria-label={person.phone ?? e164} className={CHANNEL}>
                              <Phone size={14} aria-hidden />
                            </a>
                          ) : e164 ? (
                            <a href={`${callable ? "ct+tel" : "tel"}:${e164}`} title={person.phone ?? e164} aria-label={person.phone ?? e164} className={CHANNEL}>
                              <Phone size={14} aria-hidden />
                            </a>
                          ) : (
                            <span />
                          )}
                          {linkedin ? (
                            <a href={linkedin} target="_blank" rel="noreferrer" title={t("linkedin")} aria-label={`${person.name}, ${t("linkedin")}`} className={CHANNEL}>
                              <span aria-hidden className="text-[11px] font-bold">in</span>
                            </a>
                          ) : (
                            <span />
                          )}
                        </span>
                        {/* Their lead's owner: by name on a wide card, by face on a narrower one. */}
                        <span className="hidden w-32 shrink-0 text-xs text-muted-foreground @2xl:block">
                          {person.lead ? (
                            person.lead.ownerName ? (
                              <Person name={person.lead.ownerName} size="xs">
                                <span className="truncate">{person.lead.ownerName}</span>
                              </Person>
                            ) : (
                              tl("unassigned")
                            )
                          ) : null}
                        </span>
                        <span className="hidden w-6 shrink-0 items-center @md:flex @2xl:hidden">
                          {person.lead?.ownerName ? <Avatar name={person.lead.ownerName} size="xs" label={person.lead.ownerName} /> : null}
                        </span>
                        {/* Where they stand: their lead's stage, else that they are a contact. */}
                        <span className="flex w-32 shrink-0 flex-col items-end gap-1">
                          {person.lead ? (
                            person.isContact ? (
                              // The row opens the contact; their lead is one more click.
                              <Link href={`/leads/${person.lead.leadId}`} aria-label={t("openLead", { name: person.name })} className="group">
                                <Badge tone={leadStatusTone(person.lead.status)} className="group-hover:underline group-focus-visible:underline">
                                  {label(person.lead.status)}
                                </Badge>
                              </Link>
                            ) : (
                              <Badge tone={leadStatusTone(person.lead.status)}>{label(person.lead.status)}</Badge>
                            )
                          ) : (
                            <Badge tone="neutral">{t("recordType.contact")}</Badge>
                          )}
                          {person.otherLeadCount > 0 ? (
                            <Link href={hrefWith("/leads", { q: person.name })} className="text-xs text-muted-foreground hover:underline focus-visible:underline">
                              {t("otherLeads", { count: person.otherLeadCount })}
                            </Link>
                          ) : null}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
              {shownRows.length > PEOPLE_PAGE_SIZE ? (
                <div className="border-t border-border/60 px-5 py-3">
                  <Pager path={base} param="ppl" page={peoplePage} pageSize={PEOPLE_PAGE_SIZE} total={shownRows.length} shown={pagedRows.length} />
                </div>
              ) : null}
            </RecordCard>,

            salesCycle: <SalesCycleCard rows={milestones} isAdmin={admin} path={base} />,

            // Its own documents and every one of its opportunities';
            // with client documents in Library, its client space there and what stays here (phase 2).
            documents: !documentsOn ? null : settings.clientDocumentsIn === "library" ? (
              <ClientSpaceCard
                spaceUrl={clientSpaceUrl(company.id)}
                items={documentItems(documentRows.filter((d) => d.id !== profile?.documentId), namesOf(kindItems))}
              />
            ) : (
              <DocumentsCard
                companyId={company.id}
                // The live profile has its own card; a retired one folds away here with the rest.
                items={documentItems(documentRows.filter((d) => d.id !== profile?.documentId), namesOf(kindItems))}
                kinds={pickerOptions(kindItems)}
                editKinds={admin ? <EditOptionList list="document_kind" title="Document kinds" items={kindItems} /> : undefined}
                people={detail.relatedContacts.map((c) => ({ contactId: c.contactId, name: c.personName, email: c.email }))}
                dealTitles={Object.fromEntries(deals.map((d) => [d.id, d.title]))}
              />
            ),

            decisions: documentsOn ? (
              <DecisionsCard
                subject={{ companyId: company.id }}
                page="company"
                items={decisionItems(decisionRows.rows, namesOf(topicItems))}
                topics={pickerOptions(topicItems)}
                editTopics={admin ? <EditOptionList list="decision_topic" title="Decision topics" items={topicItems} /> : undefined}
                members={users.filter((u) => u.kind === "person").map((u) => u.name)}
                me={user.name}
              />
            ) : null,
          }, editing)
        }
        facts={
          recordColumn(layout, "facts", {
            about: <RecordCard
              title={t("about")}
              head={
                <Popup variant="icon" ariaLabel={t("editTitle")} icon={<Pencil className="size-3.5" aria-hidden />} title={t("editTitle")} description={t("editHint")} dialogSize="lg">
                  {editForm}
                </Popup>
              }
            >
              <Facts>
                {shown("vertical") ? <Fact label={t("fields.vertical")}>{company.vertical ? <span className="capitalize">{company.vertical}</span> : notSet}</Fact> : null}
                {shown("companySize") ? (
                  <Fact label={t("fields.companySize")}>
                    <span className="inline-flex items-center gap-1">
                      {sizeName ?? notSet}
                      {/* The bands and where each starts, for an admin (PLAT-16). */}
                      {sizeBands ? <EditCompanySizes title={t("fields.companySize")} rows={sizeBands} /> : null}
                    </span>
                  </Fact>
                ) : null}
                {shown("location") ? <Fact label={t("region")}>{company.location || notSet}</Fact> : null}
                {shown("primaryContactId") ? (
                  <Fact label={t("fields.primaryContact")}>
                    <PersonRef person={detail.primaryContact} empty={notSet} />
                  </Fact>
                ) : null}
                {shown("decisionMakerId") ? (
                  <Fact label={t("fields.decisionMaker")}>
                    <PersonRef person={detail.decisionMaker} empty={notSet} />
                  </Fact>
                ) : null}
                <Fact label={t("added")}>{formatDate(company.createdAt, locale)}</Fact>
              </Facts>
              {/* The Edit form has always written the notes; the page never showed them. */}
              {company.notes ? (
                <div className="border-t border-border/60 px-5 py-4">
                  <p className="text-xs text-muted-foreground">{t("notes")}</p>
                  <p className="mt-1 text-sm break-words whitespace-pre-wrap">{company.notes}</p>
                </div>
              ) : null}
            </RecordCard>,

            // Every field, built-in and the team's own, edited in place (Corwin).
            customFields: (
              <FieldsCard
                entity="company"
                recordId={company.id}
                values={company.customFields}
                admin={user.role === "admin"}
                // A field shows once (Corwin): vertical, size and region are the About card's.
                builtin={(["name", "website", "phone", "linkedinUrl"] as const).map((key) => ({
                  key,
                  value: company[key],
                  action: patchCompanyFieldAction.bind(null, company.id, key),
                }))}
              />
            ),

            referralPartner: attribution ? <ReferralPartner entity="company" entityId={company.id} attribution={attribution} conflict={false} /> : null,

            sites: <SitesPanel
              companyId={company.id}
              sites={detail.sites}
              people={detail.relatedContacts.map((c) => ({ contactId: c.contactId, name: c.personName }))}
              labels={{
                title: t("sites.title"),
                addSite: t("sites.addSite"),
                editSite: t("sites.editSite"),
                siteName: t("sites.siteName"),
                address: t("sites.address"),
                region: t("sites.region"),
                save: t("sites.save"),
                empty: t("sites.empty"),
                emptyHint: t("sites.emptyHint"),
                deleteSite: t("sites.deleteSite"),
                deleteSiteConfirm: t("sites.deleteSiteConfirm"),
                peopleHere: t("sites.peopleHere"),
                noPeople: t("sites.noPeople"),
                addPerson: t("sites.addPerson"),
                choosePerson: t("sites.choosePerson"),
                noneLeft: t("sites.noneLeft"),
                noContacts: t("sites.noContacts"),
                removePerson: t("sites.removePerson"),
                removePersonConfirm: t("sites.removePersonConfirm"),
              }}
            />,

            brandKit: <BrandKitCard
              companyId={company.id}
              kit={(company.brandKit as BrandKit | null) ?? null}
              scrapedAt={company.brandKitAt ? company.brandKitAt.toISOString() : null}
              autoScrape={settings.brandKitAutoScrape}
            />,
          }, editing)
        }
        history={
          <RecordActivity
            items={timeline}
            actorNames={new Map(users.map((u) => [u.id, u.name]))}
            filter={activityFilter}
            filterHref={activityHref}
            logActivity={logActivity("sm")}
            head={ACTIVITY_HEAD}
            capped={timeline.length === activityLimit}
            moreHref={moreHref}
            pageSize={ACTIVITY_PAGE_SIZE}
            empty={t("activityEmpty")}
          />
        }
      />
      </LayoutEditing>
    </div>
    </ModalRecord>
  );
}

/** A row that is its record's link, as the contact page draws its lists. */
const ROW_LINK = "flex items-center gap-3 px-5 py-3 transition-colors hover:bg-[var(--fx-hover,var(--fx-accent-soft))]";

/** A person's way in from a row: a quiet square that lights up under the pointer. */
const CHANNEL = "inline-grid size-7 place-items-center rounded-lg transition-colors hover:bg-secondary hover:text-accent-700";

/** A designated person, as a link with their role under it. */
function PersonRef({ person, empty }: { person: CompanyPersonRef | null; empty: ReactNode }) {
  if (!person) return empty;
  return (
    <>
      <Link href={`/contacts/${person.id}`} className="inline-flex items-center gap-1.5 hover:text-accent-700">
        <Avatar name={person.name} hue={personHue(person.id)} person={person.id} size="xs" />
        {person.name}
      </Link>
      {person.jobTitle ? <span className="block text-xs font-normal text-muted-foreground">{person.jobTitle}</span> : null}
    </>
  );
}
