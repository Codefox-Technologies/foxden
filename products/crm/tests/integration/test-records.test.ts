import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { and, eq, inArray } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { newId } from "@/common/ids";
import { callRhythm } from "@/modules/reporting/period-views";
import { businessDateString, businessMonth } from "@/common/business-days";

// The screen action runs behind the real `requireAdmin`: a real session row,
// read from this cookie jar. Its redirect throws, as Next's does, so a refusal
// stops the action where Next would.
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  // The Engagement tab's pager reads the URL; no app router mounts here.
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/cache", async (orig) => ({ ...(await orig<Record<string, unknown>>()), revalidatePath: () => {} }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => Object.assign((key: string) => key, { rich: (key: string) => key }) }));

/**
 * Bastian's PRD of 5 October, section 5 rule 7 and section 8 item 12: an admin
 * flags a company, a lead or an opportunity as a test, and every number leaves
 * it out. A flagged company takes everything under it, at read time, so
 * unflagging it puts everything back. Lists still show test records, marked.
 *
 * The windows are 2024 months nothing else in the suite closes a deal in, so
 * the win rates are exact; a report over the last days counts the seed and
 * the other records here too, so it is read before and after and compared.
 */
describe("test records are flagged by a manager and left out of every number", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let reporting: typeof import("@/modules/reporting/service");
  let setTestRecord: typeof import("@/modules/test-records/service").setTestRecord;

  const tag = newId("t").slice(-8);
  const adminId = newId("usr");
  const memberId = newId("usr");
  const repId = newId("usr");
  const brandId = newId("br");
  const pipelineId = newId("pip");
  const pipelineSlug = `test-records-${tag}`;
  const pipelineName = `Sales ${tag}`;
  const stage: Record<string, string> = {};
  // The test company: two people (Sam, converted, and Lee, whose lead was
  // dropped), one open opportunity, three lost ones and a recent win.
  const testCompanyId = newId("cmp");
  const testCompanyName = `Test Co ${tag}`;
  const testContactId = newId("cnt");
  const testLeadId = newId("lead");
  const droppedContactId = newId("cnt");
  const droppedLeadId = newId("lead");
  const openDealId = newId("dl");
  const lostAloneId = newId("dl");
  const lostBesideWinId = newId("dl");
  const lostRecentId = newId("dl");
  const wonRecentId = newId("dl");
  // A real customer, with the one real win.
  const realCompanyId = newId("cmp");
  const realContactId = newId("cnt");
  const wonDealId = newId("dl");
  // Rob: a lead with no company, flagged on its own, and a call to him.
  const robContactId = newId("cnt");
  const robLeadId = newId("lead");
  // A person with two leads, one of them flagged: still a real person.
  const twoLeadsContactId = newId("cnt");
  const twoLeadsFlaggedId = newId("lead");
  // A branch company whose person shares a meeting attendee's own address.
  const branchCompanyId = newId("cmp");
  const branchContactId = newId("cnt");
  const branchEmail = `sam.example+${tag}@example.test`;
  const partnerId = newId("prt");
  const partnerContactId = newId("cnt");

  /** One test loss and nothing else. */
  const lossAlone = { from: new Date("2024-03-01T00:00:00Z"), to: new Date("2024-04-01T00:00:00Z") };
  /** One real win, and a test loss beside it. */
  const lossBesideWin = { from: new Date("2024-04-01T00:00:00Z"), to: new Date("2024-05-01T00:00:00Z") };
  /** The one call to Rob. */
  const robCall = { from: new Date("2024-06-01T00:00:00Z"), to: new Date("2024-07-01T00:00:00Z") };
  /** The internal meeting with that shared address on it. */
  const meeting = { from: new Date("2024-05-01T00:00:00Z"), to: new Date("2024-06-01T00:00:00Z") };
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
  /** A month ago: a loss inside the win-back hub's twelve-month chart. */
  const lostRecentAt = minutesAgo(30 * 24 * 60);

  async function mcp(caller: { userId: string; role: string }): Promise<Client> {
    const runtime = await import("@/mcp/runtime");
    const { buildServer } = await import("@/mcp/server");
    const server = buildServer(runtime.crm, runtime.buildWriteLayer(caller), caller);
    const client = new Client({ name: "test-records", version: "0.0.0" });
    const [clientEnd, serverEnd] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverEnd), client.connect(clientEnd)]);
    return client;
  }

  async function call(client: Client, name: string, args: Record<string, unknown>) {
    const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text?: string }> };
    expect(res.isError, res.content[0]?.text).toBeFalsy();
    return JSON.parse(res.content[0]?.text ?? "null") as unknown;
  }

  /** Sign the cookie jar in as one user, through a real session row. */
  async function signIn(userId: string) {
    const { createSession } = await import("@/modules/auth/service");
    const { SESSION_COOKIE } = await import("@/lib/session");
    jar.set(SESSION_COOKIE, await createSession(db, userId));
  }

  const flagCompany = (id: string, isTest: boolean) =>
    db.transaction((tx) => setTestRecord(tx, { kind: "company", id, isTest }, adminId));

  const flags = async () => ({
    company: (await db.select({ v: schema.companies.isTest }).from(schema.companies).where(eq(schema.companies.id, testCompanyId)))[0]!.v,
    lead: (await db.select({ v: schema.leads.isTest }).from(schema.leads).where(eq(schema.leads.id, testLeadId)))[0]!.v,
    deal: (await db.select({ v: schema.deals.isTest }).from(schema.deals).where(eq(schema.deals.id, openDealId)))[0]!.v,
  });

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    reporting = await import("@/modules/reporting/service");
    ({ setTestRecord } = await import("@/modules/test-records/service"));

    await db.insert(schema.users).values([
      { id: adminId, email: `${adminId}@codefox.test`, name: "An Admin", role: "admin" },
      { id: memberId, email: `${memberId}@codefox.test`, name: "A Member", role: "member" },
      { id: repId, email: `${repId}@codefox.test`, name: "A Rep", role: "member" },
    ]);
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Test Records" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineSlug, name: pipelineName });
    for (const [key, position, flags] of [
      ["qualified", 0, {}],
      ["proposal", 1, {}],
      ["won", 2, { isWon: true }],
      ["lost", 3, { isLost: true }],
    ] as const) {
      stage[key] = newId("stg");
      await db.insert(schema.pipelineStages).values({ id: stage[key]!, pipelineId, name: key, slug: key, position, ...flags });
    }

    await db.insert(schema.companies).values([
      { id: testCompanyId, name: testCompanyName },
      { id: realCompanyId, name: `Real Customer ${tag}` },
      { id: branchCompanyId, name: `Branch | On-site ${tag}` },
    ]);
    await db.insert(schema.contacts).values([
      { id: testContactId, companyId: testCompanyId, firstName: "Sam", lastName: `Example ${tag}`, source: "manual" },
      { id: droppedContactId, companyId: testCompanyId, firstName: "Lee", lastName: `Sample ${tag}`, source: "manual" },
      { id: realContactId, companyId: realCompanyId, firstName: "Real", lastName: `Buyer ${tag}`, source: "manual" },
      { id: robContactId, firstName: "Rob", lastName: `Solo ${tag}`, source: "manual" },
      { id: twoLeadsContactId, firstName: "Dee", lastName: `Twice ${tag}`, source: "manual" },
      { id: branchContactId, companyId: branchCompanyId, firstName: "Sam", lastName: `Branch ${tag}`, email: branchEmail, normalizedEmail: branchEmail, source: "manual" },
      { id: partnerContactId, firstName: "Pat", lastName: `Partner ${tag}`, source: "manual" },
    ]);
    await db.insert(schema.partners).values({ id: partnerId, contactId: partnerContactId, brandId, name: `Partner ${tag}` });
    // Neither of the test company's leads names a company of its own: it is
    // the person's company that is flagged, which is the fallback the rule reads.
    await db.insert(schema.leads).values([
      { id: testLeadId, contactId: testContactId, brandId, source: "manual", partnerId, leadSource: `src ${tag}` },
      {
        id: droppedLeadId,
        contactId: droppedContactId,
        brandId,
        source: "manual",
        status: "disqualified",
        disqualifiedReasonCode: "not_a_fit",
        disqualifiedAt: minutesAgo(60),
        discoveryCompletedAt: minutesAgo(90),
      },
      { id: robLeadId, contactId: robContactId, brandId, source: "manual", ownerId: repId },
      { id: twoLeadsFlaggedId, contactId: twoLeadsContactId, brandId, source: "manual" },
      { id: newId("lead"), contactId: twoLeadsContactId, brandId, source: "manual" },
    ]);
    const deal = (id: string, companyId: string, contactId: string, over: Partial<typeof schema.deals.$inferInsert>) => ({
      id,
      pipelineId,
      stageId: stage.qualified!,
      contactId,
      companyId,
      title: `Deal ${id}`,
      valueCentimes: 500_000n,
      ...over,
    });
    await db.insert(schema.deals).values([
      deal(openDealId, testCompanyId, testContactId, { ownerId: repId, expectedClose: "2024-08-15", idleDays: 9 }),
      deal(lostAloneId, testCompanyId, testContactId, { stageId: stage.lost!, status: "lost", lostAt: new Date("2024-03-10T09:00:00Z") }),
      deal(lostBesideWinId, testCompanyId, testContactId, { stageId: stage.lost!, status: "lost", lostAt: new Date("2024-04-10T09:00:00Z") }),
      // Opened before they closed, as a real deal is: one that closed no later than it opened is history the cycle cannot measure.
      deal(lostRecentId, testCompanyId, testContactId, { stageId: stage.lost!, status: "lost", lostAt: lostRecentAt, lostReason: "Budget", createdAt: new Date(lostRecentAt.getTime() - 60_000) }),
      deal(wonRecentId, testCompanyId, testContactId, { stageId: stage.won!, status: "won", wonAt: minutesAgo(1), partnerId, createdAt: minutesAgo(2) }),
      deal(wonDealId, realCompanyId, realContactId, { stageId: stage.won!, status: "won", wonAt: new Date("2024-04-12T09:00:00Z") }),
    ]);
    // What `funnel_for_pipeline` counts as entering a stage in the period.
    await db.insert(schema.analyticsEvents).values([
      { id: newId("evt"), eventType: "deal_created", dealId: openDealId, pipelineId, stageId: stage.qualified! },
      // Lee's first response came late: a breach `responsiveness` counts.
      { id: newId("evt"), eventType: "sla_breached", contactId: droppedContactId, payload: { responseMs: 90_000_000 } },
    ]);
    // Sam's discovery was booked an hour ago.
    await db.insert(schema.auditEvents).values({
      id: newId("aud"),
      action: "lead.stage_changed",
      entityType: "lead",
      entityId: testLeadId,
      after: { status: "discovery_booked" },
      createdAt: minutesAgo(60),
    });
    // Lee's, booked two days ago, sat 90 minutes ago: what Meetings Sat counts,
    // as the Overview does, rather than the discovery_completed_at stamp alone.
    const leeMoved = (status: string, before: string, minutes: number) => ({
      id: newId("aud"),
      action: "lead.stage_changed",
      entityType: "lead",
      entityId: droppedLeadId,
      before: { status: before },
      after: { status },
      createdAt: minutesAgo(minutes),
    });
    await db.insert(schema.auditEvents).values([
      leeMoved("discovery_booked", "contacted", 2 * 24 * 60),
      leeMoved("discovery_completed", "discovery_booked", 90),
    ]);
    await db.insert(schema.calls).values([
      {
        id: newId("call"),
        providerCallId: `rob-${tag}`,
        direction: "outbound",
        contactId: robContactId,
        ownerId: repId,
        connected: true,
        talkTimeSec: 95,
        startedAt: new Date("2024-06-05T10:00:00Z"),
      },
      {
        id: newId("call"),
        providerCallId: `sam-${tag}`,
        direction: "outbound",
        contactId: testContactId,
        connected: true,
        talkTimeSec: 60,
        startedAt: minutesAgo(30),
      },
    ]);
    // Marked sent: the funnel counts a proposal only once it went out.
    await db.insert(schema.proposals).values({ id: newId("prp"), dealId: openDealId, name: "Proposal", status: "sent" });
    await db.insert(schema.dealPredictions).values([
      { id: newId("dpr"), dealId: openDealId, closeProbability: 40, predictedClose: "2024-10-01", riskLevel: "high", confidence: "low" },
      { id: newId("dpr"), dealId: lostAloneId, closeProbability: 70, riskLevel: "low", confidence: "low", actualOutcome: "lost" },
    ]);
    await db.insert(schema.salesTargets).values({
      id: newId("tgt"),
      period: "month",
      periodStart: "2024-08-01",
      targetValueCentimes: 1_000_000n,
    });
    await db.insert(schema.forecastSnapshots).values({
      id: newId("fsnap"),
      snapshotOn: businessDateString(new Date()),
      forecastMonth: businessMonth(new Date()),
    });
    // An NDA on the open opportunity, signed, and the time Sam opened it.
    await db.insert(schema.dealPapers).values({
      id: newId("ppr"),
      dealId: openDealId,
      kind: "nda",
      status: "completed",
      sentAt: minutesAgo(120),
      completedAt: minutesAgo(60),
    });
    await db.insert(schema.activities).values({
      id: newId("act"),
      kind: "system",
      subjectType: "deal",
      subjectId: openDealId,
      dealId: openDealId,
      contactId: testContactId,
      title: "Sam Example opened Mutual NDA",
      payload: { source: "corsac", event: "recipient.viewed", corsacDocumentId: `doc_${tag}` },
      occurredAt: minutesAgo(45),
    });
    await db.insert(schema.companyEngagement).values({ companyId: testCompanyId, messages90d: 40, inbound90d: 20, outbound90d: 20, score: 100 });
    await db.insert(schema.webhookDeliveries).values({
      id: newId("whd"),
      source: "recall",
      idempotencyKey: `recall:test-records-${tag}`,
      status: "processed",
      payload: {
        meetingId: `mtg_${tag}`,
        title: `Team daily ${tag}`,
        startedAt: "2024-05-14T07:00:00.000Z",
        durationSec: 900,
        attendees: [
          { email: "rep@codefox.ai", name: "Rep", external: false },
          { email: branchEmail, name: "Sam Example", external: true },
        ],
        summary: { tldr: "Stand-up.", decisions: [], actionItems: [], topics: [] },
        recallUrl: "https://recall.codefox.ai/m/daily",
      },
    });
  });

  // Each test starts with nothing flagged, whatever the one before it left
  // behind, so one failure cannot turn into the next test's too.
  afterEach(async () => {
    await db.update(schema.companies).set({ isTest: false }).where(inArray(schema.companies.id, [testCompanyId, branchCompanyId]));
    await db.update(schema.leads).set({ isTest: false }).where(inArray(schema.leads.id, [robLeadId, twoLeadsFlaggedId]));
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("leaves a flagged company's lead and opportunity out of leads_funnel, funnel_for_pipeline and revenue_kpis, and unflagging puts them back", { timeout: 15_000 }, async () => {
    const admin = await mcp({ userId: adminId, role: "admin" });
    const numbers = async () => {
      const funnel = (await call(admin, "leads_funnel", { periodDays: 90 })) as { total: number; disqualified: number };
      const pipeline = (await call(admin, "funnel_for_pipeline", { pipelineSlug, periodDays: 90 })) as Array<{
        stageName: string;
        openCount: number;
        enteredInPeriod: number;
        values: Array<{ currency: string; valueCentimes: string }>;
      }>;
      const qualified = pipeline.find((s) => s.stageName === "qualified")!;
      const kpis = (await call(admin, "revenue_kpis", { periodDays: 1 })) as { wonCount: number };
      return {
        captured: funnel.total,
        disqualified: funnel.disqualified,
        qualified: { open: qualified.openCount, entered: qualified.enteredInPeriod, values: qualified.values },
        lostInStage: pipeline.find((s) => s.stageName === "lost")!.openCount,
        wonToday: kpis.wonCount,
      };
    };

    const before = await numbers();
    expect(before.qualified).toEqual({ open: 1, entered: 1, values: [{ currency: "USD", valueCentimes: "500000" }] });
    // A closing stage holds no open deal (Bastian's PRD, section 8
    // item 14), so this reads 0 with or without the flag.
    expect(before.lostInStage).toBe(0);

    expect(await call(admin, "set_test_record", { kind: "company", id: testCompanyId, isTest: true })).toEqual({
      ok: true,
      changed: true,
    });
    const flagged = await numbers();
    // Both of the company's leads, Sam's and Lee's: neither names the company itself.
    expect(flagged.captured).toBe(before.captured - 2);
    expect(flagged.disqualified).toBe(before.disqualified - 1);
    expect(flagged.qualified).toEqual({ open: 0, entered: 0, values: [] });
    expect(flagged.lostInStage).toBe(0);
    expect(flagged.wonToday).toBe(before.wonToday - 1);
    // Nothing was copied down onto the lead or the deals: the company is read.
    expect(await flags()).toEqual({ company: true, lead: false, deal: false });
    const [audit] = await db
      .select()
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.entityId, testCompanyId), eq(schema.auditEvents.action, "company.test_record_set")));
    expect(audit).toMatchObject({ actorUserId: adminId, entityType: "company", before: { isTest: false }, after: { isTest: true } });
    // Sending the value it already has changes nothing and writes nothing.
    expect(await call(admin, "set_test_record", { kind: "company", id: testCompanyId, isTest: true })).toEqual({
      ok: true,
      changed: false,
    });

    // Unflagged from the company page: every number is back.
    await signIn(adminId);
    const { setTestRecordAction } = await import("@/app/(crm)/test-record-actions");
    expect(await setTestRecordAction("company", testCompanyId, false, {}, new FormData())).toEqual({});
    expect(await numbers()).toEqual(before);
    const trail = await db
      .select({ after: schema.auditEvents.after })
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.entityId, testCompanyId), eq(schema.auditEvents.action, "company.test_record_set")))
      .orderBy(schema.auditEvents.createdAt);
    expect(trail.map((r) => r.after)).toEqual([{ isTest: true }, { isTest: false }]);
    await admin.close();
  });

  it("does not read 0% when the only loss is a test, and counts the real win alone beside one", async () => {
    expect(await reporting.revenueKpis(db, lossAlone)).toMatchObject({ wonCount: 0, lostCount: 1, winRatePct: 0 });
    expect(await reporting.revenueKpis(db, lossBesideWin)).toMatchObject({ wonCount: 1, lostCount: 1, winRatePct: 50 });

    await flagCompany(testCompanyId, true);
    // Nothing decided is no rate at all: the tile shows a dash, not 0%.
    expect(await reporting.revenueKpis(db, lossAlone)).toMatchObject({ wonCount: 0, lostCount: 0, winRatePct: null });
    expect(await reporting.revenueKpis(db, lossBesideWin)).toMatchObject({
      wonCount: 1,
      lostCount: 0,
      winRatePct: 100,
      closedRevenue: [{ currency: "USD", valueCentimes: "500000" }],
    });

    await flagCompany(testCompanyId, false);
    expect(await reporting.revenueKpis(db, lossBesideWin)).toMatchObject({ winRatePct: 50 });
  });

  it("leaves the flagged company out of every other report: the dashboard, the Reports tabs, My Week, the measures and the portal", async () => {
    const { dealSignals } = await import("@/modules/predictions/service");
    const { signatureToKickoff } = await import("@/modules/deals/signature-measure");
    const { documentViewOutcomes } = await import("@/modules/document-views/measure");
    const { listPortalWindows } = await import("@/modules/portal/window");
    const { countLeads } = await import("@/modules/leads/repository");
    const { lostDealSummary } = await import("@/modules/deals/repository");
    const { salesCycleTimes } = await import("@/modules/reporting/cycle-times");
    const { EngagementTab } = await import("@/app/(crm)/reports/engagement-tab");
    const { parseReportParams } = await import("@/app/(crm)/reports/params");
    const { runReport } = await import("@/modules/reporting/aggregate");
    // run_report: one count per record type, on this connection rather than the read-only pool.
    const engine = async (query: Record<string, unknown>) => {
      const r = await runReport(db, query, {}, db);
      return r.kind === "metric" ? r.value : null;
    };
    const day = { from: minutesAgo(24 * 60), to: minutesAgo(-1) };
    const thisMonth = new Date(`${businessMonth(new Date())}-01T00:00:00Z`);
    const august = new Date("2024-08-01T00:00:00Z");
    const step = (f: Awaited<ReturnType<typeof reporting.topOfFunnel>>, key: string) =>
      f.stages.find((s) => s.key === key)?.count ?? 0;
    const sources = (rows: Awaited<ReturnType<typeof reporting.sourceBreakdown>>) => {
      const r = rows.find((row) => row.source === "manual");
      return { contacts: r?.contacts ?? 0, deals: r?.deals ?? 0, won: r?.won ?? 0, lost: r?.lost ?? 0 };
    };

    const read = async () => {
      const [
        byStage,
        comparison,
        risky,
        variance,
        accuracy,
        forecast,
        errors,
        target,
        top,
        calls,
        channel,
        bySource,
        decisions,
        trend,
        sla,
        week,
        signals,
        signature,
        views,
        windows,
        engagement,
        newLeads,
        hub,
        cycle,
        [engineDeals, engineLeads, engineContacts, engineCompanies, engineCalls, engineActivity, engineMeetings, engineTouches],
      ] = await Promise.all([
        reporting.pipelineByStage(db, pipelineSlug),
        reporting.pipelineForecastComparison(db, pipelineSlug),
        reporting.riskiestDeals(db, { limit: 100 }),
        reporting.predictedCloseVariance(db, { limit: 200 }),
        reporting.predictionAccuracy(db, lossAlone),
        reporting.forecastByMonth(db, { from: august, to: august }),
        reporting.forecastError(db, { from: thisMonth, to: thisMonth }),
        reporting.targetProgress(db, { period: "month", periodStart: "2024-08-20" }),
        reporting.topOfFunnel(db, day),
        reporting.callActivity(db, day),
        reporting.sourceBreakdown(db, 90),
        reporting.leadSourceBreakdown(db, 90),
        reporting.leadDecisions(db, 90),
        reporting.leadsTrend(db, 1),
        reporting.responsiveness(db, 90),
        reporting.myWeek(db, repId),
        dealSignals(db, openDealId),
        signatureToKickoff(db, { days: 30 }),
        documentViewOutcomes(db, { days: 30 }),
        listPortalWindows(db, partnerId),
        EngagementTab({ parsed: parseReportParams({ tab: "engagement" }, []), pageSize: 25 }).then(
          (tab) => renderToStaticMarkup(tab),
        ),
        // My Week's "New leads" tile.
        countLeads(db, "new"),
        // The win-back hub's figures over its list: lost, value lost, why and when.
        lostDealSummary(db, { pipelineSlug }),
        // Reports → Sales cycle: the last 90 days' closes, and the open opportunities now.
        salesCycleTimes(db, { from: minutesAgo(90 * 24 * 60), to: minutesAgo(-1) }),
        Promise.all(
          [{ object: "deal", pipeline: pipelineSlug }, { object: "lead" }, { object: "contact" }, { object: "company" }, { object: "call" }, { object: "activity" }, { object: "meeting" }, { object: "touch" }].map(engine),
        ),
      ]);
      return {
        openInQualified: byStage.stages.find((s) => s.stageSlug === "qualified")!.openCount,
        comparedOpen: comparison.openValues,
        comparedClaude: comparison.claudePredictedValues,
        risky: risky.some((d) => d.dealId === openDealId),
        slipping: variance.some((d) => d.dealId === openDealId),
        scored: accuracy.scoredDeals,
        augustOpen: forecast.find((m) => m.currency === "USD")?.openPipelineCentimes,
        augustClaude: forecast.find((m) => m.currency === "USD")?.claudeForecastCentimes,
        wonThisMonth: BigInt(errors.find((e) => e.currency === "USD")!.actualClosedWonCentimes),
        augustTargetOpen: target.team?.openPipelineCentimes,
        callsMade: step(top, "callsMade"),
        booked: step(top, "meetingsBooked"),
        sat: step(top, "meetingsSat"),
        opportunities: step(top, "opportunities"),
        proposals: step(top, "proposals"),
        closedWon: step(top, "closedWon"),
        dials: calls.totalDials,
        bookedOnCalls: calls.meetingsBooked,
        manual: sources(channel),
        ourSource: bySource.find((r) => r.leadSource === `src_${tag}`)?.leads ?? 0,
        disqualifiedLately: decisions.disqualified,
        capturedThisWeek: trend.at(-1)!.captured,
        breached: sla.slaBreached,
        myOpenDeals: week.pipelinePulse.find((p) => p.pipelineName === pipelineName)?.openCount ?? 0,
        myStages: week.stages.filter((s) => s.pipelineName === pipelineName).length,
        goingCold: week.idleDeals.some((d) => d.id === openDealId),
        pipelineWinRate: signals?.pipelineWinRatePct,
        wonSigned: signature.won,
        viewed: views.views,
        ndasSigned: views.sentToSigned.nda?.signed ?? 0,
        windows: windows.length,
        engaged: engagement.includes(testCompanyName),
        newLeads,
        hub: { total: hub.total, lost: hub.byCurrency, reasons: hub.byReason, months: hub.byMonth },
        cycle: { won: cycle.won.count, lost: cycle.lost.count, open: cycle.open.some((d) => d.dealId === openDealId) },
        engine: { deals: engineDeals, leads: engineLeads, contacts: engineContacts, companies: engineCompanies, calls: engineCalls, activity: engineActivity, meetings: engineMeetings, touches: engineTouches },
      };
    };

    const before = await read();
    await flagCompany(testCompanyId, true);
    const after = await read();

    expect(before).toMatchObject({
      openInQualified: 1,
      comparedOpen: [{ currency: "USD", valueCentimes: "500000" }],
      comparedClaude: [{ currency: "USD", valueCentimes: "200000" }],
      risky: true,
      slipping: true,
      scored: 1,
      augustOpen: "500000",
      augustClaude: "200000",
      augustTargetOpen: "500000",
      ourSource: 1,
      myOpenDeals: 1,
      // Its two working stages; won and lost are not on My Week.
      myStages: 2,
      goingCold: true,
      // Won: the real win and the test one; lost: the three test losses.
      pipelineWinRate: 40,
      windows: 1,
      engaged: true,
      hub: {
        total: 3,
        lost: [{ currency: "USD", valueCentimes: 1_500_000n, count: 3 }],
        reasons: [
          { reason: null, count: 2 },
          { reason: "Budget", count: 1 },
        ],
        months: [{ month: businessMonth(lostRecentAt), count: 1 }],
      },
      cycle: { open: true },
    });
    expect(after).toEqual({
      ...before,
      openInQualified: 0,
      comparedOpen: [],
      comparedClaude: [],
      risky: false,
      slipping: false,
      scored: 0,
      augustOpen: "0",
      augustClaude: "0",
      wonThisMonth: before.wonThisMonth - 500_000n,
      augustTargetOpen: "0",
      callsMade: before.callsMade - 1,
      booked: before.booked - 1,
      sat: before.sat - 1,
      // Four of its five opened in the day: the one lost a month ago opened before it.
      opportunities: before.opportunities - 4,
      proposals: before.proposals - 1,
      closedWon: before.closedWon - 1,
      dials: before.dials - 1,
      bookedOnCalls: before.bookedOnCalls - 1,
      // Sam and Lee; Sam's five opportunities, one won and three lost.
      manual: {
        contacts: before.manual.contacts - 2,
        deals: before.manual.deals - 5,
        won: before.manual.won - 1,
        lost: before.manual.lost - 3,
      },
      ourSource: 0,
      disqualifiedLately: before.disqualifiedLately - 1,
      capturedThisWeek: before.capturedThisWeek - 2,
      breached: before.breached - 1,
      // No open deal of the rep's is left in the pipeline, so My Week drops it.
      myOpenDeals: 0,
      myStages: 0,
      goingCold: false,
      pipelineWinRate: 100,
      wonSigned: before.wonSigned - 1,
      viewed: before.viewed - 1,
      ndasSigned: before.ndasSigned - 1,
      windows: 0,
      engaged: false,
      newLeads: before.newLeads - 1,
      hub: { total: 0, lost: [], reasons: [], months: [] },
      // The recent win and the recent loss were the flagged company's.
      cycle: { won: before.cycle.won - 1, lost: before.cycle.lost - 1, open: false },
      // run_report: the company, Sam and Lee with their two leads, Sam's five
      // opportunities, his call and the NDA view on his open opportunity; the meetings
      // (Sam's and Lee's moves into Discovery booked, Lee's sat marked on the lead) and his call as a touch.
      engine: {
        deals: 1,
        leads: before.engine.leads! - 2,
        contacts: before.engine.contacts! - 2,
        companies: before.engine.companies! - 1,
        calls: before.engine.calls! - 1,
        activity: before.engine.activity! - 1,
        meetings: before.engine.meetings! - 3,
        touches: before.engine.touches! - 1,
      },
    });
  });

  it("takes a lead flagged on its own out of the numbers, and its person's calls with it", async () => {
    const admin = await mcp({ userId: adminId, role: "admin" });
    const dials = async () => (await reporting.callActivity(db, { ...robCall, ownerId: repId })).totalDials;
    const listed = async () => (await reporting.recentCalls(db, { ...robCall, ownerId: repId })).total;
    // Reports' calling rhythm, which counts with the Overview's predicates.
    const rhythm = async () => {
      const r = await callRhythm(db, { ...robCall, ownerId: repId }, robCall.to);
      return r.netNew + r.toPipeline + r.unattributed;
    };
    expect(await rhythm()).toBe(1);
    const captured = async () => ((await call(admin, "leads_funnel", { periodDays: 90 })) as { total: number }).total;
    expect([await dials(), await listed()]).toEqual([1, 1]);
    const before = await captured();

    expect(await call(admin, "set_test_record", { kind: "lead", id: robLeadId, isTest: true })).toEqual({
      ok: true,
      changed: true,
    });
    expect([await dials(), await listed()]).toEqual([0, 0]);
    expect(await rhythm()).toBe(0);
    expect(await captured()).toBe(before - 1);
    await admin.close();
  });

  it("matches no meeting attendee to a test record's person", async () => {
    const linked = async () => {
      const r = await reporting.recentMeetings(db, meeting);
      return { linked: r.linkedCount, unlinked: r.unlinkedCount };
    };
    expect(await linked()).toEqual({ linked: 1, unlinked: 0 });
    await flagCompany(branchCompanyId, true);
    expect(await linked()).toEqual({ linked: 0, unlinked: 1 });
  });

  it("leaves a test referral out of the partner portal's counts and the partner's introduced counts", async () => {
    const { getPortalOverview } = await import("@/modules/portal/repository");
    const { getPartnerSummary } = await import("@/modules/partners/repository");
    const before = await getPortalOverview(db, partnerId);
    expect(before).toMatchObject({ open: 1, won: 1 });
    expect((await getPartnerSummary(db, partnerId)).introduced).toEqual({ leads: 1, contacts: 0, companies: 0, deals: 1 });
    await flagCompany(testCompanyId, true);
    expect(await getPortalOverview(db, partnerId)).toEqual({
      byStage: {},
      byPhase: { submitted: 0, contacted: 0, discussion: 0, won: 0, not_proceeding: 0 },
      open: 0,
      won: 0,
      notProceeding: 0,
      stalled: 0,
      onHold: 0,
    });
    // get_partner_summary and the partner page: Sam's lead and the test win are no introduction.
    expect((await getPartnerSummary(db, partnerId)).introduced).toEqual({ leads: 0, contacts: 0, companies: 0, deals: 0 });
  });

  it("still lists test records, marked, so they can be found and unflagged", async () => {
    await flagCompany(testCompanyId, true);
    for (const id of [robLeadId, twoLeadsFlaggedId]) {
      await db.transaction((tx) => setTestRecord(tx, { kind: "lead", id, isTest: true }, adminId));
    }
    const { listLeads } = await import("@/modules/leads/repository");
    const { listBoardDeals, listLostDeals } = await import("@/modules/deals/repository");
    const { listContacts } = await import("@/modules/contacts/repository");
    const leads = await listLeads(db, { query: `Example ${tag}` });
    expect(leads.rows.map((r) => [r.lead.id, r.testRecord])).toEqual([[testLeadId, true]]);
    const deals = await listBoardDeals(db, { pipelineSlug, includeClosed: true });
    expect(Object.fromEntries(deals.map((d) => [d.id, d.testRecord]))).toEqual({
      [openDealId]: true,
      [lostAloneId]: true,
      [lostBesideWinId]: true,
      [lostRecentId]: true,
      [wonRecentId]: true,
      [wonDealId]: false,
    });
    // The win-back hub's list (and list_lost_deals): every figure above it
    // leaves these out, so the rows say why.
    const lost = await listLostDeals(db, { pipelineSlug });
    expect(Object.fromEntries(lost.map((d) => [d.id, d.testRecord]))).toEqual({
      [lostAloneId]: true,
      [lostBesideWinId]: true,
      [lostRecentId]: true,
    });
    const people = await listContacts(db, { query: tag });
    const marked = Object.fromEntries(people.rows.map((r) => [r.contact.id, r.testRecord]));
    // Under the flagged company, beside it, under a lead flagged on its own,
    // and a person with two leads of whom only one is flagged: still real.
    expect([marked[testContactId], marked[realContactId], marked[robContactId], marked[twoLeadsContactId]]).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });

  it("lets no member set the flag, on the screen or over MCP", async () => {
    await signIn(memberId);
    const { setTestRecordAction } = await import("@/app/(crm)/test-record-actions");
    await expect(setTestRecordAction("deal", openDealId, true, {}, new FormData())).rejects.toThrow("redirect:/");

    const member = await mcp({ userId: memberId, role: "member" });
    expect((await member.listTools()).tools.map((t) => t.name)).not.toContain("set_test_record");
    const res = await member.callTool({ name: "set_test_record", arguments: { kind: "deal", id: openDealId, isTest: true } });
    expect(res.isError).toBe(true);
    await member.close();
    // The binding refuses too, should a registration guard ever be missed.
    const { buildWriteLayer } = await import("@/mcp/runtime");
    const asMember = buildWriteLayer({ userId: memberId, role: "member" });
    await expect((async () => asMember.setTestRecord({ kind: "deal", id: openDealId, isTest: true }))()).rejects.toThrow(
      "Managers only",
    );

    expect(await flags()).toEqual({ company: false, lead: false, deal: false });
    const written = await db
      .select({ id: schema.auditEvents.id })
      .from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.entityId, openDealId), eq(schema.auditEvents.action, "deal.test_record_set")));
    expect(written).toEqual([]);
  });
});
