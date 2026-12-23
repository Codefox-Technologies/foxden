import type { Metadata } from "next";
import { DatePicker } from "@brand/react/DateField";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import {
  ArrowLeft,
  ArrowUpRight,
  Banknote,
  Building2,
  FileCheck2,
  FileWarning,
  Inbox,
  Kanban,
  MapPin,
  NotebookPen,
  Paperclip,
  Pencil,
  Percent,
  Plus,
  Smartphone,
  Trophy,
  Users,
  Wallet,
} from "lucide-react";
import { db } from "@/db/client";
import { env, features } from "@/config/env";
import { callButtonMode, withCape } from "@/modules/calls/cape-dial";
import { compactMoney, formatCentimes } from "@/common/money";
import { monthLabel } from "@codefox/shared/charts/geometry";
import { recordTitle, requireUser } from "@/lib/session";
import { externalHref } from "@/lib/utils";
import { pageParam } from "@/lib/pager";
import { toTaskItems } from "@/lib/task-items";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params.ts";
import {
  getPartnerDetail,
  getPartnerNetPaid,
  getPartnerSummary,
  listPartnerIntroductions,
  listPartnerPayouts,
  partnerPayoutDeals,
  partnerPayoutMonths,
  payoutMonthKeys,
  type CurrencyTotal,
  type IntroKind,
} from "@/modules/partners/repository";
import { commissionSplit, commissionTerms, payoutCurrency } from "@/modules/partners/commission";
import { listPartnerPortalAccounts } from "@/modules/partners/portal-accounts";
import { getSettings } from "@/modules/settings/registry";
import { tasksForSubject } from "@/modules/tasks/service";
import { timelineFor } from "@/modules/activities/service";
import { listUsers } from "@/modules/auth/service";
import { listBoardDeals } from "@/modules/deals/repository";
import { dialState } from "@/modules/calls/blocked-numbers";
import { cloudtalkApiReady } from "@/modules/calls/click-to-call";
import { personAvatar } from "@/modules/contacts/avatar";
import { ACTIVITY_GROUPS } from "@/modules/leads/detail-summary";
import { stageLabel } from "@/modules/leads/stage-labels";
import type { Partner } from "@/modules/partners/service";
import { Badge, LinkButton, Pager, Table, Td, Th, formatDate, leadStatusTone, timeAgo } from "@/components/ui";
import { FluidColumns, FluidTrend } from "@brand/react/FluidCharts";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { ListFilterBar } from "@/components/list-filter-bar";
import { CompanyMark } from "@/components/company-mark";
import { Popup } from "@/components/popup";
import { Composer } from "@/components/composer";
import { RecordActivity } from "@/components/record/activity";
import { OwnerPicker } from "@/components/record/owner-picker";
import { RecordCommitments, type Attention } from "@/components/record/commitments";
import { ContactChips, Fact, Facts, MetricStrip, RecordCard, RecordColumns, RecordHeader, Unset } from "@/components/record/parts";
import { FieldsCard } from "@/components/record/custom-fields";
import { FilterMenu } from "@brand/react/Filter";
import { Avatar, Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { EmptyState } from "@brand/react/feedback";
import { ReaderTimeline } from "@brand/react/ReaderTimeline";
import { ViewFrame, ViewPane, ViewSwitch } from "@brand/react/ViewSwitch";
import { assignPartnerOwnerAction } from "../actions";
import { RecordPayoutForm } from "../../deals/[id]/record-payout-form";
import { EditPartnerForm } from "./edit-partner-form";
import { offeredOptions, optionLabel, optionList } from "@/modules/settings/option-lists";
import { EditOptionList } from "@/components/edit-option-list";
import { PartnerMenu } from "./partner-menu";
import { PortalAccessCard } from "./portal-access";
import { ModalFooter, ModalRecord } from "@/components/modal";
import { TestBadge } from "@/components/test-record";
import { hueFor } from "@/common/tones";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";

const tone = (s: Partner["status"]) => (s === "active" ? "good" : s === "ended" ? "neutral" : "warning");

const PAYOUT_PAGE = 50;
const INTRO_PAGE = 25;
// The activity reads a page at a time, as on the other record pages.
const ACTIVITY_PAGE_SIZE = 200;
const ACTIVITY_HEAD = 20;
const INTRO_KINDS = ["deals", "leads", "contacts", "companies"] as const;
/** Where one introduced record of each kind lives, and what its group is called. */
const INTRO_PATH: Record<IntroKind, string> = {
  deals: "/deals",
  leads: "/leads",
  contacts: "/contacts",
  companies: "/companies",
};
const INTRO_LABEL = {
  deals: "groupDeals",
  leads: "groupLeads",
  contacts: "groupContacts",
  companies: "groupCompanies",
} as const;

// Cached per request so the tab title and the page body share one query.
const partnerDetail = cache((id: string) => getPartnerDetail(db, id));

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return { title: await recordTitle(async () => (await partnerDetail(id))?.partner.name, "Partner") };
}

/**
 * A partner, in the record layout the lead, opportunity, contact and company
 * pages share (components/record): who they are and how to reach their person
 * on the header card, what they bring in five numbers, then what is next, the
 * referrals they introduced, their payouts and clawbacks and the activity with
 * their person, with the partnership's facts in the side column. Every fact is
 * edited in one dialog; rare actions sit in the More menu.
 */
export default async function PartnerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  // 1-indexed, like every other pager in the app since `pagerRange` was unified.
  const payoutPage = pageParam(sp.po);
  const introKind = enumParam(sp.intro, INTRO_KINDS, "deals" as const);
  const introPage = pageParam(sp.ip);
  const payoutDeal = textParam(sp.pdeal);
  const payoutFrom = textParam(sp.pfrom);
  const payoutTo = textParam(sp.pto);
  const activityPages = pageParam(sp.act);
  const activityLimit = ACTIVITY_PAGE_SIZE * activityPages;
  const activityFilter = enumParam(sp.activity, ACTIVITY_GROUPS) ?? null;
  /** What the ledger's filter bar narrows to — the rows, the figures over them
   *  and the chart beside them all read it, so none can disagree. */
  const payoutFilters = { dealId: payoutDeal, from: payoutFrom, to: payoutTo };

  const detail = await partnerDetail(id);
  if (!detail) notFound();
  const { partner, contactName, jobTitle, email, phone, linkedinUrl, companyName, companyWebsite, ownerName, companyLogoUrl, avatarUrl, doNotCall } =
    detail;

  const [tasks, timeline, userRows, locale, t, ta, tr, tl, tcon, tco, tcommon, td, settings, canApiCall, kindItems] = await Promise.all([
    tasksForSubject(db, { partnerId: id }),
    // The activity of the person this partnership is with. Converting a
    // partnership lead used to end its history: the lead page shows this and
    // the Partner it becomes showed nothing.
    timelineFor(db, { contactId: partner.contactId }, activityLimit),
    listUsers(db),
    getLocale(),
    getTranslations("partners"),
    getTranslations("attribution"),
    getTranslations("record"),
    getTranslations("leads"),
    getTranslations("contacts"),
    getTranslations("companies.detail"),
    getTranslations("common"),
    getTranslations("deals"),
    getSettings(db),
    cloudtalkApiReady(db, user.id),
    // The kinds are the instance's list (PART-11).
    optionList(db, "partner_kind"),
  ]);
  const kindWord = optionLabel(kindItems, partner.kind);

  // Only a partner whose kind earns (referral, out of the box) carries the
  // referral surfaces (introduced records, agreed shares, payouts) — Bastian #4;
  // the kind's role since migration 0175.
  const isReferral = kindItems.find((k) => k.key === partner.kind)?.role === "earns";
  // Portal access is an admin-only surface on a referral partner (Bastian's
  // answer). Decided here rather than inside the card so the page stays the one
  // place that decides who may see it.
  const showPortalAccess = user.role === "admin" && isReferral;

  // The referral half of the page, fetched only when it renders: a delivery or
  // technology partner gets one "not a referral partner" card instead.
  const [intro, summary, netPaid, payouts, payoutMonths, payoutDealOptions, portalAccounts, creditedDeals] = isReferral
    ? await Promise.all([
        // One kind, one page.
        listPartnerIntroductions(db, {
          partnerId: id,
          kind: introKind,
          ownContactId: partner.contactId,
          ownCompanyId: partner.companyId,
          limit: INTRO_PAGE,
          offset: (introPage - 1) * INTRO_PAGE,
        }),
        getPartnerSummary(db, id),
        // Not `summary.netPaidByCurrency`: that stays lifetime (the Net paid
        // tile). These figures sit inside the filtered ledger and mean what its
        // rows mean.
        getPartnerNetPaid(db, id, payoutFilters),
        listPartnerPayouts(db, {
          partnerId: id,
          ...payoutFilters,
          limit: PAYOUT_PAGE,
          offset: (payoutPage - 1) * PAYOUT_PAGE,
        }),
        partnerPayoutMonths(db, id, 12, payoutFilters),
        partnerPayoutDeals(db, id),
        showPortalAccess ? listPartnerPortalAccounts(db, partner.id) : Promise.resolve(null),
        // What a payout can be recorded against: every opportunity credited to them.
        listBoardDeals(db, { partnerId: id, includeClosed: true }),
      ])
    : [null, null, [], { rows: [], total: 0 }, [], [], null, []];

  const now = new Date();
  const notSet = <Unset>{tl("detail.notSet")}</Unset>;
  const owner = partner.ownerId ? userRows.find((u) => u.id === partner.ownerId) : undefined;
  const actorNames = new Map(userRows.map((u) => [u.id, u.name]));
  const linkedin = externalHref(linkedinUrl);
  const website = externalHref(companyWebsite);
  const callMode = callButtonMode({ capeDial: features.capeDial(), cloudtalk: features.cloudtalk(), cloudtalkApi: canApiCall });
  const capeOrigin = withCape(callMode) ? env().CAPE_ORIGIN ?? null : null;
  const pool = settings.partnerCommissionPoolPct;
  // How they are paid (PART-12): the share, or a fixed amount per won deal.
  const terms = commissionTerms(partner);
  const fixedAmount = terms.kind === "fixed" ? formatCentimes(terms.amountCentimes, terms.currency) : null;
  const pct = fixedAmount ? t("table.fixedPerWin", { amount: fixedAmount }) : partner.commissionPct != null ? `${Number(partner.commissionPct)}%` : null;

  // One form: the header's Edit, each side card's pencil and the empty channels open it.
  const editForm = (
    <EditPartnerForm
      partnerId={partner.id}
      contactId={partner.contactId}
      partner={partner}
      contact={{ jobTitle: jobTitle ?? "", email: email ?? "", phone: phone ?? "", linkedinUrl: linkedinUrl ?? "" }}
      kinds={offeredOptions(kindItems, partner.kind)}
      editKinds={user.role === "admin" ? <EditOptionList list="partner_kind" title={t("form.kind")} items={kindItems} /> : undefined}
      currencies={settings.currencies}
    />
  );
  // A note, a meeting or a call with their person, from the header and from Activity.
  const logActivity = (size: "default" | "sm") => (
    <Popup size={size} icon={<NotebookPen className={size === "sm" ? "size-3.5" : "size-4"} aria-hidden />} label={td("page.logActivity")} title={td("page.logActivity")} description={t("detail.logActivityHint")}>
      <Composer contactId={partner.contactId} dialog />
    </Popup>
  );
  const owners = userRows.filter((u) => u.kind === "person" || u.id === partner.ownerId).map((u) => ({ id: u.id, name: u.name }));
  const edit = (label?: string) =>
    label ? (
      <Popup variant="link" label={label} title={t("detail.editTitle")} description={t("detail.editDescription")} dialogSize="lg">
        {editForm}
      </Popup>
    ) : (
      <Popup variant="icon" ariaLabel={t("detail.editTitle")} icon={<Pencil className="size-3.5" aria-hidden />} title={t("detail.editTitle")} description={t("detail.editDescription")} dialogSize="lg">
        {editForm}
      </Popup>
    );

  // The counts are `getPartnerSummary`'s COUNT(*)s, the true totals, so they
  // can carry the tabs and the pager without a cap to apologise for.
  const introCounts = summary?.introduced ?? { deals: 0, leads: 0, contacts: 0, companies: 0 };
  const figures = summary?.figures;
  const introTotal = introCounts[introKind];
  // People and companies credited directly are rare; their tabs show once there is one.
  const introKinds = INTRO_KINDS.filter((kind) => kind === "deals" || kind === "leads" || introCounts[kind] > 0 || kind === introKind);

  const base = `/partners/${id}`;
  const keep = {
    intro: introKind === "deals" ? undefined : introKind,
    pdeal: payoutDeal,
    pfrom: payoutFrom,
    pto: payoutTo,
    act: activityPages > 1 ? String(activityPages) : undefined,
    activity: activityFilter ?? undefined,
  };
  /** This page with one introduced-kind tab open; `ip` is dropped, a new tab starts at page 1. */
  const introHref = (kind: IntroKind) => hrefWith(base, { ...keep, intro: kind === "deals" ? undefined : kind });
  const activityHref = (group: string) => hrefWith(base, { ...keep, activity: group === "all" ? undefined : group });
  const moreHref = hrefWith(base, { ...keep, act: String(activityPages + 1) });
  const payoutFiltered = Boolean(payoutDeal || payoutFrom || payoutTo);
  const payoutClearHref = hrefWith(base, { ...keep, pdeal: undefined, pfrom: undefined, pto: undefined });
  const queueHref = hrefWith("/deals", { partner: id, unconfirmed: "1" });

  // Money, one figure per currency: the largest in the tile, the others named under it.
  const moneyOf = (totals: CurrencyTotal[]) => (totals[0] ? formatCentimes(totals[0].totalCentimes, totals[0].currency) : tco("tiles.none"));
  const others = (totals: CurrencyTotal[]) => (totals.length > 1 ? tco("otherCurrencies", { count: totals.length - 1 }) : null);
  const lifetimeNet = summary?.netPaidByCurrency ?? [];
  const topNet = [...lifetimeNet].sort((a, b) => {
    const abs = (v: bigint) => (v < 0n ? -v : v);
    return abs(b.netCentimes) > abs(a.netCentimes) ? 1 : -1;
  })[0];

  // What is waiting on someone: the shares to agree, then the agreement, then a
  // portal invite nobody has used. The first is the one in focus.
  const attention: Attention[] = [];
  if (figures && figures.toAgree > 0) {
    attention.push({
      key: "agree",
      title: t("next.toAgreeTitle", { count: figures.toAgree }),
      hint: t("next.toAgreeHint"),
      action: { href: queueHref, label: t("next.toAgreeAction") },
    });
  }
  if (!partner.agreementSigned && partner.status !== "ended") {
    attention.push({
      key: "agreement",
      title: t("next.agreementTitle"),
      hint: t("next.agreementHint"),
      action: (
        <Popup label={t("next.agreementAction")} title={t("detail.editTitle")} description={t("detail.editDescription")} dialogSize="lg">
          {editForm}
        </Popup>
      ),
    });
  }
  for (const account of portalAccounts ?? []) {
    if (account.state !== "invited" && account.state !== "invite_expired") continue;
    const invited = account.state === "invited";
    attention.push({
      key: `portal-${account.id}`,
      title: t(invited ? "next.inviteTitle" : "next.inviteExpiredTitle", { name: account.name }),
      hint: invited ? t("next.inviteHint", { date: formatDate(account.inviteExpiresAt, locale) }) : t("next.inviteExpiredHint"),
      action: { href: "#portal", label: t("next.portalAction") },
    });
  }

  // The chart draws one currency: the one the partner has moved the most money
  // in over the months it plots. Two currencies on one axis would be a chart of
  // two different things.
  const activity = new Map<string, number>();
  for (const m of payoutMonths) {
    activity.set(m.currency, (activity.get(m.currency) ?? 0) + Number(m.paidCentimes + m.clawbackCentimes));
  }
  const chartCurrency = [...activity.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const monthRows = payoutMonths.filter((m) => m.currency === chartCurrency);
  // The axis is the window the query used, not a fixed trailing year.
  const monthCells = payoutMonthKeys(12, payoutFilters).map((key) => {
    const row = monthRows.find((m) => m.month === key);
    return { label: monthLabel(key), paid: Number(row?.paidCentimes ?? 0n), clawback: Number(row?.clawbackCentimes ?? 0n) };
  });
  const clawedBack = monthCells.some((m) => m.clawback > 0);
  const otherCurrencies = netPaid.map((n) => n.currency).filter((c) => c !== chartCurrency);

  const face = partner.companyId ? (
    <CompanyMark name={companyName ?? partner.name} image={companyLogoUrl} size="md" />
  ) : (
    <Avatar name={contactName || partner.name} image={personAvatar(avatarUrl, email)} hue={personHue(partner.contactId)} person={partner.contactId} size="xl" />
  );
  const { phone: callMobile } = await dialState(db, { id: partner.contactId, phone, directPhone: null, hqPhone: null, doNotCall });

  return (
    <ModalRecord face={face} name={partner.name}>
    <div className="mx-auto w-full max-w-[1360px] space-y-6">
      <HeadBand composition="record">
        <Link href="/partners" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-accent-700">
          <ArrowLeft size={14} aria-hidden />
          {t("detail.breadcrumb")}
        </Link>

        <RecordHeader
          kind="partner"
          face={face}
          title={partner.name}
          favourite={partner.id}
          badges={
            <>
              <Badge tone={tone(partner.status)} className="capitalize">{t(`statuses.${partner.status}`)}</Badge>
              {!isReferral ? <Badge tone={hueFor(partner.kind)}>{kindWord}</Badge> : null}
              {/* From a test partnership lead: out of the partner figures (Bastian). */}
              {detail.testRecord ? <TestBadge /> : null}
            </>
          }
          subtitle={
            <>
              {contactName ? (
                <Link href={`/contacts/${partner.contactId}`} className="inline-flex items-center gap-1.5 font-medium text-foreground hover:text-accent-700">
                  <Avatar name={contactName} image={personAvatar(avatarUrl, email)} hue={personHue(partner.contactId)} person={partner.contactId} size="xs" />
                  {contactName}
                </Link>
              ) : null}
              {jobTitle ? <span>{jobTitle}</span> : null}
              {companyName ? <span>{tl("detail.at")}</span> : null}
              {companyName && partner.companyId ? (
                <Link href={`/companies/${partner.companyId}`} className="inline-flex items-center gap-1.5 font-medium text-foreground hover:text-accent-700">
                  <CompanyMark name={companyName} image={companyLogoUrl} size="xs" />
                  {companyName}
                </Link>
              ) : companyName ? (
                <span>{companyName}</span>
              ) : null}
              {partner.location ? (
                <span className="inline-flex items-center gap-1">
                  <MapPin size={13} aria-hidden />
                  {partner.location}
                </span>
              ) : null}
            </>
          }
          actions={
            <>
              {logActivity("default")}
              <Popup size="default" label={tcommon("edit")} title={t("detail.editTitle")} description={t("detail.editDescription")} dialogSize="lg">
                {editForm}
              </Popup>
              <PartnerMenu partnerId={partner.id} partnerLeadId={partner.partnerLeadId} hasFile={Boolean(partner.agreementStoredName)} />
            </>
          }
          facts={
            <>
              <OwnerPicker
                assign={assignPartnerOwnerAction.bind(null, partner.id)}
                owner={partner.ownerId && ownerName ? { id: partner.ownerId, name: ownerName, image: personAvatar(null, owner?.email) } : null}
                people={owners}
                label={t("detail.ownerTitle")}
                unassigned={t("detail.noOwner")}
              />
              {partner.agreementSigned ? (
                <span className="inline-flex items-center gap-1 text-success-700">
                  <FileCheck2 size={13} aria-hidden />
                  {partner.agreementSignedAt ? t("detail.signedOn", { date: formatDate(partner.agreementSignedAt, locale) }) : t("agreements.yes")}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1">
                  <FileWarning size={13} aria-hidden />
                  {t("agreements.no")}
                </span>
              )}
              <span>{t("detail.sinceAgo", { ago: timeAgo(partner.createdAt, locale) })}</span>
            </>
          }
          chips={
            email || phone || linkedin ? (
              <ContactChips
                contactId={partner.contactId}
                email={email}
                numbers={[{ field: "phone", icon: Smartphone, label: tcon("new.mobile"), value: phone, e164: callMobile }]}
                linkedin={linkedin ? { href: linkedin, label: tco("linkedin") } : null}
                callMode={callMode}
                capeOrigin={capeOrigin}
              />
            ) : (
              edit(tl("detail.addContactDetails"))
            )
          }
        />
      </HeadBand>

      {figures ? (
        <MetricStrip
          label={tr("glance")}
          metrics={[
            {
              key: "introduced",
              icon: Inbox,
              label: t("table.introduced"),
              value: figures.leads + figures.deals,
              hint: figures.leads + figures.deals ? t("table.introducedHint", { leadCount: figures.leads, dealCount: figures.deals }) : null,
              href: "#referrals",
            },
            {
              key: "open",
              icon: Banknote,
              label: tco("tiles.openPipeline"),
              value: moneyOf(figures.open),
              hint: [tco("tiles.openCount", { count: figures.openCount }), others(figures.open)].filter(Boolean).join(" · "),
              href: "#referrals",
            },
            {
              key: "won",
              icon: Trophy,
              label: tco("tiles.won"),
              value: moneyOf(figures.won),
              hint: [tco("tiles.wonHint", { won: figures.wonCount, lost: figures.lostCount }), others(figures.won)].filter(Boolean).join(" · "),
              href: "#referrals",
            },
            {
              key: "share",
              icon: Percent,
              // A fixed partner's tile: the amount, "paid on each won opportunity" under it (PART-12).
              label: fixedAmount ? t("form.paidBy") : t("table.commission"),
              value: fixedAmount ?? pct ?? tl("detail.notSet"),
              hint: fixedAmount ? t("detail.fixedHint") : figures.toAgree > 0 ? t("detail.toAgree", { count: figures.toAgree }) : t("detail.agreedCount", { count: summary.confirmedRates.length }),
              href: figures.toAgree > 0 ? queueHref : "#referrals",
            },
            {
              key: "netPaid",
              icon: Wallet,
              label: t("table.netPaid"),
              value: topNet ? formatCentimes(topNet.netCentimes, topNet.currency) : tco("tiles.none"),
              hint: topNet
                ? lifetimeNet.length > 1
                  ? lifetimeNet.filter((n) => n !== topNet).map((n) => formatCentimes(n.netCentimes, n.currency)).join(" · ")
                  : ta("payoutEntries", { count: topNet.entries, date: formatDate(topNet.firstPaidOn ?? now, locale) })
                : t("detail.nothingPaid"),
              warn: topNet ? topNet.netCentimes < 0n : false,
              href: "#payouts",
            },
          ]}
        />
      ) : null}

      <RecordColumns
        work={
          <>
            <RecordCommitments
              subject={{ partnerId: partner.id }}
              tasks={toTaskItems(tasks, locale)}
              attention={attention}
              call={null}
              email={email}
            />

            {intro && summary ? (
              <>
                <RecordCard
                  id="referrals"
                  title={t("detail.referralsTitle")}
                  head={
                    figures && figures.deals > 0 ? (
                      <Link href={hrefWith("/deals", { partner: id })} className="inline-flex items-center gap-1 text-xs font-medium text-accent-700">
                        {t("detail.allDeals")}
                        <ArrowUpRight size={14} aria-hidden />
                      </Link>
                    ) : null
                  }
                >
                  <div className="px-5 pt-4 pb-1">
                    <SegmentedLinks
                      label={t("detail.referralsTitle")}
                      className="w-fit max-w-full overflow-x-auto"
                      value={introKind}
                      href={introHref}
                      options={introKinds.map((kind) => ({
                        value: kind,
                        label: (
                          <>
                            {ta(INTRO_LABEL[kind])} <span className="ml-1 font-normal tabular-nums text-muted-foreground">{introCounts[kind]}</span>
                          </>
                        ),
                      }))}
                    />
                  </div>
                  {introTotal === 0 ? (
                    <p className="px-5 py-4 text-sm text-muted-foreground">{ta("introducedEmptyKind", { kind: ta(INTRO_LABEL[introKind]).toLowerCase() })}</p>
                  ) : (
                    <ul className="max-h-[520px] divide-y divide-border/60 overflow-y-auto overscroll-contain">
                      {intro.map((row) => {
                        const href = `${INTRO_PATH[introKind]}/${row.id}`;
                        if (introKind === "deals") {
                          const split = row.shareAgreed && row.partnerPct != null ? commissionSplit(row.partnerPct, pool) : null;
                          // A fixed partner has no share to agree: each deal says what a win pays (PART-12).
                          const waiting = !fixedAmount && !row.shareAgreed && row.status !== "lost";
                          return (
                            <li key={row.id}>
                              <Link href={href} className={`${ROW_LINK} flex-wrap`}>
                                <div className="min-w-0 flex-1 basis-60">
                                  <p className="truncate text-sm font-medium">{row.label || "—"}</p>
                                  <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                                    <span className="inline-flex items-center gap-1">
                                      <Kanban size={12} aria-hidden />
                                      {row.stageName ?? "—"}
                                    </span>
                                    {/* A lost one without a share waits for nothing, so it says nothing. */}
                                    {fixedAmount ? (
                                      <span className="inline-flex items-center gap-1">
                                        <Wallet size={12} aria-hidden />
                                        {t("detail.fixedOnWin", { amount: fixedAmount })}
                                      </span>
                                    ) : split || waiting ? (
                                      <span className={waiting ? "inline-flex items-center gap-1 font-medium text-warning-700" : "inline-flex items-center gap-1"}>
                                        <Percent size={12} aria-hidden />
                                        {split
                                          ? split.salesResidualPct === null
                                            ? ta("sharePartner", { partnerPct: split.partnerPct })
                                            : ta("shareSplit", { partnerPct: split.partnerPct, sales: split.salesResidualPct })
                                          : t("detail.shareToAgree")}
                                      </span>
                                    ) : null}
                                  </div>
                                </div>
                                <span className="flex shrink-0 items-center gap-3">
                                  {row.valueCentimes != null ? (
                                    <span className="text-sm font-semibold tabular-nums">{formatCentimes(row.valueCentimes, row.currency ?? "")}</span>
                                  ) : null}
                                  <Badge tone={row.status === "won" ? "good" : row.status === "lost" ? "serious" : "accent"}>{tcommon(row.status as "open")}</Badge>
                                  <ArrowUpRight size={14} className="text-accent-700" aria-hidden />
                                </span>
                              </Link>
                            </li>
                          );
                        }
                        return (
                          <li key={row.id}>
                            <Link href={href} className={ROW_LINK}>
                              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[var(--fx-surface)] text-muted-foreground">
                                {introKind === "companies" ? <Building2 size={15} aria-hidden /> : introKind === "contacts" ? <Users size={15} aria-hidden /> : <Inbox size={15} aria-hidden />}
                              </span>
                              <span className="min-w-0 flex-1 truncate text-sm font-medium">{row.label || "—"}</span>
                              {introKind === "leads" && row.status ? (
                                <Badge tone={leadStatusTone(row.status as Parameters<typeof leadStatusTone>[0])}>
                                  {stageLabel(settings.leadStageLabels, row.status, (key) => tl(`statuses.${key}`))}
                                </Badge>
                              ) : null}
                              <ArrowUpRight size={14} className="shrink-0 text-accent-700" aria-hidden />
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {introTotal > INTRO_PAGE ? (
                    <div className="border-t border-border/60 px-5 py-3">
                      <Pager path={base} param="ip" page={introPage} pageSize={INTRO_PAGE} total={introTotal} shown={intro.length} />
                    </div>
                  ) : null}
                </RecordCard>

                {/* The ledger is a table by default, with the same page of payouts as a timeline beside it (`fennec.partner-payouts.view`). */}
                <ViewFrame storageKey="fennec.partner-payouts.view" defaultView="table">
                <RecordCard
                  id="payouts"
                  title={t("detail.payoutsTitle")}
                  head={
                    creditedDeals.length > 0 || payouts.rows.length > 0 ? (
                      <>
                        {payouts.rows.length > 0 ? (
                          <ViewSwitch words={{ view: tcommon("views.view"), table: tcommon("views.table"), timeline: tcommon("views.timeline") }} />
                        ) : null}
                        {creditedDeals.length > 0 ? (
                      <Popup icon={<Plus className="size-3.5" aria-hidden />} label={t("detail.recordPayout")} title={t("detail.recordPayout")} description={t("detail.recordPayoutHint")}>
                        <RecordPayoutForm
                          dealId={creditedDeals[0]!.id}
                          currency={payoutCurrency(creditedDeals[0]!.currency, terms)}
                          deals={creditedDeals.map((deal) => ({ id: deal.id, title: deal.title, currency: payoutCurrency(deal.currency, terms) }))}
                        />
                      </Popup>
                        ) : null}
                      </>
                    ) : null
                  }
                >
                  {lifetimeNet.length === 0 && !payoutFiltered ? (
                    // Nothing paid ever: no ledger to filter, so one line says where payouts come from.
                    <p className="px-5 py-4 text-sm text-muted-foreground">
                      <span className="font-medium text-foreground">{ta("payoutsEmpty")}</span> {t("detail.payoutsEmptyHint")}
                    </p>
                  ) : (
                  <>
                  {/* Above the figures: everything below is this filter's result. */}
                  <div className="border-b border-border/60 px-5 pt-4">
                    <ListFilterBar submitLabel={tcommon("apply")} className="mb-4">
                      {introKind !== "deals" ? <input type="hidden" name="intro" value={introKind} /> : null}
                      <FilterMenu
                        facets={[
                          {
                            name: "pdeal",
                            label: ta("payoutDeal"),
                            anyLabel: ta("payoutAllDeals"),
                            options: payoutDealOptions.map((d) => ({ value: d.id, label: d.title })),
                          },
                        ]}
                        defaultValue={{ pdeal: payoutDeal ?? "" }}
                        submitOnChange
                        label={tcommon("filter")}
                        clearLabel={tcommon("clearFilters")}
                      />
                      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        {ta("payoutFrom")}
                        <DatePicker name="pfrom" defaultValue={payoutFrom ?? ""} size="sm" />
                      </label>
                      <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                        {ta("payoutTo")}
                        <DatePicker name="pto" defaultValue={payoutTo ?? ""} size="sm" />
                      </label>
                    </ListFilterBar>
                  </div>

                  {netPaid.length > 0 ? (
                    // Net paid by currency, never summed: a clawback is a negative
                    // row, so a balance can go below zero and then reads red.
                    <div className="grid gap-3 border-b border-border/60 px-5 py-4 sm:grid-cols-2">
                      {netPaid.map((n) => (
                        <div key={n.currency} className="rounded-xl border border-border border-t-2 border-t-[var(--fx-accent)] px-4 py-3">
                          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                            <Wallet size={13} className="text-[var(--fx-accent-ink)]" aria-hidden />
                            {ta("payoutsNet", { currency: n.currency })}
                          </p>
                          <p className={`mt-1.5 text-xl font-semibold tracking-tight tabular-nums ${n.netCentimes < 0n ? "text-danger-700" : ""}`}>
                            {formatCentimes(n.netCentimes, n.currency)}
                          </p>
                          {n.firstPaidOn ? (
                            <p className="mt-0.5 text-xs text-muted-foreground">{ta("payoutEntries", { count: n.entries, date: formatDate(n.firstPaidOn, locale) })}</p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {chartCurrency && monthRows.length > 0 ? (
                    <div className="space-y-2 border-b border-border/60 px-5 py-4">
                      <p className="text-xs font-medium text-muted-foreground">{ta("payoutsByMonth", { currency: chartCurrency })}</p>
                      {/* A run of payments is drawn as a line; with a clawback in
                          the window it goes back to paired columns, because
                          netting it away would hide a month that paid 10 000
                          and took 9 800 back. */}
                      {clawedBack ? (
                        <FluidColumns
                          groups={monthCells.map((m) => ({
                            label: m.label,
                            bars: [
                              { key: "paid", value: m.paid, tone: "partners" as const },
                              { key: "clawback", value: m.clawback, tone: "danger" as const },
                            ],
                          }))}
                          legend={[
                            // Paid is the partners' own hue, not a win's green: only the clawback is a status.
                            { key: "paid", label: ta("payoutsPaid"), tone: "partners" },
                            { key: "clawback", label: ta("payoutsClawback"), tone: "danger" },
                          ]}
                          format={(v) => compactMoney(v, chartCurrency)}
                          label={ta("payoutsByMonth", { currency: chartCurrency })}
                        />
                      ) : (
                        <FluidTrend
                          points={monthCells.map((m) => ({ label: m.label, value: m.paid }))}
                          tone="partners"
                          format={(v) => compactMoney(v, chartCurrency)}
                          label={ta("payoutsByMonth", { currency: chartCurrency })}
                        />
                      )}
                      {otherCurrencies.length > 0 ? (
                        <p className="text-xs text-muted-foreground">{ta("payoutsOtherCurrencies", { currencies: otherCurrencies.join(", ") })}</p>
                      ) : null}
                    </div>
                  ) : null}

                  {payouts.rows.length === 0 ? (
                    <div className="px-5 py-4">
                      <EmptyState
                        bare
                        filtered={payoutFiltered}
                        headingLevel={3}
                        title={payoutFiltered ? ta("payoutsNoMatch") : ta("payoutsEmpty")}
                        action={payoutFiltered ? <LinkButton href={payoutClearHref}>{ta("payoutsClear")}</LinkButton> : undefined}
                      />
                    </div>
                  ) : (
                    <>
                    <ViewPane view="table">
                    <Table className="min-w-[560px] rounded-none border-0">
                      <thead>
                        <tr>
                          <Th>{ta("payoutDeal")}</Th>
                          <Th>{ta("payoutPaidOn")}</Th>
                          <Th>{ta("payoutReference")}</Th>
                          <Th>{ta("payoutRecordedBy")}</Th>
                          <Th className="text-right">{ta("payoutAmount")}</Th>
                        </tr>
                      </thead>
                      <tbody>
                        {payouts.rows.map((payout) => {
                          const clawback = payout.amountCentimes < 0n;
                          return (
                            <tr key={payout.id}>
                              <Td>
                                <Link href={`/deals/${payout.dealId}`} className="row-link font-medium hover:text-accent-700">
                                  {payout.dealTitle}
                                </Link>
                                {/* Listed only when the filter names a test deal; never counted above. */}
                                {payout.testRecord ? <TestBadge className="ms-2" /> : null}
                                {payout.notes ? <div className="text-xs text-muted-foreground">{payout.notes}</div> : null}
                              </Td>
                              <Td className="whitespace-nowrap text-muted-foreground">{formatDate(payout.paidOn, locale)}</Td>
                              <Td className="text-muted-foreground">{payout.reference || "—"}</Td>
                              <Td className="text-muted-foreground">{payout.createdByName ? <Person name={payout.createdByName} size="xs" /> : "—"}</Td>
                              <Td className={`text-right whitespace-nowrap tabular-nums ${clawback ? "text-danger-600" : ""}`}>
                                {formatCentimes(payout.amountCentimes, payout.currency)}
                                {clawback ? (
                                  <Badge tone="serious" className="ms-2">
                                    {ta("payoutClawback")}
                                  </Badge>
                                ) : null}
                              </Td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </Table>
                    </ViewPane>
                    <ViewPane view="timeline">
                      {/* Newest paid first, as the ledger lists them. A paid-on is a plain date, so its days are read in UTC as the table's date is. */}
                      <div className="px-5 py-4">
                        <ReaderTimeline
                          order="descending"
                          groupBy="day"
                          timeZone="UTC"
                          timeFormat="date"
                          aria-label={t("detail.payoutsTitle")}
                          words={{ today: tcommon("views.today"), yesterday: tcommon("views.yesterday") }}
                          events={payouts.rows.map((payout) => {
                            const clawback = payout.amountCentimes < 0n;
                            return {
                              key: payout.id,
                              at: payout.paidOn,
                              when: formatDate(payout.paidOn, locale),
                              tone: clawback ? "danger" : "neutral",
                              by: payout.createdByName ?? undefined,
                              title: (
                                <Link href={`/deals/${payout.dealId}`} className="font-medium hover:text-accent-700">
                                  {payout.dealTitle}
                                </Link>
                              ),
                              children: (
                                <span className="flex flex-wrap items-center gap-2 text-sm">
                                  {payout.testRecord ? <TestBadge /> : null}
                                  <span className={`whitespace-nowrap tabular-nums ${clawback ? "text-danger-600" : ""}`}>
                                    {formatCentimes(payout.amountCentimes, payout.currency)}
                                  </span>
                                  {clawback ? <Badge tone="serious">{ta("payoutClawback")}</Badge> : null}
                                  {payout.reference ? <span className="text-muted-foreground">{payout.reference}</span> : null}
                                  {payout.notes ? <span className="block w-full text-xs text-muted-foreground">{payout.notes}</span> : null}
                                </span>
                              ),
                            };
                          })}
                        />
                      </div>
                    </ViewPane>
                    </>
                  )}
                  {payouts.total > PAYOUT_PAGE ? (
                    <div className="border-t border-border/60 px-5 py-3">
                      <Pager path={base} param="po" page={payoutPage} pageSize={PAYOUT_PAGE} total={payouts.total} shown={payouts.rows.length} />
                    </div>
                  ) : null}
                  </>
                  )}
                </RecordCard>
                </ViewFrame>
              </>
            ) : (
              <RecordCard title={ta("introducedTitle")}>
                {/* The whole referral half of a delivery or technology partner,
                    saying what to do about it rather than reading as broken. */}
                <div className="px-5 py-4">
                  <EmptyState
                    bare
                    headingLevel={3}
                    title={ta("nonReferralTitle", { kind: kindWord })}
                    hint={ta("nonReferralNote", { kind: kindWord })}
                    action={
                      <Popup label={ta("nonReferralAction")} title={t("detail.editTitle")} description={t("detail.editDescription")} dialogSize="lg">
                        {editForm}
                      </Popup>
                    }
                  />
                </div>
              </RecordCard>
            )}
          </>
        }
        facts={
          <>
            <RecordCard title={t("detail.partnership")} head={edit()}>
              <Facts>
                <Fact label={t("form.kind")}>{kindWord}</Fact>
                <Fact label={fixedAmount ? t("form.paidBy") : t("table.commission")}>{pct ?? notSet}</Fact>
                <Fact label={t("table.region")}>{partner.location || notSet}</Fact>
                <Fact label={t("form.startDate")}>{partner.startDate ? formatDate(partner.startDate, locale) : notSet}</Fact>
                <Fact label={t("detail.since")}>{formatDate(partner.createdAt, locale)}</Fact>
                {website ? (
                  <Fact label={t("detail.website")}>
                    <a href={website} target="_blank" rel="noreferrer" className="hover:text-accent-700">
                      {companyWebsite}
                    </a>
                  </Fact>
                ) : null}
              </Facts>
              <TextBlock label={t("detail.natureTitle")} text={partner.partnershipNature} empty={t("detail.noNature")} />
            </RecordCard>

            {/* The team's own fields (PART-09), added and edited here as on a company. */}
            <FieldsCard entity="partner" recordId={partner.id} values={partner.customFields} admin={user.role === "admin"} />

            <RecordCard id="agreement" title={t("detail.agreementTitle")} head={edit()}>
              <Facts>
                <Fact label={t("detail.signed")}>
                  {partner.agreementSigned ? (
                    <span className="inline-flex items-center gap-1 text-success-700">
                      <FileCheck2 size={14} aria-hidden />
                      {partner.agreementSignedAt ? formatDate(partner.agreementSignedAt, locale) : t("detail.signedUndated")}
                    </span>
                  ) : (
                    <Unset>{t("detail.notSigned")}</Unset>
                  )}
                </Fact>
                <Fact label={t("detail.agreementLink")}>
                  {externalHref(partner.agreementUrl) ? (
                    <a href={externalHref(partner.agreementUrl)!} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent-700 hover:underline">
                      {t("detail.open")}
                      <ArrowUpRight size={13} aria-hidden />
                    </a>
                  ) : (
                    partner.agreementUrl || notSet
                  )}
                </Fact>
                <Fact label={t("detail.agreementFileTitle")}>
                  {partner.agreementStoredName ? (
                    <a href={`/api/partners/${partner.id}/agreement/file`} className="inline-flex max-w-full items-center gap-1.5 text-accent-700 hover:underline">
                      <Paperclip size={13} className="shrink-0" aria-hidden />
                      <span className="truncate">{partner.agreementFileName ?? "agreement"}</span>
                      {partner.agreementSizeBytes ? (
                        <span className="shrink-0 text-xs font-normal text-muted-foreground">{Math.max(1, Math.round(partner.agreementSizeBytes / 1024))} KB</span>
                      ) : null}
                    </a>
                  ) : (
                    <Unset>{t("detail.noFile")}</Unset>
                  )}
                </Fact>
              </Facts>
              {partner.agreementNotes ? <TextBlock label={t("form.agreementNotes")} text={partner.agreementNotes} /> : null}
              <div className="border-t border-border/60 px-5 py-3">
                <Popup
                  variant="link"
                  label={partner.agreementStoredName ? t("detail.replaceFile") : t("detail.uploadFile")}
                  icon={<Paperclip className="size-3.5" aria-hidden />}
                  title={t("detail.uploadTitle")}
                  description={t("detail.agreementFileHint")}
                >
                  <AgreementUpload partnerId={partner.id} label={partner.agreementStoredName ? t("detail.replaceFile") : t("detail.uploadFile")} />
                </Popup>
              </div>
            </RecordCard>

            <RecordCard title={t("detail.paymentTitle")} head={edit()}>
              <Facts>
                <Fact label={t("form.paymentReference")}>{partner.paymentReference || notSet}</Fact>
              </Facts>
              {partner.paymentNotes ? <TextBlock label={t("form.paymentNotes")} text={partner.paymentNotes} /> : null}
            </RecordCard>

            {portalAccounts ? <PortalAccessCard partnerId={partner.id} active={partner.status === "active"} accounts={portalAccounts} defaultEmail={email} defaultName={contactName} /> : null}

            <RecordCard title={t("form.notes")} head={edit()}>
              <p className={`px-5 py-4 text-sm break-words whitespace-pre-wrap ${partner.notes ? "" : "text-muted-foreground"}`}>{partner.notes || t("detail.noNotes")}</p>
            </RecordCard>
          </>
        }
        history={
          <RecordActivity
            items={timeline}
            actorNames={actorNames}
            filter={activityFilter}
            filterHref={activityHref}
            logActivity={logActivity("sm")}
            head={ACTIVITY_HEAD}
            capped={timeline.length === activityLimit}
            moreHref={moreHref}
            pageSize={ACTIVITY_PAGE_SIZE}
            empty={t("detail.activityEmpty")}
          />
        }
      />
    </div>
    </ModalRecord>
  );
}

/** A row that is its record's link, as the contact and company pages draw their lists. */
const ROW_LINK = "flex items-center gap-3 px-5 py-3 transition-colors hover:bg-[var(--fx-hover,var(--fx-accent-soft))]";

/** A card's longer text under its facts: the nature, the agreement or payment notes. */
function TextBlock({ label, text, empty }: { label: string; text: string | null; empty?: string }) {
  if (!text && !empty) return null;
  return (
    <div className="border-t border-border/60 px-5 py-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={`mt-1 text-sm break-words whitespace-pre-wrap ${text ? "" : "text-muted-foreground"}`}>{text || empty}</p>
    </div>
  );
}

/**
 * Upload (or replace) the signed agreement file: a native multipart post to the
 * upload route, which redirects back to this page.
 */
function AgreementUpload({ partnerId, label }: { partnerId: string; label: string }) {
  return (
    <form action={`/api/partners/${partnerId}/agreement`} method="post" encType="multipart/form-data" className="space-y-4">
      <input
        type="file"
        name="file"
        required
        aria-label={label}
        className="block w-full rounded-xl border border-dashed border-[var(--fx-line-strong)] bg-[var(--fx-surface-tint)] p-4 text-sm text-muted-foreground file:mr-3 file:rounded-lg file:border-0 file:bg-accent-50 file:px-3 file:py-1.5 file:font-medium file:text-accent-700"
      />
      <ModalFooter label={label} />
    </form>
  );
}
