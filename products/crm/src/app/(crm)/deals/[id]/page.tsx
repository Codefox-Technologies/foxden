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
import { requireUser } from "@/lib/session";
import { offeredOptions, optionList } from "@/modules/settings/option-lists";
import { EditOptionList } from "@/components/edit-option-list";
import { formatCentimes } from "@/common/money";
import { externalHref } from "@/lib/utils";
import { auditEvents, contacts as contactsTable, pipelineStages, users as usersTable } from "@/db/schema";
import { normalizePhone } from "@/common/normalize";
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
import { aiReady } from "@/modules/llm/client";
import { requiredKeys } from "@/modules/data-model/required-fields";
import { fieldShown } from "@/modules/data-model/hidden-fields";
import { FieldMenu } from "@/components/record/field-menu";
import { setFieldHiddenAction } from "../../settings/customize/actions";
import { GooglePanel } from "@/components/google-panel";
import { personAvatar } from "@/modules/contacts/avatar";
import { companyLogo } from "@/modules/brand-kit/logo";
import { percentOf } from "@/modules/reporting/sales-overview";
import { recordCycleTimes } from "@/modules/reporting/cycle-times";
import { ACTIVITY_GROUPS, TRAIL_MOVES, dwellLabel } from "@/modules/leads/detail-summary";
import { StageMover, type JourneyStepView } from "./stage-mover";
import { dealJourney, stageIdOf } from "./journey";
import { ForecastCard } from "./forecast-card";
import { ForecastSetting, PaperStaleSetting } from "../../card-setting";
import { lostReasonLabel } from "@/modules/deals/lost-reasons";
import { listPredictions } from "@/modules/predictions/service";
import { DealEditForm } from "./edit-form";
import { WinbackForm } from "./winback-form";
import { QuotesPanel } from "./quotes-panel";
import { listBundles } from "@/modules/products/bundles";
import { listPriceLists, listPricedProducts } from "@/modules/products/service";
import { listQuotesForDeal } from "@/modules/proposals/quotes";
import { QUOTE_STATUSES } from "@/modules/proposals/validation";
import { fieldMapFor, PAPER_FACTS } from "@/modules/paper/config";
import { kindTemplate, pipelinePaperKinds, subjectFactOf } from "@/modules/paper/kinds";
import { isStaleDraft, listDealPapers } from "@/modules/paper/read";
import { type PaperCardRow, PaperPanel } from "./paper-panel";
import { listMilestones } from "@/modules/milestones/service";
import { stepLines } from "@/modules/milestones/steps";
import { pipelineSteps } from "@/modules/milestones/pipeline-steps";
import { AddDealPerson, DealPeopleList } from "./deal-contacts-panel";
import { documentsCard } from "@/modules/client-record/documents";
import { listDecisions } from "@/modules/client-record/decisions";
import { DocumentsCard } from "@/components/client-record/documents-card";
import { DecisionsCard } from "@/components/client-record/decisions-card";
import { decisionItems, documentItems, namesOf, pickerOptions } from "@/components/client-record/data";
import { TestBadge } from "@/components/test-record";
import { Milestones, type MilestoneView } from "./milestones";
import { PartnerCard } from "./partner-card";
import { RoomCard } from "./room-card";
import { dealRooms, newRoomUrl } from "@/modules/library/rooms";
import { assignDealOwnerAction, patchDealFieldAction } from "../actions";
import { ModalRecord } from "@/components/modal";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";

const PAYOUT_PAGE = 50;
// A page of activity a read, as on the lead page.
const ACTIVITY_PAGE_SIZE = 200;
/** Activity entries shown before the fold. The rest of the page read is one <details> away. */
const ACTIVITY_HEAD = 20;
const DAY_MS = 86_400_000;

// Cached per request so the tab title and the page body share one query.
const dealDetail = cache((id: string) => getDealDetail(db, id));

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const detail = await dealDetail(id);
  return { title: detail?.deal.title ?? "Opportunity" };
}

export default async function DealDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // The session, the route args and the i18n handles need nothing from each
  // other, so they go out together — the deal read below still waits for the
  // session gate to close, it just no longer waits for the translations too.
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
  // 1-indexed, like every other pager in the app since `pagerRange` was unified.
  const payoutPage = pageParam(sp.po);
  // The feed is reverse-chronological, so it grows downwards rather than
  // paging: each press re-reads one page deeper, exactly as the contact and
  // company feeds do.
  const activityPages = pageParam(sp.t);
  const activityLimit = ACTIVITY_PAGE_SIZE * activityPages;

  const [detail, lostItems] = await Promise.all([dealDetail(id), optionList(db, "lost_reason")]);
  // A reason stored as its option's key reads as today's label (DEAL-05).
  const lostReasonText = (value: string | null) => lostReasonLabel(value, lostItems);
  if (!detail) notFound();
  const { deal, contact, company, stage, pipeline, brand, owner, testRecord } = detail;
  // Bastian's "+": everyone else on this opportunity, and who can be added. The
  // picker is capped, so `dcq` narrows it in the database — see the panel.
  const peopleQuery = typeof sp.dcq === "string" ? sp.dcq : "";
  // Everything here needs the deal and nothing else, so it goes out as one wave.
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
    quotePriceLists,
    quoteBundles,
    settings,
    papers,
    canApiCall,
    proposal,
    predictions,
    milestones,
    moveRows,
    cycle,
    looks,
    documentRows,
    decisionRows,
    kindItems,
    topicItems,
    rooms,
    forecastReady,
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
    // In the order the lead page lists people (`listUsers`), so the two owner menus read alike.
    db
      .select({ id: usersTable.id, name: usersTable.name, kind: usersTable.kind, email: usersTable.email })
      .from(usersTable)
      .orderBy(asc(usersTable.createdAt)),
    getLeadByQualifiedDeal(db, deal.id),
    // Both sides, matching the write boundary: a partner is refused as the
    // introducer of their own contact AND of their own company, so offering
    // either is offering a Save that cannot succeed.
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
    // Payout ledger for this deal (PRD §9).
    deal.partnerId
      ? listPartnerPayouts(db, { dealId: deal.id, limit: PAYOUT_PAGE, offset: (payoutPage - 1) * PAYOUT_PAGE })
      : Promise.resolve({ rows: [] as Awaited<ReturnType<typeof listPartnerPayouts>>["rows"], total: 0 }),
    deal.partnerId ? getDealNetPaid(db, deal.id) : Promise.resolve([] as Awaited<ReturnType<typeof getDealNetPaid>>),
    listQuotesForDeal(db, deal.id),
    listPriceLists(db, {}),
    listBundles(db, {}),
    getSettings(db),
    // Fennec's own record, never a call to Corsac: the page must not wait on
    // another product, and the card must read the same when Corsac is down.
    features.corsacPaper() ? listDealPapers(db, deal.id) : Promise.resolve([]),
    // Keys off the viewer, not the deal: whether THIS rep's calls go through
    // CloudTalk's API or the desktop app.
    cloudtalkApiReady(db, user.id),
    // Play 18: what a rule proposed for this deal and nobody has decided yet.
    openProposalForDeal(db, deal.id),
    // The forecast card's whole history, newest first. Gated the same way
    // `predictDeal` gates itself, so an instance with insights off, or with no
    // model to ask (no Admin gateway, no key of its own), neither writes
    // predictions nor queries for them.
    features.module("insights") && features.llm() ? listPredictions(db, deal.id, 12) : Promise.resolve([]),
    // The Milestones box: the steps of this opportunity's pipeline, marked by
    // hand or written by its paper.
    listMilestones(db, { dealId: deal.id }),
    // The stage journey: every move, from the audit trail the reports trust
    // (Overview's "where deals were lost" reads the same rows). One more than
    // the trail shows, so a long history opens at a move it actually has.
    db
      .select({ id: auditEvents.id, at: auditEvents.createdAt, before: auditEvents.before, after: auditEvents.after, actorName: usersTable.name })
      .from(auditEvents)
      .leftJoin(usersTable, eq(usersTable.id, auditEvents.actorUserId))
      .where(and(eq(auditEvents.entityType, "deal"), eq(auditEvents.entityId, deal.id), eq(auditEvents.action, "deal.stage_changed")))
      .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
      .limit(TRAIL_MOVES + 1),
    // Time in each stage: the same moves less the undone ones, from the lead's Discovery booked.
    recordCycleTimes(db, { dealId: deal.id }),
    picklistLooks(db),
    features.module("documents") ? documentsCard(db, { userId: user.id, role: user.role }, { dealId: deal.id }) : Promise.resolve([]),
    features.module("documents")
      ? listDecisions(db, { dealId: deal.id, includeSuperseded: true })
      : Promise.resolve({ rows: [], total: 0 } as Awaited<ReturnType<typeof listDecisions>>),
    // The kinds and topics, as the instance orders and names them, edited beside their pickers.
    features.module("documents") ? optionList(db, "document_kind") : Promise.resolve([]),
    features.module("documents") ? optionList(db, "decision_topic") : Promise.resolve([]),
    // Phase 2's deal rooms: the rooms its visits came from, read off its own timeline.
    features.libraryPair() ? dealRooms(db, deal.id) : Promise.resolve([]),
    // Whether Admin's gateway would serve each tier a forecast may run on, asked
    // with the rest rather than after: both read one cached status request.
    features.module("insights")
      ? Promise.all([aiReady("fast"), aiReady("best")]).then(([fast, best]) => ({ fast, best }))
      : Promise.resolve({ fast: false, best: false }),
  ]);
  const signedActivity = proposal
    ? await signedActivityFor(db, deal.id, proposal.proposal.evidence.documentId)
    : null;
  // The forecast card only while Admin's gateway would serve the tier the
  // predictions run on: connected with no key in Admin writes none.
  const forecastOn = features.module("insights") && forecastReady[settings.predictionModel];
  const corsacOrigin = env().CORSAC_ORIGIN?.replace(/\/$/, "");
  // Our own link only while the route behind it can fetch the file, which takes
  // the pin as well as the secret. A box with the secret and no pin still
  // receives signatures, and every click on the link answered 502.
  const signedHref = signedActivity && features.corsacFiles()
    ? `/api/documents/${signedActivity}`
    : proposal?.proposal.evidence.documentId && corsacOrigin
      ? `${corsacOrigin}/documents/${proposal.proposal.evidence.documentId}`
      : null;
  // The contact and lead pages' rule (review F6 I-3): CloudTalk's modes, or Cape's hand-off once "Call with Cape" is on.
  const callMode = callButtonMode({ capeDial: features.capeDial(), cloudtalk: features.cloudtalk(), cloudtalkApi: canApiCall });
  const capeOrigin = withCape(callMode) ? env().CAPE_ORIGIN ?? null : null;

  // Play 15: a "they opened it" notification lands here with `call` naming the
  // person — the deal's own contact or one of the others on it, never anybody
  // else — and `dial` when its Call button was the one pressed.
  // Or anybody who opened this deal's document: Fennec's paper lands on the
  // deal it was drawn for whoever opened it, so the pop-up's Call must find them
  // here even when they are on the document but not (yet) on the deal.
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
  const calleeView = callee ? dealViews.find((v) => v.contactId === callee.id) : undefined;
  const phoneLabel = { phone: tcon("new.mobile"), directPhone: tcon("new.phoneDirect"), hqPhone: tcon("new.phoneHq") };
  const callMobile = contact.doNotCall ? null : normalizePhone(contact.phone);
  const callDirect = contact.doNotCall ? null : normalizePhone(contact.directPhone);
  const callHq = contact.doNotCall ? null : normalizePhone(contact.hqPhone);
  // The header's Call rings the main contact: their mobile, then their own
  // line, then the switchboard.
  const firstNumber = callMobile
    ? ({ field: "phone", e164: callMobile } as const)
    : callDirect
      ? ({ field: "directPhone", e164: callDirect } as const)
      : callHq
        ? ({ field: "hqPhone", e164: callHq } as const)
        : null;

  // The product picker offers whatever the quote's own price list carries, so
  // only the lists actually used on this deal are fetched — usually one.
  // ponytail: a select over the whole list. A catalogue big enough to make this
  // heavy wants a search endpoint, not a longer select.
  const usedListIds = [...new Set(quotes.map((q) => q.priceListId).filter((id): id is string => id !== null))];
  const productsByList = Object.fromEntries(
    await Promise.all(usedListIds.map(async (listId) => [listId, await listPricedProducts(db, listId)] as const)),
  );

  // A quote is a `proposals` row and stays core; what the `catalogue` module
  // owns is the managed price lists, products and bundles. Switching it off
  // leaves the free-typed line rather than pickers whose every write lands in
  // `/settings/catalogue`, a route the proxy refuses.
  const catalogue = features.module("catalogue");
  // The win-back card stays on a winBack-off instance, and deliberately: the
  // only field in it that is NOT the module's is `lostReason`, whose other
  // writers are a prompt at stage move and the automation rules. Removing the
  // card would leave a typo in it uncorrectable. What goes is the module's six
  // fields and the hint naming a hub this instance 404s.
  const winBack = features.module("winBack");
  // Play 17. Offered only where it can work: the key is set and a template is
  // configured for one of the pipeline's paper kinds (DEAL-01): otherwise the
  // card is not drawn at all, except for an admin, who adds the kinds from it.
  // A kind that closes the deal belongs to the second gate: not offered while
  // the deal is still in its pipeline's first stage, where it would be premature.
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
  const showPaper = papers.length > 0 || paperPrepare.length > 0 || (features.corsacPaper() && user.role === "admin");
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

  // Whole days between two plain ISO dates, at UTC midnight on each side so no
  // DST hour can move the answer by one.
  const daysToClose = deal.expectedClose
    ? Math.round((Date.parse(`${deal.expectedClose}T00:00:00Z`) - Date.parse(`${todayIso()}T00:00:00Z`)) / DAY_MS)
    : null;
  const daysToWinback = deal.suggestedWinbackDate
    ? Math.round((Date.parse(`${deal.suggestedWinbackDate}T00:00:00Z`) - Date.parse(`${todayIso()}T00:00:00Z`)) / DAY_MS)
    : null;
  // The stamp can be missing on a deal created straight into a won stage
  // (`createDeal` only ever stamps `lostAt`), so nothing may assume a date.
  const closedAt = deal.wonAt ?? deal.lostAt;
  const cycleDays = closedAt ? Math.round((closedAt.getTime() - deal.createdAt.getTime()) / DAY_MS) : null;
  // What the stage's own fixed probability says this is worth, and the
  // commission Overview estimates on it. Integer centimes throughout — the
  // money never becomes a float, and never meets another currency.
  const weightedValue =
    deal.valueCentimes !== null && stage.probability !== null
      ? (deal.valueCentimes * BigInt(stage.probability)) / 100n
      : null;
  const commissionPct = settings.expectedCommissionPct;
  const expectedCommission = weightedValue !== null && commissionPct !== null ? percentOf(weightedValue.toString(), commissionPct) : null;
  const money = (centimes: bigint | string | null) => (centimes === null ? tp("notSet") : formatCentimes(centimes, deal.currency));

  // The journey, from the audit trail. An archived stage is on it only where
  // this deal went through it (Corwin); it is never offered as a move.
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

  // The at-a-glance strip, for the state the deal is in: what it is worth and
  // when it lands while open; how it ended once closed.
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
          // No rate on the instance (Corwin): no estimate to show.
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
                // Why it went, beside when: the first thing a win-back call needs.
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
                  href: winBack ? "#next-steps" : undefined,
                },
              ]),
        ];

  // A deal's lead source is the one on the lead it was converted from, named as
  // the leads list names it. Read through, never stored on the deal.
  const originLeadSource = originLead && leadSourceLabel(originLead.leadSource, settings.leadSources, tl, looks);
  const actorNames = new Map(users.map((u) => [u.id, u.name]));
  const ownerAvatar = personAvatar(null, users.find((u) => u.id === owner?.id)?.email, settings.gravatarPhotos);
  const pulseOrigin = env().PULSE_HANDOFF_URL?.replace(/\/$/, "");
  const logo = company ? companyLogo(company.brandKit) : null;
  const today = businessDateString();

  // Who can own it: the Edit form's list, and the header's owner menu.
  const owners = users.filter((u) => u.kind === "person" || u.id === owner?.id).map((u) => ({ id: u.id, name: u.name }));
  // The built-in fields an admin hid on Settings → Customize (Corwin).
  const shown = (object: string, key: string) => fieldShown(settings.hiddenFields, object, key);
  // Edit opens from the header, the Details card and a passed close date: one form.
  const editForm = (
    <DealEditForm
      dealId={deal.id}
      hidden={settings.hiddenFields}
      // What it needs at its stage (Corwin): its pipeline's stages in order, lost ones off the ladder.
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
      // An older deal may be denominated in a currency the workspace has
      // since stopped using. Offering only the configured list would make
      // the <select> silently land on the first option and re-denominate
      // it on the next unrelated save, so its own currency stays offered.
      currencies={settings.currencies.includes(deal.currency) ? settings.currencies : [deal.currency, ...settings.currencies]}
    />
  );
  const editDialog = (label: string) => (
    <Popup label={label} title={tp("editTitle")} description={tp("editHint")} dialogSize="lg">
      {editForm}
    </Popup>
  );

  // The header's Call rings the main contact; Up next offers it on a call task too.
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
  // A note, a meeting or a call, in a dialog from the header and from Activity.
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

  // The Win-back card's form: from its pencil, and from Next steps on a lost deal.
  const winbackForm = (focusDate = false) => (
    <WinbackForm
      focusDate={focusDate}
      dealId={deal.id}
      winBack={winBack}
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
  // A lost deal waits on its win-back call: when it is, and the way to set or
  // move the date. With the winBack module off the date is not offered at all.
  const lostLine = deal.lostReason
    ? tp("next.lostBecause", { date: closedAt ? formatDate(closedAt, locale) : tp("notSet"), reason: lostReasonText(deal.lostReason)! })
    : tp("next.lostOn", { date: closedAt ? formatDate(closedAt, locale) : tp("notSet") });
  const winbackAttention: Attention | null =
    deal.status !== "lost" || !winBack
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

  // What is waiting on a person, ahead of the open tasks. Only while the deal is
  // open: a won or lost deal waits on nobody's paper.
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
      : [];

  // The Milestones box: one step each of the pipeline's own list (PROC-08), the row that counts for it, or why it stopped counting.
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
            date: formatDate(counting.row.happenedAt, locale),
            proof: tm.has(`proofs.${counting.row.proof}`) ? tm(`proofs.${counting.row.proof}`) : counting.row.proof,
            more: lines.reduce((n, l) => n + l.more + 1, 0) - 1,
            ids: counting.ids,
          }
        : null,
      voided: voided ? { date: formatDate(voided.row.happenedAt, locale), reason: voided.row.voidReason } : null,
    };
  });

  // The rest of the page's own query string rides along on every link that
  // re-reads it, so a filter or a deeper read keeps the payout page and the call
  // the reader came to make. Not the people search: it opens the Add dialog on
  // arrival, and a filter click is not a request to add somebody.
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
  // The person's own layout of the page, else the team's (Corwin).
  const layout = layoutFor(settings.recordLayout, await ownRecordLayout(db, user.id), "deal");
  // "Edit layout" on the page (Corwin): this page in edit mode, for the person or, by an admin, the team.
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
                // A link, because this was the third page showing a company
                // name with no way to reach the company.
                <Link href={`/companies/${company.id}`} className="font-medium text-foreground hover:text-accent-700">
                  {company.name}
                </Link>
              ) : null}
              {/* Each fact led by its icon, as on the lead page, so a line that
                  wraps never leaves a separator hanging at its end. */}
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
              {logActivity("default")}
              <Popup size="default" label={tc("edit")} title={tp("editTitle")} description={tp("editHint")} dialogSize="lg">
                {editForm}
              </Popup>
              {/* A test only through its company: the menu links to the company,
                  where the flag is cleared (`deals.company_id`, as the rule reads). */}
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
              {contact.doNotCall ? <Badge tone="serious">{tl("detail.doNotCall")}</Badge> : null}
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
                      when: formatDate(step.at, locale),
                      by: step.truncated ? tr("journey.earlierHidden") : step.origin ? tp("journey.opened") : (step.actorName ?? tl("detail.source.system")),
                      auto: false,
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
          numbers={callableNumbers(callee).map((n) => ({ ...n, label: phoneLabel[n.field] }))}
          mode={callMode}
          capeOrigin={capeOrigin}
          // Only a view of this person on this deal may ask to dial; the
          // server re-checks everything else when the call is claimed.
          dial={typeof sp.dial === "string" && sp.dial === calleeView?.activityId ? sp.dial : null}
        />
      ) : null}

      <MetricStrip label={tr("glance")} metrics={metrics} />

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
                    description={winBack ? tw("card.hint") : tw("card.hintCore")}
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
                      ...(winBack
                        ? ([
                            ["competitor", deal.competitor],
                            ["detailedExplanation", deal.detailedExplanation],
                            ["objections", deal.objections],
                            ["previousProposal", deal.previousProposal],
                            ["whatWouldChange", deal.whatWouldChange],
                          ] as const)
                        : []),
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
                editSteps={user.role === "admin" ? <EditOptionList list={`milestone_step:${deal.pipelineId}`} title={tm("editTitle", { pipeline: pipeline.name })} items={stepItems} /> : undefined}
              />
            ),

            paper: showPaper ? (
              <PaperPanel
                dealId={deal.id}
                papers={paperRows}
                canPrepare={paperPrepare}
                locale={locale}
                editKinds={
                  user.role === "admin" ? (
                    <>
                      {/* When an unsent draft reads Stale (paper_stale_days, the configuration plan's Day 8). */}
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
            />,

            // The client record: this opportunity's documents, and
            // the decisions that apply to it, its company's and every client's.
            documents: features.module("documents") ? (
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
            ) : null,

            // Phase 2's deal rooms: drawn only while Library is paired with this Fennec.
            room: newRoomUrl(deal.id) ? (
              <RoomCard
                rooms={rooms}
                newRoomUrl={newRoomUrl(deal.id)!}
                locale={locale}
                words={{
                  title: tp("room.title"),
                  newRoom: tp("room.newRoom"),
                  empty: tp("room.empty"),
                  visits: (visits, people) => tp("room.visits", { visits, people }),
                  last: (ago) => tp("room.last", { ago }),
                }}
              />
            ) : null,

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
                {/* Hideable like any field (DEAL-17), but never while the Pulse handoff sends it. */}
                {shown("deal", "agreedStartAt") ? (
                  <Fact
                    label={tp("details.agreedStart")}
                    menu={
                      user.role === "admin" && !features.pulseHandoff() ? (
                        <FieldMenu
                          label={tp("details.agreedStart")}
                          settings="/settings/customize/deals"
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

            // Every field, built-in and the team's own, edited in place (Corwin).
            customFields: (
              <FieldsCard
                entity="deal"
                recordId={deal.id}
                values={deal.customFields}
                admin={user.role === "admin"}
                // A field shows once (Corwin): the expected close and the region are the Details card's.
                builtin={[{ key: "title", value: deal.title, action: patchDealFieldAction.bind(null, deal.id, "title") }]}
              />
            ),

            stageTimes: cycle ? <StageTimesCard cycle={cycle} locale={locale} /> : null,

            // `also-on`: where the people search in the Add dialog comes back to.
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

            /* Its empty state says a forecast is written on the next stage move,
                which only a model can do, and which a closed deal never
                makes: there it shows only the readings it already has. */
            forecast: forecastOn && (deal.status === "open" || predictions.length > 0) ? (
              <ForecastCard predictions={predictions} stageName={stage.name} stageProbability={stage.probability} locale={locale} edit={<ForecastSetting model={settings.predictionModel} temperature={settings.predictionTemperature} />} />
            ) : null,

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
