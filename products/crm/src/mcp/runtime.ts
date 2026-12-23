
import { bulkAssignLeads } from "@/modules/bulk/service";
import { agreedAt, businessDateString, businessMonth, parseBusinessInstant } from "@/common/business-days";
import { features } from "@/config/env";
import { eq, type AnyColumn } from "drizzle-orm";
import { db } from "@/db/client";
import { getActivity, recordActivity, timelineFor } from "@/modules/activities/service";
import { logComposerEntry } from "@/modules/activities/composer";
import { surfaceBindings } from "./bindings/surfaces";
import { findRecordFromSource } from "@/modules/source-records/service";
import { sourceRecordsRepo } from "@/modules/source-records/repository";
import { createLeadsFromRecallMeeting } from "@/modules/capture/service";
import {
  dealsForContact,
  findContactByLinkedin,
  getContactWithCompany,
  listContacts,
} from "@/modules/contacts/repository";
import { allowSwitchboard, createOrMergeContact, updateContact } from "@/modules/contacts/service";
import { findDuplicate } from "@/modules/contacts/dedup";
import { userSeesTeam } from "@/modules/auth/members";
import { seesTeam } from "@/modules/auth/sees-team";
import { newId } from "@/common/ids";
import { addToGrowthSequence, marketingOf, stopGrowthOutreach } from "@/modules/integrations/growth/person";
import { companySupport, contactSupport } from "@/modules/integrations/culpeo/support";
import { clientShelf } from "@/modules/library/shelf";
import { madeFromDeal, workOf } from "@/modules/integrations/sechura/work";
import { enrichContact } from "@/modules/integrations/lusha/service";
import { dialState } from "@/modules/calls/blocked-numbers";
import { startCall } from "@/modules/calls/click-to-call";
import { importProspects, searchProspects } from "@/modules/integrations/lusha/prospecting";
import { lushaPersonLookup } from "@/modules/integrations/lusha/lookup";
import { captureFromLinkedin } from "@/modules/integrations/lusha/capture";
import { captureCompanyFromLinkedin } from "@/modules/integrations/lusha/company-capture";
import { canonicalLinkedin } from "@/modules/integrations/lusha/linkedin-url";
import { enrichCompany } from "@/modules/integrations/lusha/company";
import { getBrandKit, refreshBrandKit } from "@/modules/brand-kit/service";
import { backfillPlan, logoAndPhotoCoverage, queueLogoAndPhotoBackfill } from "@/modules/brand-kit/backfill";
import { bulkEnrichContacts } from "@/modules/integrations/lusha/bulk";
import { getAccountUsage } from "@/modules/integrations/lusha/client";
import { getCompanyDetail, listCompanies } from "@/modules/companies/repository";
import { withAliases } from "@/modules/companies/aliases";
import { listDuplicateCompanies } from "@/modules/companies/service";
import { listSites } from "@/modules/companies/sites";
import { listPriceLists, listPricedProducts, listProducts } from "@/modules/products/service";
import { expandBundle, listBundles } from "@/modules/products/bundles";
import { getQuote, listQuotesForDeal } from "@/modules/proposals/quotes";
import { countBoardDeals, getDealDetail, listBoardDeals } from "@/modules/deals/repository";
import { moveDealStage } from "@/modules/deals/service";
import { convertChoices, listDealContacts } from "@/modules/deals/contacts";
import { getCall } from "@/modules/calls/service";
import { findContactByPhone } from "@/modules/calls/attribution";
import { listUsers } from "@/modules/auth/service";
import { listTemplates } from "@/modules/messaging/templates";
import { getLeadByQualifiedDeal, getLeadDetail, listDiscoveryLeads, listLeads } from "@/modules/leads/repository";
import { dateRangeFilter } from "@/modules/calendar/service";
import { leadStageHistory } from "@/modules/leads/stage-history";
import { logLeadComm } from "@/modules/leads/log-comm";
import { listDocumentViews } from "@/modules/document-views/read";
import { listStageProposals, resolveProposal } from "@/modules/deals/proposals";
import { recordCycleTimes } from "@/modules/reporting/cycle-times";
import { advanceLeadStatus, createDealForPerson, createInboundLead, deleteLead, LeadError, qualifyLead, reopenLead } from "@/modules/leads/service";
import { getPartnerLeadDetail, listPartnerLeads, partnerLeadCounts } from "@/modules/partner-leads/repository";
import { convertPartnerLead, createPartnerLead } from "@/modules/partner-leads/service";
import { setPartnerAttribution } from "@/modules/partners/attribution";
import { confirmPartnerPercentage } from "@/modules/partners/commission";
import { recordPartnerPayout } from "@/modules/partners/payouts";
import { setReferralRevenueStart } from "@/modules/partners/referral-period";
import {
  getPartnerDetail,
  getPartnerSummary,
  listPartnerPayouts,
  listPartners,
  partnerStatusCounts,
  type PartnerRow,
} from "@/modules/partners/repository";
import { createPartner, updatePartner } from "@/modules/partners/service";
import { defaultPipeline, getPipelineBySlug, listPipelinesWithStages } from "@/modules/pipelines/service";
import { forecastByMonth, pipelineByStage, recentCalls, recentMeetings, reportWindow, targetProgress } from "@/modules/reporting/service";
import { activeOwnerName, dismissTask, restoreTask, completeTask, createTask, getTaskDetail, listTasks, NO_ACTIVE_OWNER, reopenTask, updateTask } from "@/modules/tasks/service";
import { sendRebookEmail } from "@/modules/tasks/rebook-email";
import { listMissedCallers } from "@/modules/calls/rescue";
import { listMeasureTargets, listTargets } from "@/modules/targets/service";
import { listMilestones } from "@/modules/milestones/service";
import {
  addLeadMeeting,
  dropOutLead,
  listLeadMeetings,
  listRecordMeetings,
  recordDiscoveryHappened,
  removeLeadMeeting,
  setMeetingOutcome,
} from "@/modules/meetings/service";
import { marketingOfRecord, stopRecordOutreach, type MarketingSubject } from "@/modules/integrations/growth/record";
import { getSettings, listSettings } from "@/modules/settings/registry";
import { describeInstance } from "@/modules/settings/integrations";
import { importLeadsCsv } from "@/modules/leads/import";
import { leadStages } from "@/modules/settings/option-lists";
import { activeCustomFields, setCustomValues } from "@/modules/custom-fields/service";
import { checkCustomFilters, customFieldParams, customListQuery, type CustomList } from "@/modules/custom-fields/lists";
import type { CustomEntity } from "@/modules/custom-fields/values";
import { companies as companiesTable, contacts as contactsTable, deals as dealsTable, leads as leadsTable, partnerLeads as partnerLeadsTable, partners as partnersTable } from "@/db/schema";

const CUSTOM_LIST: Record<CustomList, { entity: CustomEntity; tiebreak: AnyColumn }> = {
  leads: { entity: "lead", tiebreak: leadsTable.id },
  contacts: { entity: "contact", tiebreak: contactsTable.id },
  companies: { entity: "company", tiebreak: companiesTable.id },
  deals: { entity: "deal", tiebreak: dealsTable.id },
  partners: { entity: "partner", tiebreak: partnersTable.id },
  partner_leads: { entity: "partner_lead", tiebreak: partnerLeadsTable.id },
};

/**
 * As the list's own `cf.<key>` filter, checked first: an unknown key, or a value its type cannot read, is
 * refused rather than quietly matching everything.
 */
async function customFilter(list: CustomList, fields: Record<string, string> | undefined) {
  if (!fields || !Object.keys(fields).length) return undefined;
  const defs = await activeCustomFields(db, CUSTOM_LIST[list].entity);
  const params = customFieldParams(fields);
  checkCustomFilters(defs, params);
  return customListQuery(list, defs, params, { tiebreak: CUSTOM_LIST[list].tiebreak });
}
import { enforceRequired } from "@/modules/data-model/required";
import { dealSignals } from "@/modules/deals/signals";
import { searchRecords } from "@/modules/search/repository";
import { arcticDataForDisplay } from "@/lib/arctic-display";
import { isRole, type Role } from "@codefox/shared/access";
import { listPapers } from "@/modules/paper/read";
import { preparePaperNow, redrawPaperSubject } from "@/modules/paper/service";
import { quoteValueOnWin, readQuoteBesideValue } from "@/modules/proposals/deal-value";
import { sendPaper } from "@/modules/paper/send";
import type { PaperStatus } from "@/db/schema";
import { parseAmountToCentimes } from "@/common/money";
import { ToolInputError } from "./errors";
import { reachedStep } from "@/modules/leads/progression-stages";
import type { CrmReadLayer, CrmWriteLayer, PartnerMcpView } from "./server";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { filterBound } from "./bindings/kit";
import type { WriteCaller } from "./bindings/kit";
import { lifecycleBindings } from "./bindings/lifecycle";
import { entityEditBindings } from "./bindings/entity-edits";
import { templateBindings } from "./bindings/templates";
import { ownBindings } from "./bindings/own";
import { adminBindings } from "./bindings/admin";
import { customizeBindings } from "./bindings/customize";
import { importBindings } from "./bindings/imports";
import { onToolRail } from "@/db/tool-rail";
import { recordQueries } from "@/modules/query/engine";

/**
 * Importing this module has **no side effects**. `buildWriteLayer(userId)` is called per authenticated
 * request, so writes are attributed to the real caller.
 */

/** The one asked for, else the `default_pipeline` setting, then the seeded one. */
async function reportPipelineSlug(slug: string | undefined): Promise<string> {
  // A slug or an id (pip_...); one that names no pipeline is refused rather than read as the default.
  if (slug) {
    const found = (await listPipelinesWithStages(db)).find((p) => p.slug === slug || p.id === slug);
    if (!found) throw new ToolInputError(`No pipeline is "${slug}": list_pipelines gives each one's slug and id.`);
    return found.slug;
  }
  const pipeline = await defaultPipeline(db);
  if (!pipeline) throw new ToolInputError("This instance has no pipeline yet; run npm run db:bootstrap on its server to set one up.");
  return pipeline.slug;
}

function page<T>(rows: T[], p: { limit?: number; offset?: number }): T[] {
  const offset = p.offset ?? 0;
  return rows.slice(offset, p.limit === undefined ? undefined : offset + p.limit);
}

/**
 * Never hand the internal on-disk name to MCP: only whether a signed-agreement file is attached, with its
 * name, type and size. Both partner reads go through here.
 */
/** A share partner writes none. */
const fixedTerms = (input: { commissionKind?: "share" | "fixed"; commissionFixedAmount?: string; commissionFixedCurrency?: string }) =>
  input.commissionKind === "fixed"
    ? { commissionKind: "fixed" as const, commissionFixedCentimes: input.commissionFixedAmount !== undefined ? parseFixedAmount(input.commissionFixedAmount) : null, commissionFixedCurrency: input.commissionFixedCurrency?.toUpperCase() ?? null }
    : {};

/** A fixed amount per won deal as typed ("1 500"), in minor units. */
function parseFixedAmount(raw: string): bigint {
  try {
    return parseAmountToCentimes(raw);
  } catch {
    throw new ToolInputError(`"${raw}" is not an amount: type it as on a form, e.g. "1 500" or "1500.50".`);
  }
}

function partnerMcpView({ partner: { agreementStoredName, ...partner }, ...row }: PartnerRow): PartnerMcpView {
  return { ...row, partner: { ...partner, hasAgreementFile: Boolean(agreementStoredName) } };
}

export const crm: CrmReadLayer = {
  // A date range is the list's calendar days (calendar/service.ts).
  listLeads: async ({ dateField, dateFrom, dateTo, stageReached, fields, ...filters }) => {
    // Any lead stage of the instance's, or an opportunity role; an old step name reads as its role.
    const reached = stageReached === undefined ? undefined : reachedStep(stageReached, (await leadStages(db)).map((s) => s.key));
    if (reached === null) {
      throw new ToolInputError(`"${stageReached}" is not a step a lead reaches: a lead stage key (list_lead_stages), an opportunity role (scoping, trial, proposal, negotiation, won, lost) or no_show.`);
    }
    return listLeads(db, { ...filters, stageReached: reached, within: await dateRangeFilter(db, "leads", { dateField, dateFrom, dateTo }), custom: await customFilter("leads", fields) });
  },
  getLead: async (id) => {
    const lead = await getLeadDetail(db, id);
    return (
      lead && {
        ...lead,
        stageTimes: await recordCycleTimes(db, { leadId: id }),
        convertChoices: (await leadStages(db)).find((s) => s.key === lead.lead.status)?.converts ? await convertChoices(db, id) : null,
      }
    );
  },
  leadStageHistory: ({ leadId, limit }) => leadStageHistory(db, leadId, limit),
  listMilestones: async ({ companyId, leadId, dealId }) => {
    const given = [companyId, leadId, dealId].filter(Boolean).length;
    if (given !== 1) throw new ToolInputError("Send exactly one of companyId, leadId or dealId.");
    return listMilestones(db, companyId ? { companyId } : leadId ? { leadId } : { dealId: dealId! });
  },
  listLeadMeetings: ({ leadId }) => listLeadMeetings(db, leadId),
  listRecordMeetings: async ({ dealId, companyId }) => {
    if ([dealId, companyId].filter(Boolean).length !== 1) throw new ToolInputError("Send exactly one of dealId or companyId.");
    return listRecordMeetings(db, dealId ? { dealId } : { companyId: companyId! });
  },
  listDocumentViews: (input) => listDocumentViews(db, input),
  listStageProposals: (input) => listStageProposals(db, input),
  // The logos are data URIs, often kilobytes each, so they are left out. The rows and the counts are under
  // the same filters.
  listPartnerLeads: async ({ fields, ...rest }) => {
    const custom = await customFilter("partner_leads", fields);
    const filters = { ...rest, custom };
    const [list, counts] = await Promise.all([listPartnerLeads(db, filters), partnerLeadCounts(db, filters)]);
    return { ...list, counts };
  },
  getPartnerLead: (id) => getPartnerLeadDetail(db, id),
  listPartners: async ({ fields, ...rest }) => {
    const custom = await customFilter("partners", fields);
    const filters = { ...rest, custom };
    const [{ rows, total }, { figures }] = await Promise.all([listPartners(db, filters), partnerStatusCounts(db, filters)]);
    return { rows: rows.map(partnerMcpView), total, figures };
  },
  getPartner: async (id) => {
    const detail = await getPartnerDetail(db, id);
    return detail ? partnerMcpView(detail) : null;
  },
  listPartnerPayouts: (filters) => listPartnerPayouts(db, filters),
  getPartnerSummary: (partnerId) => getPartnerSummary(db, partnerId),
  // Everyone unless `people` asks for the Contacts list's default.
  listContacts: async ({ dateField, dateFrom, dateTo, people, fields, ...filters }) =>
    listContacts(db, { ...filters, converted: people === "opportunity", within: await dateRangeFilter(db, "contacts", { dateField, dateFrom, dateTo }), custom: await customFilter("contacts", fields) }),
  searchRecords: ({ query, limit }) => searchRecords(db, query, { limit, partners: features.module("partners") }),
  getContact: async (id) => {
    const row = await getContactWithCompany(db, id);
    return arcticDataForDisplay(row && { ...row, refusedForClients: (await dialState(db, row.contact)).notFor });
  },
  dealsForContact: (contactId, p) => dealsForContact(db, contactId, p),
  listDealPaper: (f) =>
    listPapers(db, {
      dealId: f.dealId,
      kind: f.kind,
      status: f.status as PaperStatus[] | undefined,
      limit: f.limit,
      offset: f.offset,
    }),
  listMissedCallers: async (f) =>
    listMissedCallers(db, {
      periodDays: f.periodDays,
      limit: f.limit,
      offset: f.offset,
      // So a caller an operator has muted reads as muted, rather than as a rescue nobody got round to.
      blocklist: (await getSettings(db)).missedCallBlocklist,
    }),
  listTasks: (f) => {
    // A malformed date must not reach drizzle as an Invalid Date, which fails the whole call; drop anything
    // unparseable. A date or time with no offset is the business clock's.
    const toDate = (s: string | undefined, bound: "start" | "end") =>
      s ? parseBusinessInstant(s, bound) : undefined;
    return listTasks(db, {
      status: f.status,
      kind: f.kind,
      contactId: f.contactId,
      dealId: f.dealId,
      ownerId: f.ownerId,
      overdue: f.overdue,
      dueBefore: toDate(f.dueBefore, "end"),
      dueAfter: toDate(f.dueAfter, "start"),
      limit: f.limit,
      offset: f.offset,
    });
  },
  getTask: (taskId) => getTaskDetail(db, taskId),
  findContactByPhone: (phone) => findContactByPhone(db, phone),
  prospectSearch: (input) =>
    searchProspects(
      {
        jobTitles: input.jobTitles,
        seniority: input.seniority,
        departments: input.departments,
        locations: input.locations,
        industries: input.industries,
        companySizes: input.companySizes,
        companyDomains: input.companyDomains,
        companyLocations: input.companyLocations,
        maxPerCompany: input.maxPerCompany,
        onlyWithMobile: input.onlyWithMobile,
        onlyWithWorkEmail: input.onlyWithWorkEmail,
      },
      input.page ?? 0,
    ),
  lushaCreditUsage: async () => {
    const answer = await getAccountUsage();
    return answer.ok ? answer.usage : answer;
  },
  lookupByLinkedin: (url) => findContactByLinkedin(db, canonicalLinkedin(url)),
  listDeals: async ({ includeDiscovery, dateField, dateFrom, dateTo, fields, ...rest }) => {
    const filters = { ...rest, within: await dateRangeFilter(db, "deals", { dateField, dateFrom, dateTo }), custom: await customFilter("deals", fields) };
    const [rows, total] = await Promise.all([listBoardDeals(db, filters), countBoardDeals(db, filters)]);
    if (!includeDiscovery) return { rows, total };
    const brandId = filters.pipelineSlug ? ((await getPipelineBySlug(db, filters.pipelineSlug))?.brandId ?? "-") : undefined;
    const discoveryLeads = (
      await listDiscoveryLeads(db, { brandId, ownerId: filters.ownerId, source: filters.source, query: filters.query })
    ).map(({ contactAvatarUrl: _avatar, companyLogoUrl: _logo, ownerEmail: _email, brandId: _brand, ...lead }) => lead);
    return { rows, total, discoveryLeads };
  },
  getDeal: async (id) => {
    const detail = await getDealDetail(db, id);
    return arcticDataForDisplay(
      detail && {
        ...detail,
        additionalContacts: await listDealContacts(db, id),
        // The lead the deal was converted from, and so where the deal came from: the contact's own `leadSource` is
        // the person's.
        originLead: await getLeadByQualifiedDeal(db, id).then(
          (lead) => lead && { id: lead.id, source: lead.source, leadSource: lead.leadSource, createdAt: lead.createdAt },
        ),
        stageTimes: await recordCycleTimes(db, { dealId: id }),
      },
    );
  },
  getCall: (callId) => getCall(db, callId),
  getCompany: (id) => getCompanyDetail(db, id),
  getCompanyBrandKit: (input) => getBrandKit(input),
  timeline: async (subject, limit, before) =>
    arcticDataForDisplay(await timelineFor(db, subject, limit, { before: before ? new Date(before) : undefined })),
  getActivity: async (id) => {
    const row = await getActivity(db, id);
    if (!row) throw new ToolInputError(`No timeline entry has the id ${id}: a timeline row's id is what get_activity takes.`);
    return arcticDataForDisplay(row);
  },
  findRecordFromSource: async (source, id) => {
    const found = await findRecordFromSource(sourceRecordsRepo(db), source, id);
    return found ? { found: true, ...found } : { found: false, source, id };
  },
  listMeetings: (o) =>
    recentMeetings(db, {
      ...reportWindow({ periodDays: o.periodDays ?? 90, from: o.from, to: o.to }),
      limit: o.limit,
      offset: o.offset,
      query: o.query,
      linked: o.linked,
      platform: o.platform,
    }),
  listRecentCalls: (o) =>
    recentCalls(db, {
      ...reportWindow({ periodDays: o.periodDays ?? 30, from: o.from, to: o.to }),
      ownerId: o.ownerId,
      outcome: o.outcome,
      direction: o.direction,
      query: o.query,
      limit: o.limit,
      offset: o.offset,
      signalExtractionOn: features.callSignalExtraction(),
    }),
  // Projected: nothing here but who someone is and whether they can sign in.
  listUsers: async () =>
    (await listUsers(db)).map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      role: u.role,
      // A manager: sees the team's numbers and records. Always true for an admin.
      seesTeam: seesTeam(u),
      kind: u.kind,
      disabled: u.disabledAt !== null,
    })),
  listCompanies: async ({ dateField, dateFrom, dateTo, fields, ...filters }) =>
    withAliases(db, await listCompanies(db, { ...filters, within: await dateRangeFilter(db, "companies", { dateField, dateFrom, dateTo }), custom: await customFilter("companies", fields) })),
  listDuplicateCompanies: async (p = {}) => page(await listDuplicateCompanies(db), p),
  listSites: (filters) => listSites(db, filters),
  listProducts: (filters) => listProducts(db, filters),
  listPriceLists: (filters) => listPriceLists(db, filters),
  listPricedProducts: ({ priceListId, ...filters }) => listPricedProducts(db, priceListId, filters),
  listBundles: (filters) => listBundles(db, filters),
  expandBundle: ({ bundleId, priceListId }) => expandBundle(db, bundleId, priceListId),
  listQuotes: async ({ dealId, ...p }) => page(await listQuotesForDeal(db, dealId), p),
  getQuote: ({ quoteId }) => getQuote(db, quoteId),
  listTemplates: (opts) => listTemplates(db, opts),
  listSettings: () => listSettings(db),
  // Reads the environment, not the database.
  describeInstance: async () => describeInstance(),
  listTargets: async (filters) => [
    ...(await listTargets(db, filters)),
    ...(await listMeasureTargets(db, filters.ownerId ? { ownerId: filters.ownerId } : {})).filter(
      (t) => (filters.scope !== "team" || t.ownerId === null) && (filters.scope !== "rep" || t.ownerId !== null) && !filters.period && !filters.periodStart,
    ),
  ],
  pipelineByStage: async (slug) => pipelineByStage(db, await reportPipelineSlug(slug)),
  listPipelines: () => listPipelinesWithStages(db),
  forecastByMonth: (o) => {
    const now = new Date();
    const month = (offset: number) => new Date(`${businessMonth(now, offset)}-01T00:00:00Z`);
    return forecastByMonth(db, { from: month(-(o.monthsBack ?? 3)), to: month(o.monthsForward ?? 3) });
  },
  // `targetProgress` snaps today's business date under the workspace's financial year. The calendar period's
  // first day would be wrong: 1 January sits in the previous year of a March year.
  targetProgress: (o) =>
    targetProgress(db, { period: o.period, periodStart: o.periodStart ?? businessDateString() }),
  getDealSignals: (dealId) => dealSignals(db, dealId)
};

function agreedAtFrom(input: string): Date {
  const at = agreedAt(input);
  if (!at) throw new ToolInputError(`"${input}" is not a date: send YYYY-MM-DD, YYYY-MM-DDTHH:MM or an ISO timestamp with an offset.`);
  return at;
}

function dueAtFrom(input: string): Date {
  const at = parseBusinessInstant(input, "close");
  if (!at) throw new ToolInputError(`"${input}" is not a date: send YYYY-MM-DD, YYYY-MM-DDTHH:MM or an ISO timestamp with an offset.`);
  return at;
}

/**
 * Every call runs in its own transaction, attributed to `actorUserId`, so it shows in that user's audit
 * log like a UI action. Built per authenticated request.
 */
/**
 * Every write is on the MCP rail (`@/db/tool-rail`): a contact it makes, or whose address or name it
 * changes, is marked an assistant's (migration 0228), which a mirroring product reads.
 */
export function buildWriteLayer(caller: { userId: string; role: string }): CrmWriteLayer {
  return onToolRail(writeLayerFor(caller));
}

/** Exactly one of the two. */
function marketingSubject(input: { dealId?: string; companyId?: string }): MarketingSubject {
  if ([input.dealId, input.companyId].filter(Boolean).length !== 1) throw new ToolInputError("Send exactly one of dealId or companyId.");
  return input.dealId ? { dealId: input.dealId } : { companyId: input.companyId! };
}

function writeLayerFor(caller: { userId: string; role: string }): CrmWriteLayer {
  const actorUserId = caller.userId;
  const isAdmin = caller.role === "admin";
  /**
   * The binding refuses a member too, so a member's key cannot reach it even if a registration guard is
   * missed. A ToolInputError, so the agent reads "Admins only" rather than "Tool x failed."
   */
  const adminOnly = <T,>(run: () => Promise<T>): Promise<T> => {
    if (!isAdmin) throw new ToolInputError("Managers only");
    return run();
  };
  // Services that guard on the role want the word, not the boolean.
  const callerRole: Role = isRole(caller.role) ? caller.role : "member";
  const me = { id: actorUserId, role: callerRole };
  // An admin's, or a manager's, read when a report asks.
  const team = async () => isAdmin || (await userSeesTeam(db, actorUserId));
  const whose = async (ownerId: string | undefined) => ((await team()) ? ownerId : actorUserId);
  const ctx: WriteCaller = { caller, actorUserId, isAdmin, adminOnly, callerRole, me, team, whose };
  return {
    queries: recordQueries,
    callerSeesTeam: team,
    importLeads: ({ csv, onDuplicate }) => db.transaction((tx) => importLeadsCsv(tx, csv, actorUserId, onDuplicate)),
    createLead: async (input) => {
      // The New Lead form's rule (newLeadSchema): an email, a mobile, the switchboard, or the company itself.
      // The shape leaves each optional because any one will do, so "none of them" is refused here, not in
      // createInboundLead, where a LinkedIn capture may have no number yet.
      if (!input.email && !input.phone?.trim() && !input.hqPhone?.trim() && !input.company?.trim()) {
        throw new ToolInputError(
          "Send an email, a mobile (phone), the company's switchboard (hqPhone), or the company name; a name alone or a direct line alone is not enough.",
        );
      }
      const pipeline = await defaultPipeline(db);
      if (!pipeline) throw new Error("No default pipeline configured (run npm run db:bootstrap).");
      const parts = input.name.trim().split(/\s+/);
      // A person we already hold by the exact email or mobile gets the lead attached: merge folds onto their
      // open lead, else opens a fresh one. Keyed on the exact identity only, so it never touches a different
      // person; a fuzzy same-person-at-a-company match stays a refusal.
      const dup = await findDuplicate(db, {
        firstName: parts[0] ?? input.name,
        lastName: parts.slice(1).join(" "),
        email: input.email ?? null,
        phone: input.phone ?? null,
        companyName: input.company ?? null,
      });
      const knownPerson =
        dup.verdict === "reject" && (dup.match.reason === "email" || dup.match.reason === "mobile");
      return db.transaction(async (tx) => {
        const created = await createInboundLead(tx, {
          firstName: parts[0] ?? input.name,
          lastName: parts.slice(1).join(" "),
          email: input.email ?? null,
          phone: input.phone ?? null,
          hqPhone: input.hqPhone ?? null,
          directPhone: input.directPhone ?? null,
          jobTitle: input.jobTitle ?? null,
          linkedinUrl: input.linkedinUrl ?? null,
          companyName: input.company ?? null,
          brandId: pipeline.brandId,
          source: input.source ?? "manual",
          sourceDetail: "mcp",
          leadSource: input.leadSource || null,
          vertical: input.vertical || null,
          companySize: input.companySize || null,
          location: input.location || null,
          message: input.message ?? null,
          actorUserId,
          // The key owner who creates a lead owns it; a webhook-ingested lead stays in the shared inbox.
          ownerId: actorUserId,
          attributeHistory: true,
          // A person we already hold by a hard identity: merge. Otherwise reject a duplicate unless the caller
          // overrides.
          onDuplicate: knownPerson ? "merge" : "reject",
          allowDuplicate: input.allowDuplicate,
        });
        // In the same transaction: a value that does not fit refuses the lead too.
        if (input.customFields) {
          await setCustomValues(tx, { entity: "lead", recordId: created.leadId, values: input.customFields, actorUserId });
        }
        // Required fields, as the New lead form; a repeat folded onto an open lead made nothing.
        if (created.createdLead) {
          await enforceRequired(tx, "lead", created.leadId);
          await enforceRequired(tx, "contact", created.contactId);
        }
        return created;
      });
    },
    createPartnerLead: async (input) => {
      const pipeline = await defaultPipeline(db);
      if (!pipeline) throw new Error("No default pipeline configured (run npm run db:bootstrap).");
      const parts = input.name.trim().split(/\s+/);
      return db.transaction((tx) =>
        createPartnerLead(tx, {
          firstName: parts[0] ?? input.name,
          lastName: parts.slice(1).join(" "),
          email: input.email ?? null,
          phone: input.phone ?? null,
          jobTitle: input.jobTitle ?? null,
          linkedinUrl: input.linkedinUrl ?? null,
          companyName: input.company ?? null,
          brandId: pipeline.brandId,
          source: input.source ?? "manual",
          sourceDetail: "mcp",
          partnershipNature: input.partnershipNature ?? null,
          kind: input.kind,
          location: input.location ?? null,
          message: input.message ?? null,
          actorUserId,
          // The key owner who logs a partnership lead owns it.
          ownerId: actorUserId,
        }),
      );
    },
    convertPartnerLead: (input) =>
      db
        .transaction((tx) =>
          convertPartnerLead(tx, {
            partnerLeadId: input.partnerLeadId,
            terms: {
              name: input.name,
              kind: input.kind,
              partnershipNature: input.partnershipNature ?? null,
              commissionPct: input.commissionPct ?? null,
              ...fixedTerms(input),
              agreementSigned: input.agreementSigned ?? false,
              agreementSignedAt: input.agreementSignedAt ?? null,
              agreementUrl: input.agreementUrl ?? null,
              agreementNotes: input.agreementNotes ?? null,
            },
            actorUserId,
          }),
        )
        .then((partnerId) => ({ partnerId })),
    updatePartner: (input) =>
      db.transaction(async (tx) => {
        const { id: _id, customFields, ...patch } = input;
        if (!customFields || Object.values(patch).some((v) => v !== undefined)) await updatePartner(
          tx,
          input.id,
          {
            name: input.name,
            status: input.status,
            kind: input.kind,
            partnershipNature: input.partnershipNature,
            commissionPct: input.commissionPct,
            commissionKind: input.commissionKind,
            ...(input.commissionFixedAmount !== undefined ? { commissionFixedCentimes: parseFixedAmount(input.commissionFixedAmount) } : {}),
            commissionFixedCurrency: input.commissionFixedCurrency?.toUpperCase(),
            agreementSigned: input.agreementSigned,
            agreementSignedAt: input.agreementSignedAt,
            agreementUrl: input.agreementUrl,
            agreementNotes: input.agreementNotes,
            location: input.location,
            startDate: input.startDate,
            paymentReference: input.paymentReference,
            paymentNotes: input.paymentNotes,
            notes: input.notes,
            ownerId: input.ownerId,
          },
          actorUserId,
        );
        if (customFields) await setCustomValues(tx, { entity: "partner", recordId: input.id, values: customFields, actorUserId });
        return { ok: true as const };
      }),
    createPartner: async (input) => {
      const pipeline = await defaultPipeline(db);
      if (!pipeline) throw new Error("No default pipeline configured (run npm run db:bootstrap).");
      return db.transaction((tx) =>
        createPartner(tx, {
          contactId: input.contactId,
          companyId: input.companyId ?? null,
          brandId: pipeline.brandId,
          ownerId: actorUserId,
          name: input.name,
          kind: input.kind,
          partnershipNature: input.partnershipNature ?? null,
          commissionPct: input.commissionPct ?? null,
          ...fixedTerms(input),
          agreementSigned: input.agreementSigned,
          agreementSignedAt: input.agreementSignedAt ?? null,
          agreementUrl: input.agreementUrl ?? null,
          agreementNotes: input.agreementNotes ?? null,
          location: input.location ?? null,
          startDate: input.startDate ?? null,
          paymentReference: input.paymentReference ?? null,
          paymentNotes: input.paymentNotes ?? null,
          actorUserId,
        }),
      );
    },
    setPartnerAttribution: (input) =>
      db.transaction((tx) =>
        setPartnerAttribution(tx, input, { userId: actorUserId, role: callerRole }),
      ),
    confirmPartnerPercentage: (input) =>
      db.transaction((tx) =>
        confirmPartnerPercentage(tx, input, {
          userId: actorUserId,
          role: isAdmin ? "admin" : "member",
        }),
      ),
    recordPartnerPayout: (input) =>
      db.transaction((tx) =>
        recordPartnerPayout(tx, input, {
          userId: actorUserId,
          role: isAdmin ? "admin" : "member",
        }),
      ),
    setReferralRevenueStart: (input) =>
      db.transaction((tx) =>
        setReferralRevenueStart(tx, input, {
          userId: actorUserId,
          role: isAdmin ? "admin" : "member",
        }),
      ),
    createLeadFromMeeting: (input) =>
      db.transaction((tx) => createLeadsFromRecallMeeting(tx, input.meetingId, { actorUserId })),
    // Each record through the single tool's service, refusals collected.
    assignLeads: async (input) => {
      const r = await db.transaction((tx) => bulkAssignLeads(tx, { ...input, actorUserId }));
      return { assigned: r.done, refused: r.refused, reasons: r.reasons };
    },
    advanceLeadStatus: async (input) => {
      // The day the discovery happened writes its Sat meeting, the only way a company counts as sat; it has no
      // meaning on another move.
      if (input.meetingHappenedAt !== undefined && input.to !== STAGE_KEY.meeting_held) {
        throw new ToolInputError("meetingHappenedAt goes only with a move to the meeting-held stage (list_lead_stages, role meeting_held).");
      }
      const happenedAt = input.meetingHappenedAt ? filterBound(input.meetingHappenedAt, "start") : null;
      return db.transaction(async (tx) => {
        if (happenedAt) await recordDiscoveryHappened(tx, { leadId: input.leadId, happenedAt, actorUserId });
        else {
          await advanceLeadStatus(tx, {
            leadId: input.leadId,
            to: input.to,
            earlierMoveWasMistake: input.earlierMoveWasMistake,
            actorUserId,
          });
        }
        await enforceRequired(tx, "lead", input.leadId);
        return { ok: true as const };
      });
    },
    logOutreach: async (input) => {
      // A time without an offset is on the business clock.
      const at = input.occurredAt ? parseBusinessInstant(input.occurredAt, "start") : null;
      if (at === undefined) {
        throw new ToolInputError(`"${input.occurredAt}" is not a date: send YYYY-MM-DD, YYYY-MM-DDTHH:MM or an ISO timestamp with an offset.`);
      }
      return db.transaction(async (tx) => {
        const logged = await logLeadComm(tx, {
          leadId: input.leadId,
          channel: input.channel,
          direction: input.direction,
          body: input.note ?? null,
          outcome: input.outcome ?? null,
          occurredAt: at,
          actorUserId,
        });
        return { ok: true as const, ...logged };
      });
    },
    deleteLead: (input) =>
      db
        .transaction((tx) => deleteLead(tx, { leadId: input.leadId, actorUserId }))
        .then((r) => ({ ok: true, deletedContact: r.deletedContact }))
        // Only the service's own refusals become an answer; anything else (a driver error carries SQL) is thrown
        // on to the wrapper, which scrubs it.
        .catch((e: unknown) => {
          if (e instanceof LeadError) return { ok: false, error: e.message };
          throw e;
        }),
    disqualifyLead: async (input) => {
      const discoveryHappenedAt = input.discoveryHappenedAt ? filterBound(input.discoveryHappenedAt, "start") : null;
      return db.transaction(async (tx) => {
        await dropOutLead(tx, {
          leadId: input.leadId,
          reason: input.reason ?? null,
          reasonCode: input.reasonCode ?? null,
          discoveryHappenedAt,
          actorUserId,
        });
        return { ok: true as const };
      });
    },
    reopenLead: (input) =>
      db.transaction(async (tx) => {
        const reopened = await reopenLead(tx, { leadId: input.leadId, reason: input.reason, to: input.to, actorUserId });
        await enforceRequired(tx, "lead", input.leadId);
        return { ok: true as const, ...reopened };
      }),
    // Anyone who can edit the lead.
    addLeadMeeting: (input) =>
      db.transaction((tx) =>
        addLeadMeeting(tx, {
          leadId: input.leadId,
          scheduledAt: filterBound(input.scheduledAt, "start"),
          bookedAt: agreedAtFrom(input.bookedAt),
          actorUserId,
        }),
      ),
    setMeetingOutcome: (input) =>
      db.transaction((tx) =>
        setMeetingOutcome(tx, {
          meetingId: input.meetingId,
          outcome: input.outcome,
          nextStep: input.nextStep ?? null,
          reason: input.reason ?? null,
          reasonCode: input.reasonCode ?? null,
          comeBackAt: input.comeBackAt ? dueAtFrom(input.comeBackAt) : null,
          newScheduledAt: input.newScheduledAt ? filterBound(input.newScheduledAt, "start") : null,
          newBookedAt: input.newBookedAt ? agreedAtFrom(input.newBookedAt) : null,
          movedBy: input.movedBy,
          actorUserId,
        }),
      ),
    removeLeadMeeting: (input) =>
      db.transaction((tx) => removeLeadMeeting(tx, { meetingId: input.meetingId, actorUserId })),
    qualifyLead: (input) =>
      db.transaction(async (tx) => {
        // No pipeline named: the default one, which the convert form preselects.
        const pipelineId = input.pipelineId ?? (input.title && !input.dealId ? (await defaultPipeline(tx))?.id : undefined);
        const dealId = await qualifyLead(tx, {
          leadId: input.leadId,
          dealId: input.dealId,
          newOpportunity: input.newOpportunity,
          bringLeadIds: input.withLeadIds,
          // qualifyLead takes contactId from the lead under lock, so this placeholder is overwritten before the deal
          // is created.
          deal:
            input.title && pipelineId
              ? {
                  title: input.title,
                  pipelineId,
                  stageId: input.stageId,
                  contactId: "",
                  value: input.value,
                  currency: input.currency,
                  ownerId: input.ownerId,
                  expectedClose: input.expectedClose,
                }
              : undefined,
          actorUserId,
        });
        if (input.customFields) await setCustomValues(tx, { entity: "deal", recordId: dealId, values: input.customFields, actorUserId });
        // A conversion: the lead at Converted, and the opportunity when it is a new one.
        await enforceRequired(tx, "lead", input.leadId);
        if (dealId !== input.dealId) await enforceRequired(tx, "deal", dealId);
        return { dealId, joined: dealId === input.dealId };
      }),
    createContact: (input) =>
      db.transaction(async (tx) => {
        const r = await createOrMergeContact(
          tx,
          {
            firstName: input.firstName,
            lastName: input.lastName ?? "",
            email: input.email,
            phone: input.phone,
            hqPhone: input.hqPhone,
            directPhone: input.directPhone,
            jobTitle: input.jobTitle,
            linkedinUrl: input.linkedinUrl,
            companyName: input.companyName,
            preferredLanguage: "en",
            source: "manual",
            notes: input.notes,
          },
          {
            actorUserId,
            attributeHistory: true,
            onDuplicate: "reject",
            allowDuplicate: input.allowDuplicate,
          },
        );
        if (r.created) await enforceRequired(tx, "contact", r.contactId);
        return { contactId: r.contactId, created: r.created };
      }),
    updateContact: (input) =>
      db.transaction(async (tx) => {
        const { id, customFields, allowSwitchboard: allow, ...patch } = input;
        if (allow) await allowSwitchboard(tx, id, actorUserId);
        if (!(customFields || allow) || Object.values(patch).some((v) => v !== undefined)) {
          await updateContact(tx, id, patch, actorUserId, {
            attributeHistory: true,
          });
        }
        if (customFields) await setCustomValues(tx, { entity: "contact", recordId: id, values: customFields, actorUserId });
        await enforceRequired(tx, "contact", id, { ...patch, ...customFields });
        return { ok: true as const };
      }),
    // Manages its own transaction and Lusha fetch.
    enrichContact: (input) =>
      enrichContact({
        contactId: input.contactId,
        actorUserId,
        attributeHistory: true,
      }),
    importProspects: (input) =>
      importProspects({
        contactIds: input.contactIds,
        customFields: input.customFields,
        onlyIfReady: input.onlyIfReady,
        actorUserId,
      }),
    lushaPersonLookup: (input) => lushaPersonLookup({ ...input, actorUserId }),
    captureFromLinkedin: (input) => captureFromLinkedin({ ...input, actorUserId }),
    captureCompanyFromLinkedin: (input) => captureCompanyFromLinkedin({ ...input, actorUserId }),
    enrichCompany: (input) => enrichCompany({ companyId: input.companyId, actorUserId }),
    refreshCompanyBrandKit: (input) => refreshBrandKit({ ...input, actorUserId }),
    backfillLogosAndPhotos: (input) =>
      adminOnly(async () => {
        const coverage = await logoAndPhotoCoverage(db);
        if (!input.run) {
          const plan = await backfillPlan(db);
          return { coverage, wouldQueue: { companies: plan.logos.length, photoCompanies: plan.photos.length, people: plan.people.length } };
        }
        return { coverage, queued: await db.transaction((tx) => queueLogoAndPhotoBackfill(tx, actorUserId)) };
      }),
    bulkEnrichContacts: (input) => bulkEnrichContacts({ contactIds: input.contactIds, actorUserId }),
    getSupportConversations: async ({ contactId, companyId }) => {
      if (Boolean(contactId) === Boolean(companyId)) throw new ToolInputError("Give contactId or companyId, one of the two.");
      return contactId ? contactSupport(db, contactId, actorUserId) : companySupport(db, companyId!, actorUserId);
    },
    getContactMarketing: (input) => marketingOf(db, { contactId: input.contactId, userId: actorUserId }),
    getRecordMarketing: (input) => marketingOfRecord(db, { subject: marketingSubject(input), userId: actorUserId }),
    stopRecordOutreach: async (input) => {
      const done = await stopRecordOutreach(db, { subject: marketingSubject(input), userId: actorUserId });
      if (!done.ok) throw new ToolInputError(done.words);
      return done;
    },
    addContactToSequence: async (input) => {
      const done = await addToGrowthSequence(db, { contactId: input.contactId, sequenceId: input.sequenceId, reason: input.reason ?? null, key: input.requestId ?? newId("add"), userId: actorUserId });
      if (!done.ok) throw new ToolInputError(done.words);
      return done;
    },
    stopContactOutreach: async (input) => {
      const done = await stopGrowthOutreach(db, { contactId: input.contactId, userId: actorUserId });
      if (!done.ok) throw new ToolInputError(done.words);
      return done;
    },
    getClientShelf: async (input) => {
      if (!input.dealId) {
        if (!input.companyId) throw new ToolInputError("Send companyId or dealId.");
        return clientShelf(db, { companyId: input.companyId, dealId: null, userId: actorUserId });
      }
      const [deal] = await db.select({ companyId: dealsTable.companyId }).from(dealsTable).where(eq(dealsTable.id, input.dealId)).limit(1);
      if (!deal) throw new ToolInputError(`No deal ${input.dealId}: take the id from list_deals or search_records.`);
      return clientShelf(db, { companyId: deal.companyId, dealId: input.dealId, userId: actorUserId });
    },
    getCompanyWork: async ({ companyId, dealId }) => ({
      ...(await workOf(db, { companyId, userId: actorUserId })),
      ...(dealId ? { madeFromDeal: await madeFromDeal(db, { dealId, userId: actorUserId }) } : {}),
    }),
    createDeal: (input) =>
      db.transaction(async (tx) => {
        const dealId = await createDealForPerson(
          tx,
          {
            title: input.title,
            pipelineId: input.pipelineId,
            contactId: input.contactId,
            companyId: input.companyId,
            stageId: input.stageId,
            value: input.value,
            currency: input.currency,
            ownerId: input.ownerId,
            expectedClose: input.expectedClose,
            location: input.location,
          },
          { actorUserId, source: "mcp" },
        );
        if (input.customFields) await setCustomValues(tx, { entity: "deal", recordId: dealId, values: input.customFields, actorUserId });
        await enforceRequired(tx, "deal", dealId);
        return { dealId };
      }),
    moveDealStage: (input) =>
      db.transaction(async (tx) => {
        const moved = await moveDealStage(tx, {
          dealId: input.dealId,
          toStageId: input.toStageId,
          lostReason: input.lostReason,
          earlierMoveWasMistake: input.earlierMoveWasMistake,
          agreedStartAt: input.agreedStartAt ? new Date(input.agreedStartAt) : undefined,
          actorUserId,
        });
        if (moved.ok) await enforceRequired(tx, "deal", input.dealId);
        // Won at one figure while the customer's quote says another: said, and left for the person to decide.
        const otherValue = moved.ok ? await quoteValueOnWin(tx, input) : null;
        return otherValue ? { ...moved, otherValue } : moved;
      }),
    addNote: (input) =>
      db.transaction(async (tx) => {
        const subjectId = input.dealId ?? input.contactId ?? input.companyId;
        if (!subjectId) throw new ToolInputError("Provide a contactId, a dealId or a companyId for the note.");
        const { kind, participants, durationMinutes, outcomeSummary, followUpTitle, followUpDays } = input;
        if (kind || participants || durationMinutes !== undefined || outcomeSummary || followUpTitle) {
          const logged = await logComposerEntry(
            tx,
            {
              kind: kind ?? "note",
              body: input.body,
              contactId: input.contactId,
              dealId: input.dealId,
              companyId: input.companyId,
              participants,
              durationMinutes,
              outcomeSummary,
              followUpTitle,
              followUpDays,
            },
            actorUserId,
          );
          return { activityId: logged.activityId, followUpTaskId: logged.followUpTaskId };
        }
        const activityId = await recordActivity(tx, {
          kind: "note",
          subjectType: input.dealId ? "deal" : input.contactId ? "contact" : "company",
          subjectId,
          contactId: input.contactId ?? null,
          dealId: input.dealId ?? null,
          actorUserId,
          title: "Note",
          body: input.body,
        });
        return { activityId };
      }),
    resolveStageProposal: (input) =>
      db.transaction(async (tx) => {
        const resolved = await resolveProposal(tx, { ...input, actorUserId });
        const otherValue = resolved.ok && "won" in resolved && resolved.won ? await readQuoteBesideValue(tx, resolved.dealId) : null;
        return otherValue ? { ...resolved, otherValue } : resolved;
      }),
    prepareDealPaper: (input) =>
      db.transaction((tx) => preparePaperNow(tx, { dealId: input.dealId, kind: input.kind, actorUserId })),
    sendDealPaper: (input) => sendPaper(db, { dealId: input.dealId, kind: input.kind, actorUserId }),
    setDealPaperSubject: (input) =>
      redrawPaperSubject(db, { dealId: input.dealId, kind: input.kind, subject: input.subject, actorUserId }),
    createTask: (input) =>
      db.transaction(async (tx) => {
        // An agent creating a follow-up for a rep names the rep; left out, the task stays the caller's.
        const ownerId = input.ownerId ?? actorUserId;
        const owner = await activeOwnerName(tx, ownerId);
        if (input.ownerId && owner === null) throw new ToolInputError(NO_ACTIVE_OWNER);
        const taskId = await createTask(tx, {
          title: input.title,
          body: input.body ?? null,
          contactId: input.contactId ?? null,
          dealId: input.dealId ?? null,
          partnerId: input.partnerId ?? null,
          ...(input.companyId && !input.contactId && !input.dealId
            ? { subjectType: "company" as const, subjectId: input.companyId }
            : {}),
          kind: input.kind ?? null,
          dueAt: input.dueAt ? dueAtFrom(input.dueAt) : null,
          ownerId,
          createdBy: actorUserId,
        });
        return { taskId, ownerId, owner };
      }),
    dismissTask: async (input) => ({ok:await db.transaction(tx=>dismissTask(tx,input.taskId,actorUserId))}),
    restoreTask: async (input) => ({ok:await db.transaction(tx=>restoreTask(tx,input.taskId,actorUserId))}),
    completeTask: (input) =>
      db.transaction(async (tx) => {
        await completeTask(tx, input.taskId, actorUserId);
        return { ok: true as const };
      }),
    reopenTask: async (input) => ({ ok: await db.transaction((tx) => reopenTask(tx, input.taskId, actorUserId)) }),
    updateTask: (input) =>
      db.transaction((tx) =>
        updateTask(
          tx,
          input.taskId,
          {
            title: input.title,
            body: input.body,
            dueAt: input.dueAt === undefined ? undefined : input.dueAt ? dueAtFrom(input.dueAt) : null,
            ownerId: input.ownerId,
          },
          actorUserId,
        ),
      ),
    sendRebookEmail: (input) => sendRebookEmail(db, input.taskId, actorUserId),
    // No transaction: a read and an outbound CloudTalk call. The finished call is logged later by the
    // CloudTalk webhook.
    startCall: (input) =>
      startCall(db, {
        actorUserId,
        contactId: input.contactId,
        field: input.field,
        number: input.number,
      }),
    ...lifecycleBindings(ctx),
    ...entityEditBindings(ctx),
    ...templateBindings(ctx),
    ...ownBindings(ctx),
    ...adminBindings(ctx),
    ...customizeBindings(ctx),
    ...importBindings(ctx),
    ...surfaceBindings(ctx),
  };
}
