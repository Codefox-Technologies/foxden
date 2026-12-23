import { NextMeeting } from "@/components/arctic/next-meeting";
import { OfferMeeting } from "@/components/arctic/offer-meeting";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { and, asc, desc, eq } from "drizzle-orm";
import {
  ArrowLeft,
  ArrowUpRight,
  Banknote,
  Building2,
  CalendarCheck,
  CalendarClock,
  CalendarX,
  Flag,
  Mail,
  MapPin,
  MessageSquareWarning,
  NotebookPen,
  Pencil,
  Percent,
  Phone,
  Rocket,
  Scale,
  Smartphone,
  Timer,
  UserRound,
} from "lucide-react";
import { enumParam, hrefWith } from "@codefox/shared/list/params.ts";
import { db } from "@/db/client";
import { recordTitle, requireUser } from "@/lib/session";
import { offeredOptions, optionList } from "@/modules/settings/option-lists";
import { EditOptionList } from "@/components/edit-option-list";
import { formatCentimes } from "@/common/money";
import { externalHref } from "@/lib/utils";
import { auditEvents, contacts as contactsTable, pipelineStages, users as usersTable } from "@/db/schema";
import { blockedNumbers, dialState } from "@/modules/calls/blocked-numbers";
import { callableNumbers, cloudtalkApiReady } from "@/modules/calls/click-to-call";
import { listDocumentViews } from "@/modules/document-views/read";
import { elapsedPhrase } from "@/modules/document-views/push";
import { CallButton } from "@/app/(crm)/contacts/call-button";
import { CallNow } from "./call-now";
import { callButtonMode, withCape } from "@/modules/calls/cape-dial";
import { WinProposal } from "./win-proposal";
import { openProposalForDeal, signedActivityFor } from "@/modules/deals/proposals";
import { businessDateString } from "@/common/business-days";
import { businessTimeZone } from "@/config/env";
import { timelineFor } from "@/modules/activities/service";
import { getDealDetail } from "@/modules/deals/repository";
import { dealContactOptions, listDealContacts } from "@/modules/deals/contacts";
import { getAttributionOptions, getDealNetPaid, listPartnerPayouts } from "@/modules/partners/repository";
import { listCompanyPickerOptions } from "@/modules/companies/repository";
import { env, features } from "@/config/env";
import { partners } from "@/db/schema";
import { getLeadByQualifiedDeal } from "@/modules/leads/repository";
import { leadSourceLabel } from "@/modules/leads/constants";
import { picklistLooks } from "@/modules/settings/picklists";
import { todayIso } from "@/modules/portal/window";
import { tasksForSubject } from "@/modules/tasks/service";
import { Composer } from "@/components/composer";
import { Badge, SourceBadge, WarmthBadge, cx, formatDate, formatDateTime, timeAgo, warmthBand } from "@/components/ui";
import { CompanyMark } from "@/components/company-mark";
import { Popup } from "@/components/popup";
import { RecordActivity } from "@/components/record/activity";
import { RecordCommitments, type Attention } from "@/components/record/commitments";
import { RecordMenu } from "@/components/record/record-menu";
import { OwnerPicker } from "@/components/record/owner-picker";
import { StageTrail } from "@/components/record/stage-trail";
import { StageTimesCard } from "@/components/record/stage-times";
import { ContactChips, Fact, Facts, MetricStrip, RecordCard, RecordColumns, RecordHeader, Unset, type Metric } from "@/components/record/parts";
import { FieldsCard } from "@/components/record/custom-fields";
import { recordColumn } from "@/components/record/layout";
import { LayoutEditing } from "@/components/record/layout-editor";
import { layoutFor } from "@/modules/settings/record-cards";
import { ownRecordLayout } from "@/modules/settings/record-layout";
import { EditLayoutButton } from "@/components/record/edit-layout-button";
import { Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { buttonClass } from "@brand/react/controls";
import { toTaskItems } from "@/lib/task-items";
import { pageParam } from "@/lib/pager";
import { getSettings } from "@/modules/settings/registry";
import { requiredKeys } from "@/modules/data-model/required-fields";
import { fieldShown } from "@/modules/data-model/hidden-fields";
import { FieldMenu } from "@/components/record/field-menu";
import { setFieldHiddenAction } from "../../settings/customize/actions";
import { GooglePanel } from "@/components/google-panel";
import { WorkCard } from "@/components/sechura/card";
import { personAvatar } from "@/modules/contacts/avatar";
import { companyLogo } from "@/modules/brand-kit/logo";
import { percentOf } from "@/modules/reporting/sales-overview";
import { recordCycleTimes } from "@/modules/reporting/cycle-times";
import { ACTIVITY_GROUPS, TRAIL_MOVES, dwellLabel } from "@/modules/leads/detail-summary";
import { StageMover, type JourneyStepView } from "./stage-mover";
import { dealJourney, stageIdOf } from "./journey";
import { PaperStaleSetting } from "../../card-setting";
import { lostReasonLabel } from "@/modules/deals/lost-reasons";
import { DealEditForm } from "./edit-form";
import { RenewsForm } from "./renews-form";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { RenewalCard } from "@/components/renewal-card";
import { NewDealForm } from "../new-deal-form";
import { WinbackForm } from "./winback-form";
import { type QuoteSigning, QuotesPanel } from "./quotes-panel";
import { listBundles } from "@/modules/products/bundles";
import { listPriceLists, listPricedProducts } from "@/modules/products/service";
import { quoteBesideValue } from "@/modules/proposals/deal-value";
import { quoteLook } from "@/modules/proposals/quote-brand";
import { quoteRecipients } from "@/modules/proposals/quote-mail";
import { listQuotesForDeal } from "@/modules/proposals/quotes";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { QUOTE_STATUSES } from "@/modules/proposals/validation";
import { fieldMapFor, PAPER_FACTS } from "@/modules/paper/config";
import { kindTemplate, pipelinePaperKinds, subjectFactOf } from "@/modules/paper/kinds";
import { quoteNoOf } from "@/modules/paper/quote-kind";
import { isStaleDraft, listDealPapers } from "@/modules/paper/read";
import { quoteSigning } from "@/modules/proposals/quote-sign";
import { type PaperCardRow, PaperPanel } from "./paper-panel";
import { listMilestones } from "@/modules/milestones/service";
import { listRecordMeetings } from "@/modules/meetings/service";
import { RecordMeetingsCard } from "@/components/meetings-box";
import { CapeWaitingNotice } from "@/components/cape/waiting";
import { AgreedCard } from "@/components/agreed/card";
import { SwiftRecordCard } from "@/components/swift/card";
import { displayTimeZone } from "@/common/time-zone";
import { stepLines } from "@/modules/milestones/steps";
import { pipelineSteps } from "@/modules/milestones/pipeline-steps";
import { AddDealPerson, DealPeopleList } from "./deal-contacts-panel";
import { documentsCard } from "@/modules/client-record/documents";
import { listDecisions } from "@/modules/client-record/decisions";
import { DocumentsCard } from "@/components/client-record/documents-card";
import { ClientSpaceCard } from "@/components/client-record/client-space-card";
import { ClientSpacePages } from "@/components/client-record/client-space-pages";
import { clientShelf } from "@/modules/library/shelf";
import { DecisionsCard } from "@/components/client-record/decisions-card";
import { decisionItems, documentItems, namesOf, pickerOptions } from "@/components/client-record/data";
import { TestBadge } from "@/components/test-record";
import { Milestones, type MilestoneView } from "./milestones";
import { PartnerCard } from "./partner-card";
import { RoomCard } from "./room-card";
import { dealRooms, newRoomUrl } from "@/modules/library/rooms";
import { clientSpaceUrl } from "@/modules/library/pair";
import { assignDealOwnerAction, patchDealFieldAction } from "../actions";
import { ModalRecord } from "@/components/modal";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";

const PAYOUT_PAGE = 50;
const ACTIVITY_PAGE_SIZE = 200;
const ACTIVITY_HEAD = 20;
const DAY_MS = 86_400_000;

const dealDetail = cache((id: string) => getDealDetail(db, id));

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  return { title: await recordTitle(async () => (await dealDetail(id))?.deal.title, "Opportunity") };
}

export default async function DealDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Independent of each other, so they go out together; the deal read below still waits for the session
  // gate.
  const [user, sp, { id }, t, tp, tc, tw, tcon, tl, tm, tr, locale] = await Promise.all([
    requireUser(),
    searchParams,
    params,
    getTranslations("deals"),
    getTranslations("deals.page"),
    getTranslations("common"),
    getTranslations("deals.winback"),
    getTranslations("contacts"),
    getTranslations("leads"),
    getTranslations("milestones"),
    getTranslations("record"),
    getLocale(),
  ]);
  // Agreements where the documents module is on, so its Documents card is the only thing called documents.
  const paperTitle = features.module("documents") ? t("paper.titleAgreements") : t("paper.title");
  // 1-indexed, like every other pager in the app.
  const payoutPage = pageParam(sp.po);
  const activityPages = pageParam(sp.t);
  const activityLimit = ACTIVITY_PAGE_SIZE * activityPages;

  const [detail, lostItems] = await Promise.all([dealDetail(id), optionList(db, "lost_reason")]);
  // A reason stored as its option's key reads as today's label.
  const lostReasonText = (value: string | null) => lostReasonLabel(value, lostItems);
  if (!detail) notFound();
  const { deal, contact, company, stage, pipeline, brand, owner, testRecord } = detail;
  // The picker is capped, so `dcq` narrows it in the database.
  const peopleQuery = typeof sp.dcq === "string" ? sp.dcq : "";
  const [
    extraContacts,
    picker,
    timeline,
    tasks,
    stages,
    users,
    originLead,
    attribution,
    companyOptions,
    partnerMetaRows,
    payouts,
    dealNetPaid,
    quotes,
    quoteTo,
    seller,
    quotePriceLists,
    quoteBundles,
    settings,
    allPapers,
    canApiCall,
    proposal,
    milestones,
    meetings,
    moveRows,
    cycle,
    looks,
    documentRows,
    decisionRows,
    kindItems,
    topicItems,
    rooms,
  ] = await Promise.all([
    listDealContacts(db, deal.id),
    dealContactOptions(db, deal.id, { search: peopleQuery }),
    timelineFor(db, { dealId: deal.id }, activityLimit),
    tasksForSubject(db, { dealId: deal.id }),
    db
      .select()
      .from(pipelineStages)
      .where(eq(pipelineStages.pipelineId, deal.pipelineId))
      .orderBy(asc(pipelineStages.position)),
    db
      .select({ id: usersTable.id, name: usersTable.name, kind: usersTable.kind, email: usersTable.email })
      .from(usersTable)
      .orderBy(asc(usersTable.createdAt)),
    getLeadByQualifiedDeal(db, deal.id),
    // Both sides, matching the write boundary: a partner is refused as the introducer of their own contact and
    // of their own company.
    getAttributionOptions(db, {
      partnerId: deal.partnerId,
      forContactId: deal.contactId,
      ...(deal.companyId ? { forCompanyId: deal.companyId } : {}),
    }),
    listCompanyPickerOptions(db, { limit: 500, sort: "name", dir: "asc" }),
    deal.partnerId
      ? db
          .select({
            standingPct: partners.commissionPct,
            ownerRole: usersTable.role,
            commissionKind: partners.commissionKind,
            commissionPct: partners.commissionPct,
            commissionFixedCentimes: partners.commissionFixedCentimes,
            commissionFixedCurrency: partners.commissionFixedCurrency,
          })
          .from(partners)
          .leftJoin(usersTable, eq(usersTable.id, partners.ownerId))
          .where(eq(partners.id, deal.partnerId))
          .limit(1)
      : Promise.resolve([]),
    deal.partnerId
      ? listPartnerPayouts(db, { dealId: deal.id, limit: PAYOUT_PAGE, offset: (payoutPage - 1) * PAYOUT_PAGE })
      : Promise.resolve({ rows: [] as Awaited<ReturnType<typeof listPartnerPayouts>>["rows"], total: 0 }),
    deal.partnerId ? getDealNetPaid(db, deal.id) : Promise.resolve([] as Awaited<ReturnType<typeof getDealNetPaid>>),
    listQuotesForDeal(db, deal.id),
    quoteRecipients(db, deal.id),
    quoteLook(db, brand ? { brandId: brand.id, brandName: brand.name, brandLogo: null } : null),
    listPriceLists(db, {}),
    listBundles(db, {}),
    getSettings(db),
    // Fennec's own record, never a call to Corsac: the page must not wait on another product, and must read
    // the same when Corsac is down.
    features.corsacPaper() ? listDealPapers(db, deal.id) : Promise.resolve([]),
    // Keyed on the viewer, not the deal: whether this rep's calls go through CloudTalk's API or the desktop
    // app.
    cloudtalkApiReady(db, user.id),
    openProposalForDeal(db, deal.id),
    listMilestones(db, { dealId: deal.id }),
    listRecordMeetings(db, { dealId: deal.id }),
    // Every move, from the audit trail. One more than the trail shows, so a long history opens at a move it
    // actually has.
    db
      .select({ id: auditEvents.id, at: auditEvents.createdAt, before: auditEvents.before, after: auditEvents.after, actorName: usersTable.name })
      .from(auditEvents)
      .leftJoin(usersTable, eq(usersTable.id, auditEvents.actorUserId))
      .where(and(eq(auditEvents.entityType, "deal"), eq(auditEvents.entityId, deal.id), eq(auditEvents.action, "deal.stage_changed")))
      .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
      .limit(TRAIL_MOVES + 1),
    // The same moves less the undone ones, from the lead's Discovery booked.
    recordCycleTimes(db, { dealId: deal.id }),
    picklistLooks(db),
    features.module("documents") ? documentsCard(db, { userId: user.id, role: user.role }, { dealId: deal.id }) : Promise.resolve([]),
    features.module("documents")
      ? listDecisions(db, { dealId: deal.id, includeSuperseded: true })
      : Promise.resolve({ rows: [], total: 0 } as Awaited<ReturnType<typeof listDecisions>>),
    features.module("documents") ? optionList(db, "document_kind") : Promise.resolve([]),
    features.module("documents") ? optionList(db, "decision_topic") : Promise.resolve([]),
    features.libraryPair() ? dealRooms(db, deal.id) : Promise.resolve([]),
  ]);
  // Asked once, and the page does not wait for it.
  const shelf = clientShelf(db, { companyId: deal.companyId, dealId: deal.id, userId: user.id });
  const signedActivity = proposal
    ? await signedActivityFor(db, deal.id, proposal.proposal.evidence.documentId)
    : null;
  const corsacOrigin = env().CORSAC_ORIGIN?.replace(/\/$/, "");
  // Our own link only while the route behind it can fetch the file, which takes the pin as well as the
  // secret.
  const signedHref = signedActivity && features.corsacFiles()
    ? `/api/documents/${signedActivity}`
    : proposal?.proposal.evidence.documentId && corsacOrigin
      ? `${corsacOrigin}/documents/${proposal.proposal.evidence.documentId}`
      : null;
  const callMode = callButtonMode({ capeDial: features.capeDial(), cloudtalk: features.cloudtalk(), cloudtalkApi: canApiCall });
  const capeOrigin = withCape(callMode) ? env().CAPE_ORIGIN ?? null : null;

  // `call` names a person on the deal, or anybody who opened this deal's document (they may not be on the
  // deal yet), and never anybody else; `dial` is set when the notification's Call button was pressed.
  const dealViews = typeof sp.call === "string" ? await listDocumentViews(db, { dealId: deal.id, limit: 50 }) : [];
  const calleeId =
    typeof sp.call === "string" &&
    (sp.call === contact.id ||
      extraContacts.some((c) => c.contactId === sp.call) ||
      dealViews.some((v) => v.contactId === sp.call))
      ? sp.call
      : null;
  const [callee] = calleeId
    ? await db
        .select({
          id: contactsTable.id,
          firstName: contactsTable.firstName,
          lastName: contactsTable.lastName,
          phone: contactsTable.phone,
          directPhone: contactsTable.directPhone,
          hqPhone: contactsTable.hqPhone,
          doNotCall: contactsTable.doNotCall,
        })
        .from(contactsTable)
        .where(eq(contactsTable.id, calleeId))
        .limit(1)
    : [];
  const calleeBlocked = await blockedNumbers(db, callee ? [callee.phone, callee.directPhone, callee.hqPhone] : []);
  const calleeView = callee ? dealViews.find((v) => v.contactId === callee.id) : undefined;
  const phoneLabel = { phone: tcon("new.mobile"), directPhone: tcon("new.phoneDirect"), hqPhone: tcon("new.phoneHq") };
  const dial = await dialState(db, contact);
  const { phone: callMobile, directPhone: callDirect, hqPhone: callHq } = dial;
  const firstNumber = callMobile
    ? ({ field: "phone", e164: callMobile } as const)
    : callDirect
      ? ({ field: "directPhone", e164: callDirect } as const)
      : callHq
        ? ({ field: "hqPhone", e164: callHq } as const)
        : null;

  // Only the price lists used on this deal are fetched. A catalogue big enough to make this heavy wants a
  // search endpoint, not a longer select.
  const usedListIds = [...new Set(quotes.map((q) => q.priceListId).filter((id): id is string => id !== null))];
  const productsByList = Object.fromEntries(
    await Promise.all(usedListIds.map(async (listId) => [listId, await listPricedProducts(db, listId)] as const)),
  );

  // A quote is core; the `catalogue` module owns price lists, products and bundles. Off, only the free-typed
  // line is left: the pickers' writes land on a route the proxy refuses.
  const catalogue = features.module("catalogue");
  // A quote sent to be signed is shown on the quote itself.
  const papers = allPapers.filter((p) => quoteNoOf(p.kind) === null);
  const personOn = (id: string | null) => {
    const person = id === contact.id ? contact : extraContacts.find((c) => c.contactId === id);
    return person ? [person.firstName, person.lastName].filter(Boolean).join(" ") || person.email : null;
  };
  const signingLabels = { copyLink: t("page.quotes.copySigningLink"), copied: t("paper.copied"), clipboardRefused: t.raw("paper.clipboardRefused") as string };
  const signing = Object.fromEntries(
    allPapers.flatMap((p): Array<[string, QuoteSigning]> => {
      const no = quoteNoOf(p.kind);
      if (no === null || !p.proposalId) return [];
      return [[p.proposalId, {
        kind: p.kind, status: p.status, name: personOn(p.contactId), url: p.corsacUrl,
        sentAt: p.sentAt?.toISOString() ?? null, completedAt: p.completedAt?.toISOString() ?? null,
        labels: { ...signingLabels, kind: { [p.kind]: `${t("paper.kind.quote")} ${no}` } },
      }]];
    }),
  );
  // Drawn only where the key is set and a paper kind has a template, except for an admin, who adds the kinds
  // from it. A kind that closes the deal is not offered while the deal is in its pipeline's first stage.
  const pastFirstStage = stage.position > Math.min(...stages.map((s) => s.position));
  const paperKinds = await pipelinePaperKinds(db, deal.pipelineId);
  const paperPrepare = features.corsacPaper()
    ? paperKinds
        .filter(
          (kind) =>
            kind.active &&
            (!kind.closesDeal || pastFirstStage) &&
            kindTemplate(kind, settings.paperTemplates, brand?.slug ?? null) &&
            !papers.some((p) => p.kind === kind.key),
        )
        .map((kind) => kind.key)
    : [];
  // Nobody chose its Corsac template, or it closes the deal and this one has just begun.
  const notDrawn = paperKinds.filter((kind) => kind.active && !papers.some((p) => p.kind === kind.key) && !paperPrepare.includes(kind.key));
  const noTemplate = notDrawn.filter((kind) => !kindTemplate(kind, settings.paperTemplates, brand?.slug ?? null));
  const tooEarly = notDrawn.filter((kind) => !noTemplate.includes(kind));
  const kindList = (kinds: typeof paperKinds) => new Intl.ListFormat(locale, { type: "conjunction" }).format(kinds.map((k) => k.label));
  const showPaper = papers.length > 0 || paperPrepare.length > 0 || (features.corsacPaper() && (user.role === "admin" || notDrawn.length > 0));
  const kindWords: Record<string, string> = { ...Object.fromEntries(paperKinds.map((k) => [k.key, k.label])), quote: t("paper.kind.quote") };
  const primaryName = `${contact.firstName} ${contact.lastName}`.trim();
  const paperRows: PaperCardRow[] = papers.map((p) => {
    const quote = p.proposalId ? quotes.find((q) => q.id === p.proposalId) : undefined;
    return {
      id: p.id,
      kind: p.kind,
      line: p.templateId ? subjectFactOf(fieldMapFor(settings.paperFields, p.templateId)) : "scope",
      status: p.status,
      error: p.error,
      corsacUrl: p.corsacUrl,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
      preparedAt: p.preparedAt?.toISOString() ?? null,
      sentAt: p.sentAt?.toISOString() ?? null,
      completedAt: p.completedAt?.toISOString() ?? null,
      failedAt: p.failedAt?.toISOString() ?? null,
      subject: p.subject,
      subjectConfidence: p.subjectConfidence,
      subjectEvidence: p.subjectEvidence,
      subjectOverride: p.subjectOverride,
      sentSubject: p.sentSubject,
      filled: PAPER_FACTS.filter((fact) => p.prefill[fact] && fact !== "purpose" && fact !== "scope").map((fact) =>
        t(`paper.facts.${fact}`),
      ),
      counterparty: p.prefill.signatory_name ?? (p.contactId === contact.id ? primaryName : null),
      quote:
        quote?.quoteNo != null
          ? { quoteNo: quote.quoteNo, currency: quote.currency, status: quote.status, lines: quote.lines.length }
          : null,
      stale: isStaleDraft(p, settings.paperStaleDays),
    };
  });

  // Whole days between two plain dates, at UTC midnight on each side so no DST hour can move the answer by
  // one.
  const daysToClose = deal.expectedClose
    ? Math.round((Date.parse(`${deal.expectedClose}T00:00:00Z`) - Date.parse(`${todayIso()}T00:00:00Z`)) / DAY_MS)
    : null;
  const daysToWinback = deal.suggestedWinbackDate
    ? Math.round((Date.parse(`${deal.suggestedWinbackDate}T00:00:00Z`) - Date.parse(`${todayIso()}T00:00:00Z`)) / DAY_MS)
    : null;
  // The stamp can be missing on a deal created straight into a won stage (`createDeal` only stamps
  // `lostAt`), so nothing may assume a date.
  const closedAt = deal.wonAt ?? deal.lostAt;
  const cycleDays = closedAt ? Math.round((closedAt.getTime() - deal.createdAt.getTime()) / DAY_MS) : null;
  // By the stage's own probability, and the commission Overview estimates on it. Integer centimes
  // throughout, never across currencies.
  const weightedValue =
    deal.valueCentimes !== null && stage.probability !== null
      ? (deal.valueCentimes * BigInt(stage.probability)) / 100n
      : null;
  const commissionPct = settings.expectedCommissionPct;
  const expectedCommission = weightedValue !== null && commissionPct !== null ? percentOf(weightedValue.toString(), commissionPct) : null;
  const money = (centimes: bigint | string | null) => (centimes === null ? tp("notSet") : formatCentimes(centimes, deal.currency));

  // An archived stage is on the journey only where this deal went through it; it is never offered as a move.
  const visited = new Set(moveRows.flatMap((m) => [stageIdOf(m.before), stageIdOf(m.after)]));
  const journey = dealJourney({
    stages: stages.filter((s) => !s.archivedAt || visited.has(s.id)).map((s) => ({ ...s, archived: Boolean(s.archivedAt) })),
    moves: moveRows.map((m) => ({ id: m.id, at: m.at, from: stageIdOf(m.before), to: stageIdOf(m.after) ?? "", actorName: m.actorName })),
    createdAt: deal.createdAt,
    currentStageId: deal.stageId,
  });
  const stageName = new Map(stages.map((s) => [s.id, s.name]));
  const steps: JourneyStepView[] = journey.steps.map((step) => {
    const s = stages.find((x) => x.id === step.stage)!;
    return {
      id: s.id,
      name: s.name,
      weight: s.probability,
      state: step.state,
      meta: step.visit
        ? step.state === "current"
          ? tr("journey.since", { date: formatDate(step.visit.at, locale), dwell: dwellLabel(step.visit.dwellMs) })
          : `${formatDate(step.visit.at, locale)} · ${dwellLabel(step.visit.dwellMs)}`
        : step.state === "skipped"
          ? tr("journey.skipped")
          : null,
      lostHere: journey.lostFrom === s.id,
    };
  });
  const outcome = journey.outcome
    ? {
        state: journey.outcome.won ? ("won" as const) : ("lost" as const),
        label: stageName.get(journey.outcome.stageId) ?? stage.name,
        meta: formatDate(closedAt ?? journey.outcome.at, locale),
      }
    : { state: "open" as const, label: tp("journey.outcome"), meta: null };
  const lastMove = moveRows[0];
  const lostFromName = journey.lostFrom ? stageName.get(journey.lostFrom) ?? null : null;

  const metrics: Metric[] =
    deal.status === "open"
      ? [
          {
            key: "value",
            label: tp("summary.value"),
            icon: Banknote,
            value: money(deal.valueCentimes),
            hint: deal.valueCentimes !== null ? null : tp("summary.noValueHint"),
          },
          {
            key: "weighted",
            label: tp("summary.weighted"),
            icon: Scale,
            value: money(weightedValue),
            hint:
              stage.probability === null
                ? tp("summary.noWeight")
                : tp("summary.weightedHint", { pct: stage.probability }),
          },
          // No rate on the instance: no estimate to show.
          ...(commissionPct === null
            ? []
            : [
                {
                  key: "commission",
                  label: tp("summary.commission"),
                  icon: Percent,
                  value: money(expectedCommission),
                  hint: tp("summary.commissionHint", { pct: commissionPct }),
                },
              ]),
          {
            key: "close",
            label: tp("summary.close"),
            icon: CalendarClock,
            value: deal.expectedClose ? formatDate(deal.expectedClose, locale) : tp("notSet"),
            hint:
              daysToClose === null
                ? tp("summary.noCloseHint")
                : daysToClose < 0
                  ? tp("summary.closePassed", { count: -daysToClose })
                  : tp("summary.closeIn", { count: daysToClose }),
            warn: daysToClose !== null && daysToClose < 0,
          },
          {
            key: "inStage",
            label: tr("inStage"),
            icon: Timer,
            value: dwellLabel(Date.now() - deal.stageEnteredAt.getTime()),
            hint: tr("inStageHint", { date: formatDate(deal.stageEnteredAt, locale) }),
          },
        ]
      : [
          {
            key: "value",
            label: deal.status === "won" ? tp("summary.wonValue") : tp("summary.lostValue"),
            icon: Banknote,
            value: money(deal.valueCentimes),
            hint: null,
          },
          {
            key: "closed",
            label: deal.status === "won" ? tp("summary.wonOn") : tp("summary.lostOn"),
            icon: deal.status === "won" ? CalendarCheck : CalendarX,
            value: closedAt ? formatDate(closedAt, locale) : tp("notSet"),
            hint: closedAt ? timeAgo(closedAt, locale) : tp("summary.noCloseStamp"),
          },
          deal.status === "won"
            ? {
                key: "cycle",
                label: tp("summary.cycle"),
                icon: Timer,
                value: cycleDays !== null ? tp("summary.days", { count: cycleDays }) : tp("notSet"),
                hint: tp("summary.openedOn", { date: formatDate(deal.createdAt, locale) }),
              }
            : {
                key: "lostAt",
                label: tp("summary.lostAt"),
                icon: Flag,
                value: lostFromName ?? tp("summary.lostAtUnknown"),
                text: true,
                hint: cycleDays !== null ? `${tp("summary.days", { count: cycleDays })} · ${tp("summary.openedOn", { date: formatDate(deal.createdAt, locale) })}` : tp("summary.lostAtHint"),
              },
          ...(deal.status === "won"
            ? fieldShown(settings.hiddenFields, "deal", "agreedStartAt")
              ? [
                  {
                    key: "start",
                    label: tp("summary.start"),
                    icon: Rocket,
                    value: deal.agreedStartAt ? formatDateTime(deal.agreedStartAt, locale) : tp("notSet"),
                    hint: tp("summary.startHint"),
                  },
                ]
              : []
            : [
                {
                  key: "lostReason",
                  label: tp("summary.lostReason"),
                  icon: MessageSquareWarning,
                  value: deal.lostReason ? (
                    <span className="line-clamp-2" title={lostReasonText(deal.lostReason)!}>
                      {lostReasonText(deal.lostReason)}
                    </span>
                  ) : (
                    tp("summary.lostAtUnknown")
                  ),
                  text: true,
                  hint: null,
                  href: "#winback",
                },
                {
                  key: "winback",
                  label: tp("summary.winback"),
                  icon: CalendarClock,
                  value: deal.suggestedWinbackDate ? formatDate(deal.suggestedWinbackDate, locale) : tp("summary.noWinback"),
                  hint:
                    daysToWinback === null
                      ? tp("summary.winbackHint")
                      : daysToWinback < 0
                        ? tp("summary.winbackLate", { count: -daysToWinback })
                        : tp("summary.closeIn", { count: daysToWinback }),
                  warn: daysToWinback !== null && daysToWinback < 0,
                  href: "#next-steps",
                },
              ]),
        ];

  // A deal's lead source is the one on the lead it was converted from: read through, never stored on the
  // deal.
  const originLeadSource = originLead && leadSourceLabel(originLead.leadSource, settings.leadSources, tl, looks);
  const actorNames = new Map(users.map((u) => [u.id, u.name]));
  const ownerAvatar = personAvatar(null, users.find((u) => u.id === owner?.id)?.email, settings.gravatarPhotos);
  const pulseOrigin = env().PULSE_HANDOFF_URL?.replace(/\/$/, "");
  const logo = company ? companyLogo(company.brandKit) : null;
  const today = businessDateString();

  const owners = users.filter((u) => u.kind === "person" || u.id === owner?.id).map((u) => ({ id: u.id, name: u.name }));
  const shown = (object: string, key: string) => fieldShown(settings.hiddenFields, object, key);
  const editForm = (
    <DealEditForm
      dealId={deal.id}
      hidden={settings.hiddenFields}
      required={requiredKeys(
        settings.requiredFields,
        "deal",
        deal.stageId,
        [...stages].sort((a, b) => a.position - b.position).filter((s) => !s.isLost).map((s) => s.id),
      )}
      defaults={{
        title: deal.title,
        value: deal.valueCentimes !== null ? (Number(deal.valueCentimes) / 100).toString() : "",
        currency: deal.currency,
        ownerId: owner?.id ?? "",
        expectedClose: deal.expectedClose ?? "",
        location: deal.location ?? "",
        companyId: deal.companyId ?? "",
        agreedStartAt: deal.agreedStartAt?.toISOString() ?? "",
      }}
      users={owners}
      companies={companyOptions}
      // The deal's own currency stays offered even when the workspace stopped using it: otherwise the <select>
      // lands on the first option and re-denominates it on the next save.
      currencies={settings.currencies.includes(deal.currency) ? settings.currencies : [deal.currency, ...settings.currencies]}
    />
  );
  const editDialog = (label: string) => (
    <Popup label={label} title={tp("editTitle")} description={tp("editHint")} dialogSize="lg">
      {editForm}
    </Popup>
  );

  const callLabel = tp("call", { name: contact.firstName });
  const call = firstNumber ? (
    callMode === "off" ? (
      <a href={`tel:${firstNumber.e164}`} className={buttonClass({ variant: "primary" })}>
        <Phone className="size-4" aria-hidden />
        {callLabel}
      </a>
    ) : (
      <CallButton contactId={contact.id} field={firstNumber.field} e164={firstNumber.e164} mode={callMode} capeOrigin={capeOrigin} label={callLabel} />
    )
  ) : null;
  const logActivity = (size: "default" | "sm") => (
    <Popup
      label={tp("logActivity")}
      icon={<NotebookPen className={size === "sm" ? "size-3.5" : "size-4"} aria-hidden />}
      size={size}
      title={tp("logActivity")}
      description={tp("logActivityHint")}
    >
      <Composer contactId={contact.id} dealId={deal.id} dialog />
    </Popup>
  );

  const winbackForm = (focusDate = false) => (
    <WinbackForm
      focusDate={focusDate}
      dealId={deal.id}
      defaults={{
        lostReason: lostReasonText(deal.lostReason) ?? "",
        detailedExplanation: deal.detailedExplanation ?? "",
        objections: deal.objections ?? "",
        competitor: deal.competitor ?? "",
        previousProposal: deal.previousProposal ?? "",
        whatWouldChange: deal.whatWouldChange ?? "",
        suggestedWinbackDate: deal.suggestedWinbackDate ?? "",
      }}
    />
  );
  const winbackDialog = (label: string) => (
    <Popup label={label} icon={<CalendarClock className="size-4" aria-hidden />} size="default" title={tw("card.title")} description={tw("card.hint")} dialogSize="lg">
      {winbackForm(true)}
    </Popup>
  );
  const lostLine = deal.lostReason
    ? tp("next.lostBecause", { date: closedAt ? formatDate(closedAt, locale) : tp("notSet"), reason: lostReasonText(deal.lostReason)! })
    : tp("next.lostOn", { date: closedAt ? formatDate(closedAt, locale) : tp("notSet") });
  const winbackAttention: Attention | null =
    deal.status !== "lost"
      ? null
      : daysToWinback === null
        ? { key: "winback", title: tp("next.winbackUnset"), hint: `${lostLine} ${tp("next.winbackUnsetHint", { name: contact.firstName })}`, action: winbackDialog(tp("next.setWinback")) }
        : {
            key: "winback",
            title:
              daysToWinback < 0
                ? tp("next.winbackLate", { name: contact.firstName, count: -daysToWinback })
                : daysToWinback <= settings.winbackDueDays
                  ? tp("next.winbackDue", { name: contact.firstName, count: daysToWinback })
                  : tp("next.winbackPlanned", { date: formatDate(deal.suggestedWinbackDate, locale) }),
            hint: `${tp("next.winbackOn", { date: formatDate(deal.suggestedWinbackDate, locale) })} ${lostLine}`,
            action: (
              <>
                {daysToWinback <= settings.winbackDueDays ? call : null}
                {winbackDialog(tp("next.changeWinback"))}
              </>
            ),
          };

  // "Renews on" is offered for a fortnight after the win, and kept in Details after that, so one that never
  // renews is not asked about for ever.
  const renews = deal.status === "won" && fieldShown(settings.hiddenFields, "deal", "renewsOn");
  const askRenewal = !deal.renewsOn && fieldShown(settings.hiddenFields, "deal", "renewsOn");
  const renewsDialog = (label: string) => (
    <Popup label={label} icon={<CalendarClock className="size-4" aria-hidden />} title={tp("renews.title")} description={tp("renews.hint")}>
      <RenewsForm dealId={deal.id} renewsOn={deal.renewsOn ?? ""} />
    </Popup>
  );
  // The next opportunity with them, begun from this one: its first stage, due on the day this one renews.
  const dealFields = renews && deal.renewsOn ? await activeCustomFields(db, "deal") : [];
  const startRenewal = !pipeline.archivedAt && deal.renewsOn ? (
    <Popup label={tp("renews.start")} title={tp("renews.start")} description={tp("renews.startHint")} dialogSize="lg">
      <NewDealForm
        from={{
          title: tp("renews.newTitle", { title: deal.title }),
          value: deal.valueCentimes !== null ? (Number(deal.valueCentimes) / 100).toString() : "",
          currency: deal.currency,
          ownerId: owner?.id ?? user.id,
          expectedClose: deal.renewsOn,
          location: deal.location,
        }}
        defaultContactId={contact.id}
        contacts={[{ id: contact.id, label: `${contact.firstName} ${contact.lastName}`.trim() + (company ? `, ${company.name}` : "") }]}
        pipelines={[{ id: pipeline.id, name: pipeline.name, stages: stages.filter((s) => !s.isWon && !s.isLost && !s.archivedAt).map((s) => ({ id: s.id, name: s.name })) }]}
        users={owners}
        currencies={settings.currencies.includes(deal.currency) ? settings.currencies : [deal.currency, ...settings.currencies]}
        defaultCurrency={settings.defaultCurrency}
        customFields={dealFields}
        rules={settings.requiredFields}
        hidden={settings.hiddenFields}
      />
    </Popup>
  ) : null;
  const renewsAttention: Attention[] =
    renews && !deal.renewsOn && deal.wonAt && Date.now() - deal.wonAt.getTime() < 14 * DAY_MS
      ? [{ key: "renews", title: tp("renews.ask"), hint: tp("renews.hint"), action: renewsDialog(tp("renews.set")) }]
      : [];

  const attention: Attention[] = winbackAttention
    ? [winbackAttention]
    : deal.status === "open"
      ? [
          ...(daysToClose !== null && daysToClose < 0
            ? [
                {
                  key: "close",
                  title: tp("next.closePassed"),
                  hint: tp("next.closePassedHint", { date: formatDate(deal.expectedClose, locale), count: -daysToClose }),
                  action: editDialog(tp("next.changeDate")),
                },
              ]
            : []),
          ...paperRows.flatMap((p): Attention[] => {
            if (p.kind === "quote") return [];
            const kind = kindWords[p.kind] ?? p.kind;
            if (p.status === "draft")
              return [
                {
                  key: p.id,
                  title: tp("next.paperDraft", { kind }),
                  hint: tp("next.paperDraftHint", { date: formatDate(p.preparedAt ?? p.createdAt, locale), card: paperTitle }),
                  action: { href: "#paper", label: tp("next.openPaper", { card: paperTitle }) },
                },
              ];
            if (p.status === "sent")
              return [
                {
                  key: p.id,
                  title: tp("next.paperOut", { kind }),
                  hint: tp("next.paperOutHint", { date: formatDate(p.sentAt, locale), card: paperTitle }),
                  action: { href: "#paper", label: tp("next.openPaper", { card: paperTitle }) },
                },
              ];
            return [];
          }),
        ]
      : renewsAttention;

  const stepItems = await pipelineSteps(db, deal.pipelineId);
  const listedKeys = new Set(stepItems.filter((i) => i.active).map((i) => i.key));
  const milestoneLines = stepLines(milestones.filter((r) => listedKeys.has(r.step)));
  const milestoneSteps: MilestoneView[] = stepItems.filter((i) => i.active).map(({ key: step, label }) => {
    const lines = milestoneLines.filter((l) => l.row.step === step);
    const counting = lines.find((l) => !l.row.voided);
    const voided = lines.find((l) => l.row.voided);
    return {
      step,
      label,
      reached: counting
        ? {
            at: new Date(counting.row.happenedAt).toISOString(),
            date: formatDate(counting.row.happenedAt, locale),
            proof: tm.has(`proofs.${counting.row.proof}`) ? tm(`proofs.${counting.row.proof}`) : counting.row.proof,
            more: lines.reduce((n, l) => n + l.more + 1, 0) - 1,
            ids: counting.ids,
          }
        : null,
      voided: voided ? { date: formatDate(voided.row.happenedAt, locale), reason: voided.row.voidReason } : null,
    };
  });

  // Every link that re-reads the page keeps the rest of its query string. Not the people search: it opens
  // the Add dialog on arrival.
  const keep = {
    po: payoutPage > 1 ? payoutPage : undefined,
    call: typeof sp.call === "string" ? sp.call : undefined,
    dial: typeof sp.dial === "string" ? sp.dial : undefined,
  };
  const activityFilter = enumParam(sp.activity, ACTIVITY_GROUPS) ?? null;
  const activityHref = (group: string) =>
    hrefWith(`/deals/${deal.id}`, {
      ...keep,
      t: activityPages > 1 ? String(activityPages) : undefined,
      activity: group === "all" ? undefined : group,
    });
  const moreHref = hrefWith(`/deals/${deal.id}`, { ...keep, t: String(activityPages + 1), activity: activityFilter ?? undefined });

  const peopleLabels = {
    alsoOn: t("detail.alsoOn"),
    add: t("detail.addPerson"),
    addTitle: t("detail.addPersonTitle"),
    choose: t("detail.choosePerson"),
    save: t("detail.addPersonSave"),
    remove: t("detail.removePerson"),
    removeConfirm: t("detail.removePersonConfirm"),
    empty: t("detail.noExtraPeople"),
    sameCompany: t("detail.sameCompany"),
    everyoneElse: t("detail.everyoneElse"),
    search: t("detail.searchPeople"),
    searchGo: t("detail.searchPeopleGo"),
    truncated: t("detail.tooManyPeople"),
    noMatch: t("detail.noPeopleMatch"),
  };
  const linkedin = externalHref(contact.linkedinUrl);
  const face = <CompanyMark name={company?.name ?? deal.title} image={logo} size="md" />;
  const layout = layoutFor(settings.recordLayout, await ownRecordLayout(db, user.id), "deal");
  const editing = sp.customise === "1";
  return (
    <ModalRecord face={face} name={deal.title}>
    <div className="mx-auto w-full max-w-[1360px] space-y-6">
      <HeadBand composition="record">
        <Link href="/deals" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-accent-700">
          <ArrowLeft size={14} aria-hidden />
          {t("detail.breadcrumb")}
        </Link>

        <RecordHeader
          kind="deal"
          face={face}
          title={deal.title}
          favourite={deal.id}
          badges={testRecord ? <TestBadge /> : null}
          subtitle={
            <>
              {company ? (
                <Link href={`/companies/${company.id}`} className="font-medium text-foreground hover:text-accent-700">
                  {company.name}
                </Link>
              ) : null}
              {/* So a line that wraps never leaves a separator hanging at its end. */}
              <span className="inline-flex items-center gap-1">
                <UserRound size={13} aria-hidden />
                <span>
                  <Link href={`/contacts/${contact.id}`} className="hover:text-accent-700">
                    {primaryName || contact.email}
                  </Link>
                  {contact.jobTitle && shown("contact", "jobTitle") ? `, ${contact.jobTitle}` : null}
                </span>
              </span>
              {deal.location && shown("deal", "location") ? (
                <span className="inline-flex items-center gap-1">
                  <MapPin size={13} aria-hidden />
                  {deal.location}
                </span>
              ) : null}
            </>
          }
          actions={
            <>
              {call}
              {contact.email ? (
                <a href={`mailto:${contact.email}`} className={buttonClass()}>
                  <Mail className="size-4" aria-hidden />
                  {tp("email", { name: contact.firstName })}
                </a>
              ) : null}
              <OfferMeeting record={{ kind: "deal", id: deal.id }} />
              {logActivity("default")}
              <Popup size="default" label={tc("edit")} title={tp("editTitle")} description={tp("editHint")} dialogSize="lg">
                {editForm}
              </Popup>
              {/* A test only through its company: the menu links to the company, where the flag is cleared. */}
              <EditLayoutButton href={`/deals/${deal.id}`} editing={editing} />
              <RecordMenu
                kind="deal"
                id={deal.id}
                admin={user.role === "admin"}
                isTest={deal.isTest}
                flaggedCompany={testRecord && !deal.isTest && company ? { id: company.id, name: company.name } : null}
                canDelete={user.role === "admin"}
              />
            </>
          }
          facts={
            <>
              <OwnerPicker
                assign={assignDealOwnerAction.bind(null, deal.id)}
                owner={owner ? { id: owner.id, name: owner.name, image: ownerAvatar } : null}
                people={owners}
                label={tp("details.owner")}
                unassigned={tl("unassigned")}
              />
              <span>{pipeline.name}</span>
              <span>{tp("openedAgo", { ago: timeAgo(deal.createdAt, locale) })}</span>
              <NextMeeting contactId={contact.id} dealId={deal.id} />
              {deal.status === "open" ? (
                <WarmthBadge
                  score={deal.warmthScore}
                  band={warmthBand(deal.warmthScore, settings.dealWarmthBands)}
                  idleDays={deal.idleDays}
                  labels={{
                    warm: tc("warmth.warm"),
                    cooling: tc("warmth.cooling"),
                    cold: tc("warmth.cold"),
                    idle: tc("warmth.idleDays", { count: deal.idleDays }),
                  }}
                />
              ) : null}
              {dial.doNotCall ? <Badge tone="serious">{dial.flaggedBy ? tl("detail.flaggedDoNotCall", { provider: dial.flaggedBy }) : tl("detail.doNotCall")}</Badge> : null}
              {dial.switchboardRefused ? <Badge tone="serious">{tl("detail.switchboardDoNotCall")}</Badge> : null}
              {dial.notFor.length ? <Badge tone="serious">{tl("detail.clientDoNotCall", { clients: dial.notFor.join(", ") })}</Badge> : null}
              {deal.pulseDiscoveryChannelId && pulseOrigin ? (
                <a
                  href={`${pulseOrigin}/console/discovery/${deal.pulseDiscoveryChannelId}`}
                  target="_blank"
                  rel="noreferrer"
                  title={deal.pulseHandoffAt ? t("detail.pulseHandoffAt", { date: formatDate(deal.pulseHandoffAt, locale) }) : undefined}
                  className="inline-flex items-center gap-1 font-medium text-accent-700 hover:underline"
                >
                  {t("detail.openPulseDiscovery")}
                  <ArrowUpRight size={13} aria-hidden />
                </a>
              ) : deal.pulseCompanyId ? (
                <Badge tone="accent">{t("detail.handedToPulse")}</Badge>
              ) : null}
            </>
          }
          chips={
            contact.email || contact.phone || contact.directPhone || contact.hqPhone || linkedin ? (
              <ContactChips
                contactId={contact.id}
                email={contact.email}
                numbers={[
                  { field: "phone", icon: Smartphone, label: tcon("new.mobile"), value: contact.phone, e164: callMobile },
                  { field: "directPhone", icon: Phone, label: tcon("new.phoneDirect"), value: contact.directPhone, e164: callDirect },
                  { field: "hqPhone", icon: Building2, label: tcon("new.phoneHq"), value: contact.hqPhone, e164: callHq },
                ]}
                linkedin={linkedin ? { href: linkedin, label: tcon("detail.linkedin") } : null}
                callMode={callMode}
                capeOrigin={capeOrigin}
              />
            ) : null
          }
          journey={{
            title: tr("journey.title"),
            note:
              lastMove && stageIdOf(lastMove.after) === deal.stageId
                ? lastMove.actorName
                  ? tr("journey.setBy", { stage: stage.name, when: formatDateTime(lastMove.at, locale), who: lastMove.actorName })
                  : tr("journey.setByAuto", { stage: stage.name, when: formatDateTime(lastMove.at, locale), source: tl("detail.source.system") })
                : tr("journey.sinceOnly", { stage: stage.name, when: formatDate(deal.stageEnteredAt, locale) }),
            body: (
              <StageMover
                dealId={deal.id}
                dealName={deal.title}
                askRenewal={askRenewal}
                currentStageId={deal.stageId}
                stages={stages.filter((s) => !s.archivedAt).map((s) => ({ id: s.id, name: s.name, position: s.position, isWon: s.isWon, isLost: s.isLost }))}
                steps={steps}
                outcome={outcome}
                lostReasons={offeredOptions(lostItems)}
                editLostReasons={user.role === "admin" ? <EditOptionList list="lost_reason" title={t("lostReasons")} items={lostItems} /> : undefined}
                history={
                  <StageTrail
                    autoLabel={tl("detail.trailAuto")}
                    items={journey.trail.map((step, i) => ({
                      key: `${step.stage}-${i}`,
                      label: stageName.get(step.stage) ?? step.stage,
                      dwell: dwellLabel(step.dwellMs),
                      dwellMs: step.dwellMs,
                      at: step.at,
                      by: step.truncated || step.origin ? null : (step.actorName ?? tl("detail.source.system")),
                      auto: false,
                      machine: !step.actorName,
                      note: step.truncated ? tr("journey.earlierHidden") : step.origin ? tp("journey.opened") : undefined,
                    }))}
                  />
                }
              />
            ),
          }}
        />
      </HeadBand>

      {proposal ? (
        <WinProposal
          proposalId={proposal.proposal.id}
          dealId={deal.id}
          headline={proposal.headline}
          toStage={proposal.toStageName}
          toWon={proposal.toWon}
          paper={proposal.paper}
          documentTitle={proposal.proposal.evidence.documentTitle ?? null}
          documentHref={signedHref}
          blocked={proposal.blocked}
          startDate={deal.agreedStartAt ? businessDateString(deal.agreedStartAt) : ""}
          pulseHandoff={features.pulseHandoff()}
          askRenewal={askRenewal}
          otherValue={quoteBesideValue(quotes, deal)}
        />
      ) : null}
      {callee ? (
        <CallNow
          contactId={callee.id}
          name={`${callee.firstName} ${callee.lastName}`.trim()}
          context={
            calleeView
              ? `Opened ${calleeView.documentTitle}, ${elapsedPhrase(calleeView.viewedAt, new Date()).toLowerCase()}.`
              : null
          }
          numbers={callableNumbers(callee, calleeBlocked).map((n) => ({ ...n, label: phoneLabel[n.field] }))}
          mode={callMode}
          capeOrigin={capeOrigin}
          // Only a view of this person on this deal may ask to dial; the server re-checks everything else when the
          // call is claimed.
          dial={typeof sp.dial === "string" && sp.dial === calleeView?.activityId ? sp.dial : null}
        />
      ) : null}

      {features.capeLink() ? <CapeWaitingNotice subject={{ dealId: deal.id }} /> : null}

      <MetricStrip label={tr("glance")} metrics={metrics} />

      {renews && deal.renewsOn ? (
        <RenewalCard
          deal={{ id: deal.id, companyId: deal.companyId, renewsOn: deal.renewsOn, since: deal.wonAt ?? deal.createdAt }}
          days={Math.round((Date.parse(`${deal.renewsOn}T00:00:00Z`) - Date.parse(`${todayIso()}T00:00:00Z`)) / DAY_MS)}
          userId={user.id}
          actions={<>{startRenewal}{renewsDialog(tp("renews.change"))}</>}
        />
      ) : null}

      <LayoutEditing editing={editing} object="deal" layout={layout} admin={user.role === "admin"} own={layout.own} modules={features.enabledModules()}>
      <RecordColumns
        work={
          recordColumn(layout, "work", {
            commitments: <RecordCommitments subject={{ dealId: deal.id }} tasks={toTaskItems(tasks, locale)} attention={attention} call={call} email={contact.email} />,

            winBack: deal.status === "lost" ? (
              <RecordCard
                id="winback"
                title={tp("winback.title")}
                head={
                  <Popup
                    variant="icon"
                    ariaLabel={tw("card.title")}
                    icon={<Pencil className="size-3.5" aria-hidden />}
                    title={tw("card.title")}
                    description={tw("card.hint")}
                    dialogSize="lg"
                  >
                    {winbackForm()}
                  </Popup>
                }
              >
                <dl className="grid gap-x-8 gap-y-4 px-5 py-4 sm:grid-cols-2">
                  {(
                    [
                      ["lostReason", lostReasonText(deal.lostReason)],
                      ["competitor", deal.competitor],
                      ["detailedExplanation", deal.detailedExplanation],
                      ["objections", deal.objections],
                      ["previousProposal", deal.previousProposal],
                      ["whatWouldChange", deal.whatWouldChange],
                    ] as const
                  ).map(([key, value]) => (
                    <div key={key} className={cx("min-w-0", (key === "detailedExplanation" || key === "whatWouldChange") && "sm:col-span-2")}>
                      <dt className="text-xs text-muted-foreground">{tw(`card.${key}`)}</dt>
                      <dd className={cx("mt-0.5 text-sm break-words whitespace-pre-wrap", !value && "text-muted-foreground")}>
                        {value || tp("winback.empty")}
                      </dd>
                    </div>
                  ))}
                </dl>
              </RecordCard>
            ) : null,

            milestones: (
              <Milestones
                dealId={deal.id}
                steps={milestoneSteps}
                isAdmin={user.role === "admin"}
                path={`/deals/${deal.id}`}
                today={today}
                zone={displayTimeZone()}
                editSteps={user.role === "admin" ? <EditOptionList list={`milestone_step:${deal.pipelineId}`} title={tm("editTitle", { pipeline: pipeline.name })} items={stepItems} /> : undefined}
              />
            ),

            meetings: meetings.meetings.length > 0 ? <RecordMeetingsCard meetings={meetings.meetings} /> : null,
            // Read from Arctic as the page opens: no copy is kept as tasks.
            agreed: <AgreedCard on={{ dealId: deal.id }} />,

            paper: showPaper ? (
              <PaperPanel
                dealId={deal.id}
                papers={paperRows}
                canPrepare={paperPrepare}
                note={
                  features.corsacPaper() && notDrawn.length > 0 ? (
                    <>
                      {tooEarly.length > 0 ? <p>{t("paper.tooEarly", { kinds: kindList(tooEarly), stage: stage.name })}</p> : null}
                      {noTemplate.length > 0 ? (
                        <p>
                          {t("paper.noTemplate", { kinds: kindList(noTemplate) })}{" "}
                          {user.role === "admin" ? <Link href="/settings/integrations#paper-templates" className="fx-link">{t("paper.chooseTemplate")}</Link> : t("paper.askManager")}
                        </p>
                      ) : null}
                    </>
                  ) : null
                }
                locale={locale}
                editKinds={
                  user.role === "admin" ? (
                    <>
                      <PaperStaleSetting days={settings.paperStaleDays} />
                      <EditOptionList
                        list={`paper_kind:${deal.pipelineId}`}
                        title={t("paper.editKinds", { pipeline: pipeline.name })}
                        items={paperKinds.map((k) => ({ key: k.key, label: k.label, position: k.position, active: k.active, role: k.closesDeal ? ("closes" as const) : null, templateId: k.templateId }))}
                      />
                    </>
                  ) : undefined
                }
                labels={{
                  title: paperTitle,
                  kind: kindWords,
                  status: {
                    preparing: t("paper.status.preparing"),
                    draft: t("paper.status.draft"),
                    sent: t("paper.status.sent"),
                    completed: t("paper.status.completed"),
                    declined: t("paper.status.declined"),
                    voided: t("paper.status.voided"),
                    expired: t("paper.status.expired"),
                    discarded: t("paper.status.discarded"),
                    failed: t("paper.status.failed"),
                  },
                  subject: { purpose: t("paper.subject.purpose"), scope: t("paper.subject.scope") },
                  evidence: t("paper.evidence"),
                  draftedAs: t("paper.draftedAs"),
                  generalWording: t("paper.generalWording"),
                  lowConfidence: t("paper.lowConfidence"),
                  filledFrom: t("paper.filledFrom"),
                  open: t("paper.open"),
                  send: t("paper.send"),
                  sendConfirm: t.raw("paper.sendConfirm") as string,
                  copyLink: t("paper.copyLink"),
                  copied: t("paper.copied"),
                  clipboardRefused: t.raw("paper.clipboardRefused") as string,
                  retry: t("paper.retry"),
                  retryDeletedConfirm: t.raw("paper.retryDeletedConfirm") as string,
                  edit: t("paper.edit"),
                  editSave: t("paper.editSave"),
                  editCancel: t("paper.editCancel"),
                  editHint: t("paper.editHint"),
                  editTitle: { purpose: t("paper.editTitle.purpose"), scope: t("paper.editTitle.scope") },
                  prepare: Object.fromEntries(paperKinds.map((k) => [k.key, t("paper.prepare", { kind: k.label })])),
                  quoteShell: t.raw("paper.quoteShell") as string,
                  quoteRemoved: t("paper.quoteRemoved"),
                  prepared: t("paper.prepared"),
                  sent: t("paper.sent"),
                  signed: t("paper.signed"),
                  failed: t("paper.failed"),
                  preparing: t("paper.preparing"),
                  stale: t("paper.stale"),
                  staleTip: t("paper.staleTip", { days: settings.paperStaleDays }),
                }}
              />
            ) : null,

            quotes: <QuotesPanel
              dealId={deal.id}
              dealCurrency={deal.currency}
              quotes={quotes}
              taxLabel={settings.quoteTaxLabel}
              priceLists={
                catalogue
                  ? quotePriceLists.map((l) => ({ id: l.id, name: l.name, currency: l.currency, isDefault: l.isDefault }))
                  : []
              }
              productsByList={catalogue ? productsByList : {}}
              bundles={catalogue ? quoteBundles.map((b) => ({ id: b.id, name: b.name })) : []}
              statuses={[...QUOTE_STATUSES]}
              locale={locale}
              today={todayIso()}
              send={{
                to: quoteTo,
                off: features.email() ? null : MAIL_OFF_COPY,
                pdf: features.quotePdf(),
                sign: quoteSigning(),
                replyTo: user.email,
                sender: user.name,
                seller: seller.name ?? brand?.name ?? "",
              }}
              signing={signing}
              otherValue={quoteBesideValue(quotes, deal)}
            />,

            // This opportunity's documents, and the decisions that apply to it, its company's and every client's. With
            // client documents in Library, the client's space there and no upload the service would refuse.
            documents: !features.module("documents") ? null : settings.clientDocumentsIn === "library" && deal.companyId ? (
              <ClientSpaceCard canMove={user.role === "admin"} spaceUrl={clientSpaceUrl(deal.companyId)} items={documentItems(documentRows, namesOf(kindItems))} inSpace={<ClientSpacePages shelf={shelf} />} />
            ) : (
              <DocumentsCard
                companyId={deal.companyId ?? null}
                dealId={deal.id}
                items={documentItems(documentRows, namesOf(kindItems))}
                kinds={pickerOptions(kindItems)}
                editKinds={user.role === "admin" ? <EditOptionList list="document_kind" title="Document kinds" items={kindItems} /> : undefined}
                people={[
                  { contactId: contact.id, name: primaryName || contact.email || "?", email: contact.email },
                  ...extraContacts.map((c) => ({
                    contactId: c.contactId,
                    name: [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email || "?",
                    email: c.email,
                  })),
                ]}
              />
            ),

            room: newRoomUrl(deal.id) ? <RoomCard visited={rooms} shelf={shelf} newRoomUrl={newRoomUrl(deal.id)!} /> : null,

            decisions: features.module("documents") ? (
              <DecisionsCard
                subject={deal.companyId ? { dealId: deal.id } : null}
                page="deal"
                items={decisionItems(decisionRows.rows, namesOf(topicItems))}
                topics={pickerOptions(topicItems)}
                editTopics={user.role === "admin" ? <EditOptionList list="decision_topic" title="Decision topics" items={topicItems} /> : undefined}
                members={users.filter((u) => u.kind === "person").map((u) => u.name)}
                me={user.name}
              />
            ) : null,
            // The project made when it was won, and its company's open work in Sechura, while the two are linked.
            sechura: features.sechuraWork() ? <WorkCard companyId={deal.companyId} dealId={deal.id} userId={user.id} /> : null,
          }, editing)
        }
        facts={
          recordColumn(layout, "facts", {
            details: <RecordCard
              title={tp("details.title")}
              head={
                <Popup variant="icon" ariaLabel={tp("editTitle")} icon={<Pencil className="size-3.5" aria-hidden />} title={tp("editTitle")} description={tp("editHint")} dialogSize="lg">
                  {editForm}
                </Popup>
              }
            >
              <Facts>
                <Fact label={tp("details.pipeline")}>
                  {pipeline.name}
                  <span className="block text-xs font-normal text-muted-foreground">{brand.name}</span>
                </Fact>
                <Fact label={tp("details.company")}>
                  {company ? (
                    <Link href={`/companies/${company.id}`} className="inline-flex items-center gap-1.5 hover:text-accent-700">
                      <CompanyMark name={company.name} image={logo} size="xs" />
                      {company.name}
                    </Link>
                  ) : (
                    <Unset>{t("detail.noCompany")}</Unset>
                  )}
                </Fact>
                <Fact label={tp("details.expectedClose")}>
                  {deal.expectedClose ? formatDate(deal.expectedClose, locale) : <Unset>{tp("notSet")}</Unset>}
                </Fact>
                {/* Hideable like any field, but never while the Pulse handoff sends it. */}
                {shown("deal", "agreedStartAt") ? (
                  <Fact
                    label={tp("details.agreedStart")}
                    menu={
                      user.role === "admin" && !features.pulseHandoff() ? (
                        <FieldMenu
                          label={tp("details.agreedStart")}
                          settings="/settings/customize?object=deals"
                          hide={{
                            run: setFieldHiddenAction.bind(null, "deal", "agreedStartAt", true),
                            message: "It leaves the opportunity pages and the forms for the whole team. The values are kept, and Settings brings it back.",
                          }}
                        />
                      ) : undefined
                    }
                  >
                    {deal.agreedStartAt ? (
                      <>
                        {formatDateTime(deal.agreedStartAt, locale)}
                        <span className="block text-xs font-normal text-muted-foreground">{businessTimeZone()}</span>
                      </>
                    ) : (
                      <Unset>{tp("notSet")}</Unset>
                    )}
                  </Fact>
                ) : null}
                {/* Once it has a day, the renewal is a card of its own, with the way to change it. */}
                {renews && !deal.renewsOn ? (
                  <Fact label={tp("renews.label")}>
                    <span className="flex flex-wrap items-center justify-end gap-2">
                      <Unset>{tp("notSet")}</Unset>
                      {renewsDialog(tp("renews.set"))}
                    </span>
                  </Fact>
                ) : null}
                {shown("deal", "location") ? <Fact label={tp("details.region")}>{deal.location ?? <Unset>{tp("notSet")}</Unset>}</Fact> : null}
                <Fact label={tp("details.opened")}>{formatDate(deal.createdAt, locale)}</Fact>
                {originLead ? (
                  <Fact label={t("detail.fromLead")}>
                    <Link href={`/leads/${originLead.id}`} className="inline-flex items-center gap-1 text-accent-700 hover:underline">
                      {t("detail.capturedOn", { date: formatDate(originLead.createdAt, locale) })}
                      <ArrowUpRight size={13} aria-hidden />
                    </Link>
                    {originLeadSource ? (
                      <span className="block text-xs font-normal text-muted-foreground">
                        {tl("new.leadSource")}: {originLeadSource}
                      </span>
                    ) : null}
                  </Fact>
                ) : null}
                {deal.pulseHandoffAt ? (
                  <Fact label={tp("details.pulse")}>{t("detail.pulseHandoffAt", { date: formatDate(deal.pulseHandoffAt, locale) })}</Fact>
                ) : null}
              </Facts>
            </RecordCard>,

            customFields: (
              <FieldsCard
                entity="deal"
                recordId={deal.id}
                values={deal.customFields}
                admin={user.role === "admin"}
                builtin={[{ key: "title", value: deal.title, action: patchDealFieldAction.bind(null, deal.id, "title") }]}
              />
            ),

            stageTimes: cycle ? <StageTimesCard cycle={cycle} locale={locale} /> : null,

            people: <RecordCard
              id="also-on"
              title={tp("people.title")}
              head={<AddDealPerson dealId={deal.id} options={picker.options} search={peopleQuery} truncated={picker.truncated} labels={peopleLabels} />}
            >
              <div className="px-5 py-4">
                <Person
                  name={primaryName || contact.email || "?"}
                  image={personAvatar(contact.avatarUrl, contact.email)}
                  hue={personHue(contact.id)} person={contact.id}
                  size="md"
                  detail={contact.jobTitle}
                  className="text-sm"
                >
                  <Link href={`/contacts/${contact.id}`} className="font-semibold text-foreground hover:text-accent-700 hover:underline">
                    {primaryName || contact.email}
                  </Link>
                </Person>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <Badge tone="accent">{tp("people.main")}</Badge>
                  <SourceBadge source={contact.source} label={tc(`sources.${contact.source}`)} />
                </div>
              </div>
              <div className="border-t border-border/60 px-5 py-4">
                <h3 className="mb-3 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{t("detail.alsoOn")}</h3>
                <DealPeopleList
                  dealId={deal.id}
                  people={extraContacts.map((c) => ({
                    contactId: c.contactId,
                    name: [c.firstName, c.lastName].filter(Boolean).join(" ") || "(no name)",
                    jobTitle: c.jobTitle,
                    email: c.email,
                    leadId: c.leadId,
                  }))}
                  labels={peopleLabels}
                />
              </div>
            </RecordCard>,

            partner: features.module("partners") ? (
              <PartnerCard
                deal={deal}
                canConfirmSplit={user.role === "admin" || deal.ownerId === user.id}
                attribution={attribution}
                pool={settings.partnerCommissionPoolPct}
                poolSplit={settings.partnerPoolSplit}
                referralMonths={settings.referralPeriodMonths}
                partnerMeta={partnerMetaRows[0] ?? null}
                payouts={payouts}
                netPaid={dealNetPaid}
                payoutPage={payoutPage}
                payoutPageSize={PAYOUT_PAGE}
                locale={locale}
              />
            ) : null,

            // What Swift knows of this opportunity and its people, asked behind the card's own skeleton.
            swift: features.growthLink() ? <SwiftRecordCard subject={{ dealId: deal.id }} userId={user.id} /> : null,

            google: features.mailSync() ? <GooglePanel dealId={deal.id} /> : null,
          }, editing)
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
          />
        }
      />
      </LayoutEditing>
    </div>
    </ModalRecord>
  );
}
