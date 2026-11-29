import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMcpHttpServer, LARGE_BODY_MAX_BYTES, LARGE_BODY_TOOLS } from "./http-server";
import type { CrmReadLayer, CrmWriteLayer } from "./server";

const KEY = "fmk_valid_key_for_alice";
const ALICE = "usr_alice";

// Self-contained fakes — no DB, no shared state with server.test.ts. Only the
// methods the tests invoke return meaningful data; the rest are typed stubs.
const fakeCrm: CrmReadLayer = {
  listLeads: async () => ({ rows: [], total: 0 }),
  getLead: async () => null,
  leadStageHistory: async () => [],
  listMilestones: async () => [],
  listLeadMeetings: async () => ({ meetings: [], rebookOverdue: false, nextSteps: [] }),
  automaticStageMoves: async () => [],
  listDocumentViews: async () => [],
  listStageProposals: async () => [],
  signatureToKickoff: async () => ({
    days: 90,
    won: 0,
    withSignature: 0,
    signatureToConfirmation: { deals: 0, medianDays: null },
    confirmationToKickoff: { deals: 0, medianDays: null },
    kickoffWaiting: 0,
    noKickoff: 0,
    rows: [],
    truncated: false,
  }),
  salesCycleTimes: async () => ({
    from: new Date(0),
    to: new Date(0),
    won: { count: 0, avgDays: null, medianDays: null, fromOpening: 0 },
    lost: { count: 0, avgDays: null, medianDays: null, fromOpening: 0 },
    steps: [],
    closed: [],
    open: [],
  }),
  documentViewOutcomes: async () => ({
    days: 30,
    callWithinMinutes: 30,
    signWithinHours: 24,
    views: 0,
    pushed: 0,
    calledWithin30m: 0,
    called: { views: 0, decided: 0, signedWithin24h: 0 },
    notCalled: { views: 0, decided: 0, signedWithin24h: 0 },
    sentToSigned: { nda: { label: "NDA", signed: 0, medianDays: null }, sow: { label: "SOW", signed: 0, medianDays: null } },
    truncated: false,
    rows: [],
  }),
  listPartnerLeads: async () => ({ rows: [], total: 0 }),
  getPartnerLead: async () => null,
  listPartners: async () => ({ rows: [], total: 0 }),
  getPartner: async () => null,
  listPartnerPayouts: async () => ({ rows: [], total: 0 }),
  getPartnerSummary: async () => ({}),
  listContacts: async () => ({}),
  searchRecords: async () => ({ people: [], deals: [], companies: [], partners: [], tasks: [] }),
  getContact: async () => null,
  dealsForContact: async () => [],
  listMissedCallers: async () => [],
  listDealPaper: async () => ({ papers: [] }),
  listTasks: async () => [],
  getTask: async () => null,
  findContactByPhone: async () => null,
  prospectSearch: async () => ({
    requestId: "req_1",
    total: 0,
    page: 0,
    candidates: [],
    creditsCharged: 0,
  }),
  lookupByLinkedin: async () => null,
  lushaCreditUsage: async () => ({ total: 1500, used: 0, remaining: 1500 }),
  listDeals: async () => ({ rows: [], total: 0 }),
  listLostDeals: async () => [],
  getDeal: async (id) => ({ id, title: "Fake Deal" }),
  getCall: async (callId) => ({ id: callId, aiNotes: "Fake notes" }),
  getCompany: async () => null,
  getCompanyBrandKit: async () => null,
  timeline: async () => [],
  getActivity: async () => null,
  findRecordFromSource: async () => ({ found: false }),
  leadsFunnel: async () => ({}),
  leadDecisions: async () => ({}),
  funnelForPipeline: async () => [],
  sourceBreakdown: async () => [],
  leadsTrend: async () => [],
  responsiveness: async () => ({}),
  callActivity: async () => ({}),
  listMeetings: async () => [],
  listRecentCalls: async () => ({ rows: [], total: 0 }),
  listCampaigns: async () => [],
  listUsers: async () => [],
  listCompanies: async () => [],
  listDuplicateCompanies: async () => [],
  listSites: async () => [],
  listProducts: async () => [],
  listPriceLists: async () => [],
  listPricedProducts: async () => [],
  listBundles: async () => [],
  expandBundle: async () => [],
  listQuotes: async () => [],
  getQuote: async () => null,
  listTemplates: async () => [],
  listSequences: async () => [],
  listSettings: async () => [],
  describeInstance: async () => ({ modules: [], integrations: [] }),
  listTargets: async () => [],
  pipelineByStage: async () => ({
    stages: [],
    totalOpenCentimes: "0",
    totalWeightedCentimes: "0",
  }),
  listPipelines: async () => [],
  revenueKpis: async () => ({
    closedRevenueCentimes: "0",
    wonCount: 0,
    lostCount: 0,
    winRatePct: null,
    avgDealSizeCentimes: null,
  }),
  topOfFunnel: async () => ({
    stages: [],
    overallConversion: 0,
    window: { from: "", to: "" },
    previousWindow: { from: "", to: "" },
  }),
  forecastByMonth: async () => [],
  targetProgress: async () => ({
    period: "month",
    periodStart: "2026-08-01",
    periodEnd: "2026-09-01",
    team: null,
    reps: [],
  }),
  getDealPrediction: async () => null,
  getDealSignals: async () => null,
  forecastError: async () => [],
  teamNarrative: async () => null,
  listDealPredictions: async () => [],
  pipelineForecastComparison: async () => ({
    openValues: [],
    standardWeightedValues: [],
    claudePredictedValues: [],
    predictionCoveragePct: 0,
  }),
  predictedCloseVariance: async () => [],
  predictionAccuracy: async () => ({
    scoredDeals: 0,
    wonCount: 0,
    lostCount: 0,
    avgProbWon: null,
    avgProbLost: null,
    brierScore: null,
  }),
  riskiestDeals: async () => [],
};

// Records which user id the write layer was built for, proving per-user attribution.
let lastWriteActor: string | null = null;
const makeFakeWrite = (caller: { userId: string; role: string }): CrmWriteLayer => {
  lastWriteActor = caller.userId;
  return {
    addDealContact: async () => ({ added: true, contactId: "cnt_extra" }),
    removeDealContact: async () => ({ removed: true }),
    createSite: async () => ({ siteId: "ste_new" }),
    updateSite: async () => {},
    deleteSite: async () => ({ deleted: true }),
    addSiteContact: async () => ({ added: true }),
    createProduct: async () => ({ productId: "prd_new" }),
    updateProduct: async () => {},
    deleteProduct: async () => ({ deleted: true }),
    createPriceList: async () => ({ priceListId: "pls_new" }),
    updatePriceList: async () => {},
    deletePriceList: async () => ({ deleted: true }),
    setPrice: async () => {},
    removePrice: async () => ({ removed: true }),
    createBundle: async () => ({ bundleId: "bnd_new" }),
    updateBundle: async () => {},
    deleteBundle: async () => ({ deleted: true }),
    setBundleItem: async () => {},
    removeBundleItem: async () => ({ removed: true }),
    createQuote: async () => ({ quoteId: "qte_new", quoteNo: 1 }),
    addQuoteLine: async () => ({ lineId: "qln_new" }),
    addBundleToQuote: async () => ({ added: 2, unpriced: 0 }),
    updateQuote: async () => {},
    updateQuoteLine: async () => {},
    removeQuoteLine: async () => ({ removed: true }),
    deleteQuote: async () => ({ removed: true }),
    removeSiteContact: async () => ({ removed: true }),
    createLead: async () => ({
      contactId: "cnt_new",
      leadId: "lead_new",
      createdLead: true,
    }),
    importLeads: async () => ({ created: 0, merged: 0, skipped: 0, skippedDuplicates: [], refused: [], filled: 0 }),
    createLeadFromMeeting: async () => ({
      createdLeadIds: ["lead_new"],
      matchedContacts: 1,
    }),
    createPartnerLead: async () => ({
      contactId: "cnt_new",
      companyId: null,
      partnerLeadId: "plead_new",
    }),
    convertPartnerLead: async () => ({ partnerId: "prt_new" }),
    updatePartner: async () => ({ ok: true as const }),
    createPartner: async () => ({ partnerId: "prt_new" }),
    setPartnerAttribution: async () => ({ ok: true as const }),
    confirmPartnerPercentage: async () => ({ ok: true as const }),
    recordPartnerPayout: async () => ({ payoutId: "ppo_new" }),
    setReferralRevenueStart: async () => ({ ok: true as const }),
    assignLeads: async () => ({ assigned: 0, refused: 0, reasons: [] }),
    advanceLeadsStatus: async () => ({ moved: 0, refused: 0, reasons: [] }),
    assignDeals: async () => ({ assigned: 0, refused: 0, reasons: [] }),
    moveDealsStage: async () => ({ moved: 0, refused: 0, reasons: [] }),
    advanceLeadStatus: async () => ({ ok: true as const }),
    logOutreach: async () => ({ ok: true as const, activityId: "act_x", moved: false }),
    deleteLead: async () => ({ ok: true as const, deletedContact: true }),
    disqualifyLead: async () => ({ ok: true as const }),
    qualifyLead: async () => ({ dealId: "dl_new", joined: false }),
    createContact: async () => ({ contactId: "cnt_new", created: true }),
    updateContact: async () => ({ ok: true as const }),
    enrichContact: async () => ({
      ok: true as const,
      filled: [],
      creditsCharged: 0,
      doNotCall: false,
    }),
    importProspects: async () => ({
      ok: true as const,
      created: [],
      skipped: 0,
      errors: 0,
      creditsCharged: 0,
    }),
    lushaPersonLookup: async () => ({ ok: true as const, found: false as const, creditsCharged: 0 as const }),
    captureFromLinkedin: async () => ({
      ok: true as const,
      alreadyExisted: false as const,
      leadId: "lead_new",
      contactId: "cnt_new",
      enriched: true,
      filled: [],
      creditsCharged: 0,
      doNotCall: false,
    }),
    captureCompanyFromLinkedin: async () => ({
      ok: true as const,
      alreadyExisted: false as const,
      companyId: "cmp_new",
      enriched: true,
      filled: [],
      creditsCharged: 0,
    }),
    enrichCompany: async () => ({
      ok: true as const,
      filled: [],
      creditsCharged: 0,
    }),
    refreshCompanyBrandKit: async () => ({ ok: true as const, kit: {} }),
    refreshContactPhoto: async () => ({ queued: true, sources: [] }),
    backfillLogosAndPhotos: async () => ({}),
    relinkCalls: async () => ({}),
    bulkEnrichContacts: async () => ({
      queued: 0,
      duplicates: 0,
      capped: false,
    }),
    createDeal: async () => ({ dealId: "dl_new" }),
    moveDealStage: async () => ({ ok: true }),
    addNote: async () => ({ activityId: "act_new" }),
    createTask: async () => ({ taskId: "tsk_new", ownerId: "usr_1", owner: "Test User" }),
    reopenLead: async () => ({ ok: true as const, status: "new", ownerId: null }),
    resolveStageProposal: async () => ({ ok: true, dealId: "dl_1" }),
    prepareDealPaper: async () => ({ ok: true }),
    sendDealPaper: async () => ({ ok: true }),
    setDealPaperSubject: async () => ({ ok: true }),
    dismissTask: async()=>({ok:true}),
    restoreTask: async()=>({ok:true}),
    completeTask: async () => ({ ok: true as const }),
    reopenTask: async () => ({ ok: true }),
    updateTask: async () => ({ ok: true, changed: [] }),
    sendRebookEmail: async () => ({ ok: true, message: "Rebook email sent." }),
    startCall: async () => ({ ok: true as const }),
    mergeCompanies: async () => ({ merged: 0 }),
    updateCompany: async () => ({ ok: true as const }),
    updateLead: async () => ({ ok: true as const }),
    updateDeal: async () => ({ ok: true as const }),
    updateCall: async () => ({ ok: true as const }),
    deleteCall: async () => ({ ok: true }),
    updateActivity: async () => ({ ok: true }),
    deleteActivity: async () => ({ ok: true }),
    deleteMeeting: async () => ({ activities: 1 }),
    createTemplate: async () => ({ templateId: "tpl_new" }),
    updateTemplate: async () => ({ ok: true }),
    deleteTemplate: async () => ({ ok: true }),
    listActivity: async () => [],
    salesOverview: async () => ({ totals: [], pipelines: [] }),
    outreachActivity: async () => ({ attempts: 0 }),
    callTargetProgress: async () => ({ targets: [] }),
    periodReport: async () => ({}),
    myWeek: async () => {
      throw new Error("not exercised over HTTP");
    },
    listBrands: async () => [],
    updateBrand: async () => ({ ok: true as const }),
    listTeamRoles: async () => [],
    listPartnerPortalAccounts: async () => [],
    listJobs: async () => [],
    describePaperTemplate: async () => ({ ok: true }),
    previewPaperSubject: async () => ({ outcome: "nothing_to_read" }),
    pushReach: async () => [],
    listSyncedEmails: async () => [],
    getJob: async () => null,
    retryJob: async () => ({ ok: true as const, eventId: "evt_1" }),
    setStageProbability: async () => ({ ok: true as const }),
    setPulseHandoffStage: async () => ({ ok: true as const }),
    renamePipeline: async () => ({ ok: true as const }),
    renameStage: async () => ({ ok: true as const }),
    updateStage: async () => ({ ok: true as const }),
    addStage: async () => ({ stageId: "stg_1", slug: "stage" }),
    moveStage: async () => ({ ok: true as const }),
    removeStage: async () => ({ ok: true as const }),
    archiveStage: async () => ({ ok: true as const, moved: 0 }),
    createPipeline: async () => ({ pipelineId: "pip_new", slug: "new" }),
    duplicatePipeline: async () => ({ pipelineId: "pip_copy", slug: "copy" }),
    archivePipeline: async () => ({ ok: true as const }),
    setCampaignSignalPacks: async () => ({ signalPacks: [], acceptAs: "lead" as const }),
    createSequence: async () => ({ sequenceId: "seq_1", slug: "s" }),
    updateSequence: async () => ({ ok: true as const }),
    setTestRecord: async () => ({ ok: true as const, changed: false }),
    deleteDeal: async () => ({ ok: true as const, revertedLeads: [] }),
    deleteCompany: async () => ({ ok: true as const }),
    markOpportunityMilestone: async () => ({ id: "ms_x" }),
    voidMilestone: async () => ({ ok: true as const, voided: [] }),
    addLeadMeeting: async () => ({ meetingId: "mtg_x" }),
    setMeetingOutcome: async () => ({ ok: true as const, rescheduledToId: null, rebookTaskId: null }),
    removeLeadMeeting: async () => ({ ok: true as const }),
    setSetting: async () => ({ ok: true as const }),
    addCompanyAlias: async () => ({ id: "cal_x", created: true }),
    removeCompanyAlias: async () => ({ ok: true as const }),
    setUserDisabled: async () => ({ ok: true }),
    revokeInvite: async () => ({ ok: true as const }),
    revokeMcpKey: async () => ({ ok: true }),
    archiveContact: async () => ({ ok: true as const }),
    unarchiveContact: async () => ({ ok: true as const }),
    setMyAlerts: async () => ({ newLeads: true, team: true }),
    archiveCampaign: async () => ({ ok: true as const }),
    deleteCampaign: async () => ({ ok: true }),
    updatePartnerLead: async () => ({ ok: true as const }),
    advancePartnerLeadStatus: async () => ({ ok: true as const }),
    disqualifyPartnerLead: async () => ({ ok: true as const }),
    removePartnerAgreementFile: async () => ({ ok: true as const }),
    setPortalAccountDisabled: async () => ({ ok: true as const }),
    disconnectGoogle: async () => ({ ok: true as const }),
    disconnectMicrosoft: async () => ({ ok: true as const }),
    fillContactPhotos: async () => ({ updated: 0, connected: false }),
    listAutomations: async () => [],
    createAutomation: async () => ({ ruleId: "rul_new" }),
    updateAutomation: async () => ({ ok: true }),
    setAutomationEnabled: async () => ({ ok: true as const }),
    deleteAutomation: async () => ({ ok: true }),
    setTarget: async () => ({ targetId: "tgt_new", created: true }),
    setCallTarget: async () => ({ targetId: "ctgt_new", created: true }),
    recomputeDealPrediction: async () => ({ enqueued: true }),
    createCompany: async () => ({ companyId: "cmp_new" }),
    listMyMcpKeys: async () => [],
    listPendingInvites: async () => [],
    dataModel: { listFields: async () => [], countByField: async () => ({}), columnTotals: async () => ({}) },
    reports: {
      runReport: async () => ({ kind: "metric" as const, value: 0 }),
      salesFunnel: async () => ({}),
      meetingStats: async () => ({}),
      outreachToPipeline: async () => ({}),
    },
    dashboards: {
      listDashboards: async () => ({ dashboards: [] }),
      listDashboardTemplates: async () => ({ shipped: [], team: [] }),
      getDashboard: async () => ({}),
      createDashboard: async () => ({ id: "dsh_1", dropped: [] }),
      updateDashboard: async () => ({ version: 2 }),
      deleteDashboard: async () => ({ ok: true }),
      setDefaultDashboard: async () => ({ scope: "me", dashboardId: "overview" }),
      getOverviewLayout: async () => ({}),
      setOverviewLayout: async () => ({}),
      getSidebarLayout: async () => ({}),
      setSidebarLayout: async () => ({}),
      setRecordLayout: async () => ({}),
    },
    setup: {
      exportConfiguration: async () => ({}),
      applyConfiguration: async () => ({}),
    },
    notificationRules: {
      listNotificationRules: async () => [],
      setNotificationRule: async () => ({}),
      listMyNotifications: async () => ({ unread: 0, notifications: [] }),
      markMyNotificationsRead: async () => ({ marked: 0 }),
    },
    picklists: {
      listPicklists: async () => [],
      setPicklistOption: async () => ({}),
      mergePicklistOption: async () => ({}),
    },
    imports: {
      importDeals: async () => ({ created: 1, duplicates: [], refused: [] }),
      importNotes: async () => ({ created: 0, duplicates: [], refused: [] }),
      importTasks: async () => ({ created: 0, duplicates: [], refused: [] }),
      importContacts: async () => ({ created: 0, merged: 0, skipped: 0, skippedDuplicates: [], refused: [] }),
      importCompanies: async () => ({ created: 0, merged: 0, skipped: 0, refused: [] }),
      importPartners: async () => ({ created: 0, skipped: 0, deduped: 0 }),
      importPartnerLeads: async () => ({ created: 0, skipped: 0, deduped: 0 }),
      importProducts: async () => ({ created: 0, updated: 0, priced: 0, skipped: 0 }),
    },
    leadStages: {
      listLeadStages: async () => [],
      setLeadStage: async () => [],
    },
    milestoneSteps: {
      listMilestoneSteps: async () => [],
      setMilestoneStep: async () => [],
    },
    paperKinds: {
      listPaperKinds: async () => [],
      setPaperKind: async () => [],
    },
    savedViews: {
      listSavedViews: async () => [],
      saveView: async () => ({}),
      deleteView: async () => ({ ok: true }),
      pinView: async () => ({}),
      listFavourites: async () => [],
      setFavourite: async () => [],
      listColumns: async () => ({}),
      setListColumns: async () => null,
    },
    customFields: {
      createCustomField: async () => ({}),
      updateCustomField: async () => ({}),
    },
    outbound: {
      agentPosts: async () => ({ posts: [] }),
      agentReads: async () => ({ leads: [], reads: [] }),
      sendAgentFeedback: async () => ({ ts: "1.000001", permalink: null, noteId: "act_1" }),
    },
  };
};

// Fake auth: only KEY resolves, to ALICE — an admin, so the admin-only tools
// register too (the transport tests assert the full tool count).
const authenticate = async (token: string) =>
  token === KEY ? { userId: ALICE, role: "admin", keyId: "mck_test" } : null;

let server: Server;
let endpoint: URL;

beforeAll(async () => {
  server = createMcpHttpServer({
    crm: fakeCrm,
    authenticate,
    writeFor: makeFakeWrite,
    // Undefined is "every module, every integration" — what this transport
    // test wants, and a decision it now has to state.
    enabledModules: undefined,
    enabledIntegrations: undefined,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  endpoint = new URL(`http://127.0.0.1:${port}/mcp`);
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function newClient(token?: string) {
  const transport = new StreamableHTTPClientTransport(endpoint, {
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
  });
  const client = new Client({ name: "test", version: "0.0.0" }, { capabilities: {} });
  return { transport, client };
}

const firstText = (r: Awaited<ReturnType<Client["callTool"]>>) =>
  JSON.parse((r.content as Array<{ text: string }>)[0]!.text);

describe("mcp http transport — auth", () => {
  it("rejects a request with no bearer token", async () => {
    const { transport, client } = newClient();
    await expect(client.connect(transport)).rejects.toThrow();
  });

  it("rejects an unknown/revoked key", async () => {
    const { transport, client } = newClient("fmk_not_a_real_key");
    await expect(client.connect(transport)).rejects.toThrow();
  });

  it("accepts a lowercase `bearer` scheme (RFC 7235, case-insensitive)", async () => {
    const transport = new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { authorization: `bearer ${KEY}` } },
    });
    const client = new Client({ name: "test", version: "0.0.0" }, { capabilities: {} });
    await client.connect(transport); // must not throw (401) despite the lowercase scheme
    expect((await client.listTools()).tools).toHaveLength(292);
    await client.close();
  });

  // claude.ai's "No sign-in" + Request headers: a key in x-api-key or
  // x-auth-token (bare or with a Bearer prefix) authenticates like Authorization.
  for (const [header, value] of [
    ["x-api-key", KEY],
    ["x-auth-token", `Bearer ${KEY}`],
  ] as const) {
    it(`accepts a key in ${header}`, async () => {
      const transport = new StreamableHTTPClientTransport(endpoint, {
        requestInit: { headers: { [header]: value } },
      });
      const client = new Client({ name: "test", version: "0.0.0" }, { capabilities: {} });
      await client.connect(transport);
      expect((await client.listTools()).tools).toHaveLength(292);
      await client.close();
    });
  }

  it("does not fall through to x-api-key when Authorization is present but bad", async () => {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: "Bearer fmk_not_a_real_key",
        "x-api-key": KEY,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer realm="fennec-mcp"/);
  });

  it("names the codefox gateway when it refuses a retired credential", async () => {
    const gatewayUrl = "https://admin.example.test/api/suite/mcp";
    const s = createMcpHttpServer({
      crm: fakeCrm,
      authenticate,
      writeFor: makeFakeWrite,
      gatewayUrl,
      enabledModules: undefined,
      enabledIntegrations: undefined,
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    try {
      const res = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`, {
        method: "POST",
        headers: { authorization: "Bearer fmk_old_key", "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain(`connect ${gatewayUrl} instead`);
      expect((await res.json()).error.message).toContain(gatewayUrl);
    } finally {
      await new Promise<void>((r) => s.close(() => r()));
    }
  });

  it("rejects an oversized body with 413 (not OOM)", async () => {
    // Own server — the oversized upload closes its connection, so isolate it from
    // the shared server the other tests reuse.
    const s = createMcpHttpServer({
      crm: fakeCrm,
      authenticate,
      writeFor: makeFakeWrite,
      enabledModules: undefined,
      enabledIntegrations: undefined,
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const { port } = s.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${KEY}`,
        "content-type": "application/json",
      },
      body: "x".repeat(1_100_000), // > 1 MB cap
    });
    expect(res.status).toBe(413);
    await new Promise<void>((r) => s.close(() => r()));
  });

  describe("large bodies (document uploads)", () => {
    let big: Server;
    let url: string;
    beforeAll(async () => {
      big = createMcpHttpServer({
        crm: fakeCrm,
        authenticate,
        writeFor: makeFakeWrite,
        enabledModules: undefined,
        enabledIntegrations: undefined,
      });
      await new Promise<void>((r) => big.listen(0, "127.0.0.1", r));
      url = `http://127.0.0.1:${(big.address() as AddressInfo).port}/mcp`;
    });
    afterAll(async () => {
      await new Promise<void>((r) => big.close(() => r()));
    });

    const call = (tool: string, bytes: number, auth = true) =>
      fetch(url, {
        method: "POST",
        headers: {
          ...(auth ? { Authorization: `Bearer ${KEY}` } : {}),
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: tool, arguments: { documentId: "dcm_1", fileBase64: "A".repeat(bytes) } },
        }),
      });

    it("reads a 3 MB add_document or add_document_version call past the 1 MB cap", async () => {
      for (const tool of LARGE_BODY_TOOLS) {
        const res = await call(tool, 3_000_000);
        expect(res.status, tool).toBe(200);
        await res.text();
      }
    });

    it("refuses the same body to any other tool with 413", async () => {
      const res = await call("create_lead", 3_000_000);
      expect(res.status).toBe(413);
      expect((await res.json()).error.message).toMatch(/add_document/);
    });

    // FNC-529: the CSV imports keep the 1 MB cap, as their descriptions say; a
    // larger file goes in parts. Under the cap the call is read and answered.
    it("keeps the 1 MB cap for the CSV imports, and reads one under it", async () => {
      const send = (bytes: number) =>
        fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${KEY}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "import_deals", arguments: { csv: `Title\n${"A".repeat(bytes)}` } } }),
        });
      const over = await send(1_500_000);
      expect(over.status).toBe(413);
      await over.text();
      const under = await send(900_000);
      expect(under.status).toBe(200);
      expect(await under.text()).toContain("created");
    });

    // Linux-only: the server answers 413 and closes without reading the body, and macOS resets the client's write (ECONNRESET) before it reads the answer; the verify run before a deploy covers it, on Linux.
    it.skipIf(process.platform !== "linux")("refuses a body over the ceiling with 413, even to add_document", async () => {
      const res = await call("add_document", LARGE_BODY_MAX_BYTES + 1);
      expect(res.status).toBe(413);
    });

    it("refuses an unauthenticated large body with 401 before reading it", async () => {
      // Over the ceiling, so a server that read before authenticating would answer 413.
      const res = await call("add_document", LARGE_BODY_MAX_BYTES + 1, false);
      expect(res.status).toBe(401);
    });

    it.skipIf(process.platform !== "linux")("keeps the 1 MB cap for every call while the documents module is off", async () => {
      const off = createMcpHttpServer({
        crm: fakeCrm,
        authenticate,
        writeFor: makeFakeWrite,
        enabledModules: ["acquisition", "partners"],
        enabledIntegrations: undefined,
      });
      await new Promise<void>((r) => off.listen(0, "127.0.0.1", r));
      try {
        const res = await fetch(`http://127.0.0.1:${(off.address() as AddressInfo).port}/mcp`, {
          method: "POST",
          headers: { Authorization: `Bearer ${KEY}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_document", arguments: { fileBase64: "A".repeat(3_000_000) } } }),
        });
        expect(res.status).toBe(413);
        expect((await res.json()).error.message).not.toMatch(/36 MiB/);
      } finally {
        await new Promise<void>((r) => off.close(() => r()));
      }
    });
  });
});

describe("mcp http transport — tools", () => {
  it("advertises all read + write tools with a valid key", async () => {
    const { transport, client } = newClient(KEY);
    await client.connect(transport);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("list_leads");
    expect(names).toContain("create_lead");
    expect(names).toContain("get_deal_signals");
    expect(names).toContain("forecast_error");
    expect(names).toContain("team_narrative");
    expect(names).toHaveLength(292); // retired Pulse evidence controls are absent
    await client.close();
  });

  it("calls a read tool over HTTP", async () => {
    const { transport, client } = newClient(KEY);
    await client.connect(transport);
    const r = await client.callTool({
      name: "get_deal",
      arguments: { id: "dl_1" },
    });
    expect(firstText(r)).toMatchObject({ id: "dl_1", title: "Fake Deal" });
    await client.close();
  });

  it("calls a write tool and attributes it to the authenticated user", async () => {
    lastWriteActor = null;
    const { transport, client } = newClient(KEY);
    await client.connect(transport);
    const r = await client.callTool({
      name: "create_lead",
      arguments: { name: "Ada Lovelace", email: "ada@example.com" },
    });
    expect(firstText(r)).toMatchObject({
      leadId: "lead_new",
      createdLead: true,
    });
    expect(lastWriteActor).toBe(ALICE); // write layer built for the key's owner
    await client.close();
  });
});

describe("mcp http transport — calls refused before any tool runs", () => {
  it("records an unknown tool and refused arguments on the audit rail as failed", async () => {
    const failed: Array<[string, string]> = [];
    const audited = createMcpHttpServer({
      crm: fakeCrm,
      authenticate,
      writeFor: makeFakeWrite,
      auditFor: () => ({
        before: async () => ({ refuse: false as const }),
        succeed: async () => {},
        fail: async (tool, _args, err) => {
          failed.push([tool, (err as Error).message]);
        },
        refuse: async () => {},
      }),
      enabledModules: undefined,
      enabledIntegrations: undefined,
    });
    await new Promise<void>((resolve) => audited.listen(0, "127.0.0.1", resolve));
    const { port } = audited.address() as AddressInfo;
    const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${KEY}` } },
    });
    const client = new Client({ name: "test", version: "0.0.0" }, { capabilities: {} });
    await client.connect(transport);
    expect((await client.callTool({ name: "create_lead", arguments: { name: 42 } })).isError).toBe(true);
    expect((await client.callTool({ name: "no_such_tool", arguments: {} })).isError).toBe(true);
    await client.callTool({ name: "get_deal", arguments: { id: "dl_1" } });
    await client.close();
    await new Promise<void>((resolve) => audited.close(() => resolve()));
    expect(failed).toEqual([
      ["create_lead", "invalid_arguments"],
      ["no_such_tool", "unknown_tool"],
    ]);
  });
});
