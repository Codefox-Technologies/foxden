import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { newId } from "@/common/ids";

// Before anything reads env(): the Gmail half runs the real sync, and the real
// import route, over a stubbed mailbox.
process.env.GOOGLE_PROVIDER = "google";
process.env.GOOGLE_CLIENT_ID = "id.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = "secret";
// Cape is this instance's dialler here (review F6 I-3): its calls move leads. The switch-off case spies the flag.
process.env.CAPE_FENNEC_SECRET = "cape-fennec-outreach-secret-00000000000";
process.env.CAPE_ORIGIN = "https://calls.test.invalid";
process.env.CAPE_DIAL = "true";

// Every connected mailbox serves `items`, or only the user named in `only`.
const mailbox = vi.hoisted(() => ({
  items: [] as unknown[],
  only: null as string | null,
  accounts: {} as Record<string, string>,
}));
vi.mock("@/modules/integrations/google/google-api", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  calendarSearchEvents: async () => [],
  gmailSearchAll: async (token: string) => ({
    items: mailbox.only === null || token === `tok:${mailbox.only}` ? mailbox.items : [],
    truncated: false,
  }),
  gmailSearchMessages: async () => ({ items: mailbox.items, hasMore: false }),
}));
// The rep pressing Import on a lead page.
const session = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("@/lib/session", () => ({
  getAllowedUser: async () => session.user,
  requireUser: async () => session.user,
}));
vi.mock("@/modules/integrations/google/connection", () => ({
  getAccessToken: async (_db: unknown, userId: string) => ({
    accessToken: `tok:${userId}`,
    accountEmail: mailbox.accounts[userId] ?? "rep@codefox.test",
  }),
}));

/**
 * Bastian's PRD of 5 October, section 3 (Part A) and its acceptance tests in
 * section 9: Outreach attempted and Contacted set themselves from calls,
 * emails and logged LinkedIn messages, forward only, each with its audit entry
 * and its milestone rows.
 */
describe("outreach moves a lead on its own", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let createInboundLead: typeof import("@/modules/leads/service").createInboundLead;
  let advanceLeadStatus: typeof import("@/modules/leads/service").advanceLeadStatus;
  let processCloudtalkCall: typeof import("@/modules/capture/service").processCloudtalkCall;
  let recordManualCall: typeof import("@/modules/calls/service").recordManualCall;
  let updateCall: typeof import("@/modules/calls/service").updateCall;
  let markEmailSent: typeof import("@/modules/messaging/service").markEmailSent;
  let outreach: typeof import("@/modules/leads/outreach");
  let backfill: typeof import("@/modules/leads/outreach-backfill");
  let listMilestones: typeof import("@/modules/milestones/service").listMilestones;
  let record: typeof import("@/modules/milestones/service").record;
  let leadStageHistory: typeof import("@/modules/leads/stage-history").leadStageHistory;
  let listLeads: typeof import("@/modules/leads/repository").listLeads;
  let runAutoSync: typeof import("@/modules/integrations/google/auto-sync").runAutoSync;
  let dispatchJob: typeof import("@/worker/handlers").dispatchJob;
  let buildWriteLayer: typeof import("@/mcp/runtime").buildWriteLayer;
  let importMessage: typeof import("@/app/api/integrations/google/import/route").POST;

  let brandId: string;
  let repId: string;
  const repEmail = () => `bastian-${repId}@codefox.test`;

  const phone = () => `+9715${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

  async function seedLead(status = "new") {
    const tag = newId("t");
    const email = `out-${tag}@buyer.test`;
    const mobile = phone();
    const { leadId, contactId } = await db.transaction((tx) =>
      createInboundLead(tx, {
        firstName: "Lerato",
        lastName: tag,
        email,
        phone: mobile,
        companyName: `Buyer ${tag}`,
        brandId,
        source: "manual",
        createSlaTask: false,
      }),
    );
    // Entered well before any of the evidence below: evidence older than the
    // lead itself moves nothing.
    await db
      .update(schema.leads)
      .set({ status: status as never, createdAt: new Date("2026-01-01T00:00:00.000Z") })
      .where(eq(schema.leads.id, leadId));
    return { leadId, contactId, email, mobile };
  }

  async function statusOf(leadId: string) {
    const [row] = await db.select({ status: schema.leads.status }).from(schema.leads).where(eq(schema.leads.id, leadId));
    return row!.status;
  }

  async function cloudtalk(mobile: string, over: Record<string, unknown> = {}) {
    const providerCallId = typeof over.callId === "string" ? over.callId : newId("ct");
    await db.transaction((tx) =>
      processCloudtalkCall(tx, {
        direction: "outbound",
        externalNumber: mobile,
        agentEmail: repEmail(),
        startedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        talkTimeSec: 0,
        ...over,
        callId: providerCallId,
      } as never),
    );
    const [row] = await db
      .select({ id: schema.calls.id })
      .from(schema.calls)
      .where(eq(schema.calls.providerCallId, providerCallId));
    return row!.id;
  }

  const steps = async (leadId: string) =>
    (await db.transaction((tx) => listMilestones(tx, { leadId })))
      .filter((r) => !r.voided)
      .map((r) => ({ step: r.step, proof: r.proof, proofRef: r.proofRef, happenedAt: r.happenedAt }));

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ createInboundLead, advanceLeadStatus } = await import("@/modules/leads/service"));
    ({ processCloudtalkCall } = await import("@/modules/capture/service"));
    ({ recordManualCall, updateCall } = await import("@/modules/calls/service"));
    ({ markEmailSent } = await import("@/modules/messaging/service"));
    outreach = await import("@/modules/leads/outreach");
    backfill = await import("@/modules/leads/outreach-backfill");
    ({ listMilestones, record } = await import("@/modules/milestones/service"));
    ({ leadStageHistory } = await import("@/modules/leads/stage-history"));
    ({ listLeads } = await import("@/modules/leads/repository"));
    ({ runAutoSync } = await import("@/modules/integrations/google/auto-sync"));
    ({ dispatchJob } = await import("@/worker/handlers"));
    ({ buildWriteLayer } = await import("@/mcp/runtime"));
    ({ POST: importMessage } = await import("@/app/api/integrations/google/import/route"));

    brandId = newId("br");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Outreach Brand" });
    repId = newId("usr");
    await db.insert(schema.users).values({ id: repId, email: repEmail(), name: "Bastian", role: "member" });
    session.user = { id: repId, email: repEmail(), name: "Bastian", role: "member" };
  });

  beforeEach(() => {
    mailbox.items = [];
    mailbox.only = null;
  });

  afterAll(async () => {
    await db.delete(schema.googleConnections).where(eq(schema.googleConnections.userId, repId));
    await sql.end({ timeout: 5 });
  });

  it("moves a New lead to Outreach attempted on a no-answer call, naming CloudTalk and proving the step with the call", async () => {
    const { leadId, mobile } = await seedLead();
    const startedAt = "2026-10-05T07:30:00.000Z";
    const callId = await cloudtalk(mobile, { outcome: "No answer", startedAt });

    expect(await statusOf(leadId)).toBe("outreach_attempted");
    const [move] = await leadStageHistory(db, leadId);
    expect(move).toMatchObject({ from: "new", to: "outreach_attempted", source: "cloudtalk-call", actorUserId: repId });
    expect(move!.detail).toMatchObject({ cause: "CloudTalk call", proof: "call", proofRef: callId });
    expect(await steps(leadId)).toEqual([
      { step: "outreach_attempted", proof: "call", proofRef: callId, happenedAt: new Date(startedAt) },
    ]);
  });

  /**
   * Cape Calls (stage 9) reuses the CloudTalk ingest under `provider = 'cape'`, with the outcome Cape settled, and
   * sends the transcript later as `call.analyzed`. Its calls move a lead like any call — and say they were Cape's.
   */
  async function cape(mobile: string, outcome: "no_answer" | "call_connected", talkTimeSec = 0) {
    const interactionId = newId("int");
    const startedAt = new Date(Date.now() - 5 * 60_000);
    await db.transaction((tx) =>
      processCloudtalkCall(
        tx,
        { direction: "outbound", externalNumber: mobile, agentEmail: repEmail(), startedAt: startedAt.toISOString(), talkTimeSec, callId: interactionId } as never,
        { provider: "cape", outcome, endedAt: new Date(startedAt.getTime() + talkTimeSec * 1000) },
      ),
    );
    const [row] = await db
      .select({ id: schema.calls.id })
      .from(schema.calls)
      .where(and(eq(schema.calls.provider, "cape"), eq(schema.calls.providerCallId, interactionId)));
    return { callId: row!.id, interactionId };
  }

  it("moves a New lead to Outreach attempted on a Cape call, naming Cape rather than CloudTalk", async () => {
    const { leadId, mobile } = await seedLead();
    const { callId } = await cape(mobile, "no_answer");
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    const [move] = await leadStageHistory(db, leadId);
    expect(move).toMatchObject({ from: "new", to: "outreach_attempted", source: "cape-call", actorUserId: repId });
    expect(move!.detail).toMatchObject({ cause: "Cape call", proof: "call", proofRef: callId });
  });

  it("moves to Contacted when Cape's transcript lands for a connected Cape call, not an hour later", async () => {
    const { leadId, mobile } = await seedLead("outreach_attempted");
    const { interactionId } = await cape(mobile, "call_connected", 120);
    // Connected, no transcript yet: not final, so it waits.
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    const { processCapeAnalyzed } = await import("@/modules/capture/cape-call");
    const analyzed = JSON.parse(
      readFileSync(new URL("../../packages/shared/src/contracts/fixtures/cape-call-analyzed.json", import.meta.url), "utf8"),
    ).event;
    await db.transaction((tx) => processCapeAnalyzed(tx, { ...analyzed, id: newId("ana"), callId: interactionId }));
    expect(await statusOf(leadId)).toBe("contacted");
    const [move] = await leadStageHistory(db, leadId);
    expect(move).toMatchObject({ from: "outreach_attempted", to: "contacted", source: "cape-call" });
  });

  /**
   * Review F6 I-3 and the merge's open question: Cape's calls move leads (main's intent) only once Cape is the
   * instance's dialler — the "Call with Cape" switch. With the link on and the switch off, Cape runs beside CloudTalk:
   * its calls are logged on the timeline and move nothing, so the pipeline a team reads is not changed by a secret set
   * for logging.
   */
  it("moves nothing on a Cape call while Call with Cape is switched off, and still logs the call", async () => {
    const { features } = await import("@/config/env");
    const spy = vi.spyOn(features, "capeDial").mockReturnValue(false);
    try {
      const { leadId, mobile } = await seedLead();
      const { callId } = await cape(mobile, "call_connected", 300);
      expect(await statusOf(leadId)).toBe("new");
      expect(await leadStageHistory(db, leadId)).toHaveLength(0);
      const [row] = await db.select({ activityId: schema.calls.activityId }).from(schema.calls).where(eq(schema.calls.id, callId));
      expect(row!.activityId).not.toBeNull();
      expect(await db.$count(schema.jobOutbox, eq(schema.jobOutbox.idempotencyKey, `call-outreach:${callId}`))).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("takes a Cape wrap-up as Cape's outcome, not a person's correction: a connected call still waits for its transcript", async () => {
    const { processCapeCall } = await import("@/modules/capture/cape-call");
    const completed = JSON.parse(
      readFileSync(new URL("../../packages/shared/src/contracts/fixtures/cape-call-completed.json", import.meta.url), "utf8"),
    ).answered;
    const { leadId, mobile } = await seedLead("outreach_attempted");
    const startedAt = new Date(Date.now() - 12 * 60_000);
    const interactionId = newId("int");
    await db.transaction((tx) =>
      processCapeCall(tx, {
        ...completed, id: interactionId, externalNumber: mobile, fennecContactId: null, agentEmail: repEmail(),
        startedAt: startedAt.toISOString(), answeredAt: new Date(startedAt.getTime() + 5_000).toISOString(),
        endedAt: new Date(startedAt.getTime() + 300_000).toISOString(), talkSec: 295,
        disposition: { code: "interested", label: "Interested", category: "connected" },
      }),
    );
    // byHand would have made it final at once (Contacted); Cape's disposition is not a rep correcting Fennec.
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    const [row] = await db.select({ id: schema.calls.id }).from(schema.calls)
      .where(and(eq(schema.calls.provider, "cape"), eq(schema.calls.providerCallId, interactionId)));
    expect(await db.$count(schema.jobOutbox, eq(schema.jobOutbox.idempotencyKey, `call-outreach:${row!.id}`))).toBe(1);
  });

  it("leaves a New lead at New after a wrong-number call", async () => {
    const { leadId, contactId } = await seedLead();
    await db.transaction((tx) =>
      recordManualCall(tx, { contactId, ownerId: repId, outcome: "wrong_number", leadId }),
    );
    expect(await statusOf(leadId)).toBe("new");
    expect(await leadStageHistory(db, leadId)).toHaveLength(0);
  });

  it("moves a New lead to Outreach attempted when Fennec sends it an email", async () => {
    const { leadId, contactId, email } = await seedLead();
    const emailId = newId("eml");
    await db.insert(schema.emailMessages).values({
      id: emailId,
      brandId,
      contactId,
      toEmail: email,
      subject: "Hello",
      bodyHtml: "<p>Hello</p>",
      status: "queued",
    });
    await db.transaction((tx) => markEmailSent(tx, emailId, "re_1"));

    expect(await statusOf(leadId)).toBe("outreach_attempted");
    const [move] = await leadStageHistory(db, leadId);
    expect(move).toMatchObject({ source: "email-sent", actorUserId: null });
    expect((await steps(leadId))[0]).toMatchObject({ step: "outreach_attempted", proof: "email" });
  });

  it("moves a New lead to Outreach attempted when a LinkedIn message is logged, stored as a note with its direction", async () => {
    const { leadId, contactId } = await seedLead();
    const at = new Date("2026-10-04T09:00:00.000Z");
    const { activityId, moved } = await db.transaction((tx) =>
      outreach.logOutreach(tx, {
        leadId,
        channel: "linkedin",
        direction: "sent",
        note: "Connection request",
        occurredAt: at,
        actorUserId: repId,
      }),
    );
    expect(moved).toBe(true);
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    const [note] = await db.select().from(schema.activities).where(eq(schema.activities.id, activityId));
    expect(note).toMatchObject({ kind: "note", contactId, occurredAt: at });
    expect(note!.payload).toMatchObject({ channel: "linkedin", direction: "sent", leadId });
    const [move] = await leadStageHistory(db, leadId);
    expect(move!.detail).toMatchObject({ cause: "LinkedIn, logged by Bastian" });
    expect(await steps(leadId)).toEqual([
      { step: "outreach_attempted", proof: "manual", proofRef: activityId, happenedAt: at },
    ]);
  });

  it("moves an Outreach attempted lead to Contacted on a connected call only once the connection is final", async () => {
    const { leadId, mobile } = await seedLead("outreach_attempted");
    const callId = await cloudtalk(mobile, { talkTimeSec: 120 });
    // Guessed connected from talk time, no transcript yet: it waits.
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    const [job] = await db
      .select()
      .from(schema.jobOutbox)
      .where(eq(schema.jobOutbox.idempotencyKey, `call-outreach:${callId}`));
    expect(job).toMatchObject({ kind: "call.settle_outreach", payload: { callId } });

    // An hour on, no transcript came: the settling job finds it final.
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000);
    await db
      .update(schema.calls)
      .set({ startedAt: twoHoursAgo, endedAt: new Date(twoHoursAgo.getTime() + 120_000) })
      .where(eq(schema.calls.id, callId));
    await dispatchJob({
      id: job!.id,
      kind: "call.settle_outreach",
      payload: { callId },
      attempts: 1,
      maxAttempts: 5,
      lockedBy: "outreach-test",
      leaseGeneration: 1,
      leaseExpiresAt: new Date(),
    });
    expect(await statusOf(leadId)).toBe("contacted");
    const [move] = await leadStageHistory(db, leadId);
    expect(move).toMatchObject({ from: "outreach_attempted", to: "contacted", source: "cloudtalk-call" });
  });

  it("keeps a lead at Outreach attempted after a 10 second CloudTalk call with no outcome, an hour on and after its transcript", async () => {
    const { leadId, mobile } = await seedLead();
    const callId = await cloudtalk(mobile, { talkTimeSec: 10 });
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    // Somebody picked up, so it still counts as got through for the missed-call rescue.
    const [row] = await db.select().from(schema.calls).where(eq(schema.calls.id, callId));
    expect(row).toMatchObject({ outcome: "call_connected", connected: true });
    // Bastian's PRD: a call with no outcome is connected at 30 seconds of talk time.
    await db.transaction((tx) => outreach.moveLeadForCall(tx, callId, { now: new Date(Date.now() + 2 * 3_600_000) }));
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    // A transcript only corrects a voicemail; it does not make a hang-up a conversation.
    await db.transaction(async (tx) => {
      await tx.update(schema.calls).set({ transcript: "Hello? Sorry, not now." }).where(eq(schema.calls.id, callId));
      await outreach.moveLeadForCall(tx, callId);
    });
    expect(await statusOf(leadId)).toBe("outreach_attempted");
  });

  it("does not move to Contacted on a call the transcript turns into a voicemail", async () => {
    const { leadId, mobile } = await seedLead("outreach_attempted");
    const callId = await cloudtalk(mobile, { talkTimeSec: 45 });
    // What the transcription job writes when the greeting reads as a voicemail,
    // then the move it asks for in the same transaction.
    await db.transaction(async (tx) => {
      await tx
        .update(schema.calls)
        .set({ transcript: "You have reached Lerato, please leave a message after the tone.", outcome: "no_answer", connected: false })
        .where(eq(schema.calls.id, callId));
      await outreach.moveLeadForCall(tx, callId);
    });
    // Nor an hour later.
    await db.transaction((tx) => outreach.moveLeadForCall(tx, callId, { now: new Date(Date.now() + 2 * 3_600_000) }));
    expect(await statusOf(leadId)).toBe("outreach_attempted");
  });

  it("does not move to Contacted when a later delivery of the call carries a voicemail transcript", async () => {
    const { leadId, mobile } = await seedLead("outreach_attempted");
    const providerCallId = newId("ct");
    // Guessed connected from talk time, no transcript yet: it waits.
    const callId = await cloudtalk(mobile, { callId: providerCallId, talkTimeSec: 45 });
    // CloudTalk sends the same call again with its transcript.
    await cloudtalk(mobile, {
      callId: providerCallId,
      talkTimeSec: 45,
      transcript: "You have reached Lerato, please leave a message after the tone.",
    });
    const [row] = await db.select().from(schema.calls).where(eq(schema.calls.id, callId));
    expect(row).toMatchObject({ outcome: "no_answer", connected: false });
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    // Nor when the settling job runs an hour later.
    await db.transaction((tx) => outreach.moveLeadForCall(tx, callId, { now: new Date(Date.now() + 2 * 3_600_000) }));
    expect(await statusOf(leadId)).toBe("outreach_attempted");
  });

  it("moves to Contacted as soon as a later delivery of the call carries a real conversation", async () => {
    const { leadId, mobile } = await seedLead("outreach_attempted");
    const providerCallId = newId("ct");
    await cloudtalk(mobile, { callId: providerCallId, talkTimeSec: 200 });
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    await cloudtalk(mobile, {
      callId: providerCallId,
      talkTimeSec: 200,
      transcript: "Thanks for calling back, yes we are looking at this for next quarter.",
    });
    expect(await statusOf(leadId)).toBe("contacted");
  });

  it("moves a New lead whose first call connects straight to Contacted, with milestone rows for both steps", async () => {
    const { leadId, mobile } = await seedLead();
    const callId = await cloudtalk(mobile, {
      talkTimeSec: 300,
      transcript: "Thanks for calling back, yes we are looking at this for next quarter.",
    });
    expect(await statusOf(leadId)).toBe("contacted");
    const rows = await steps(leadId);
    expect(rows.map((r) => [r.step, r.proof])).toEqual(
      expect.arrayContaining([
        ["contacted", "call"],
        ["outreach_attempted", "filled_in"],
      ]),
    );
    expect(rows.find((r) => r.step === "contacted")!.proofRef).toBe(callId);
  });

  it("moves a New lead to Contacted at once on a connected call a rep logs by hand", async () => {
    const { leadId, contactId } = await seedLead();
    await db.transaction((tx) =>
      recordManualCall(tx, { contactId, ownerId: repId, outcome: "call_connected", leadId }),
    );
    expect(await statusOf(leadId)).toBe("contacted");
    expect((await leadStageHistory(db, leadId))[0]).toMatchObject({ source: "manual-call" });
  });

  it("moves the lead when a voicemail is corrected to a conversation", async () => {
    const { leadId, mobile } = await seedLead("outreach_attempted");
    const callId = await cloudtalk(mobile, { outcome: "Voicemail", talkTimeSec: 40 });
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    await db.transaction((tx) => updateCall(tx, callId, { outcome: "meeting_booked" }));
    expect(await statusOf(leadId)).toBe("contacted");
  });

  it("moves the lead when a rep sets a short CloudTalk call to call_connected, their word and not the talk-time guess", async () => {
    const { leadId, mobile } = await seedLead("outreach_attempted");
    const callId = await cloudtalk(mobile, { talkTimeSec: 0 });
    await db.transaction((tx) => updateCall(tx, callId, { outcome: "call_connected" }));
    expect(await statusOf(leadId)).toBe("contacted");
    // Every report counts it as a conversation too: the person's word, not a pickup (Bastian).
    expect(await conversation(callId)).toBe(true);
  });

  /** What every report reads a call as (`connectedCallSql`). */
  async function conversation(callId: string) {
    const { connectedCallSql } = await import("@/modules/leads/call-outcomes");
    const { sql: dsql } = await import("drizzle-orm");
    const [row] = await db.execute<{ conv: boolean }>(dsql`SELECT ${dsql.raw(connectedCallSql("c"))} AS conv FROM calls c WHERE c.id = ${callId}`);
    return row!.conv;
  }

  // Bastian: 50 seconds or more is Contacted, below is Outreach attempted, and his outcome overrides both ways.
  describe("the call rule of 23 Oct, at 50 seconds", () => {
    const fifty = () =>
      db.insert(schema.appSettings).values({ key: "connected_call_seconds", value: "50" })
        .onConflictDoUpdate({ target: schema.appSettings.key, set: { value: "50" } });
    const later = () => new Date(Date.now() + 2 * 3_600_000);
    const realTalk = "Hello? Yes, speaking. Sure, tell me more about it.";
    beforeAll(fifty);
    afterAll(() => db.delete(schema.appSettings).where(eq(schema.appSettings.key, "connected_call_seconds")));

    it("keeps a 45 or 49 second pickup at Outreach attempted and moves a 50 second one to Contacted, live and in the reports", async () => {
      for (const [seconds, stage] of [[45, "outreach_attempted"], [49, "outreach_attempted"], [50, "contacted"]] as const) {
        const { leadId, mobile } = await seedLead("outreach_attempted");
        const callId = await cloudtalk(mobile, { talkTimeSec: seconds });
        await db.transaction((tx) => outreach.moveLeadForCall(tx, callId, { now: later() }));
        expect(await statusOf(leadId), `${seconds} s`).toBe(stage);
        expect(await conversation(callId), `${seconds} s`).toBe(stage === "contacted");
      }
    });

    it("judges CloudTalk's Answered disposition and a transcript with any words as a pickup, by the talk time", async () => {
      for (const over of [{ outcome: "Answered" }, { transcript: realTalk }]) {
        const { leadId, mobile } = await seedLead("outreach_attempted");
        const callId = await cloudtalk(mobile, { talkTimeSec: 45, ...over });
        const [row] = await db.select().from(schema.calls).where(eq(schema.calls.id, callId));
        expect(row).toMatchObject({ outcome: "call_connected", outcomeByHand: false });
        await db.transaction((tx) => outreach.moveLeadForCall(tx, callId, { now: later() }));
        expect(await statusOf(leadId)).toBe("outreach_attempted");
        expect(await conversation(callId)).toBe(false);
      }
    });

    it("moves a lead back to Outreach attempted when a person sets No answer on the pickup that moved it to Contacted", async () => {
      const { leadId, mobile } = await seedLead("outreach_attempted");
      const callId = await cloudtalk(mobile, { talkTimeSec: 52, transcript: realTalk });
      expect(await statusOf(leadId)).toBe("contacted");
      await db.transaction((tx) => updateCall(tx, callId, { outcome: "no_answer" }));
      expect(await statusOf(leadId)).toBe("outreach_attempted");
      const [back] = await leadStageHistory(db, leadId);
      expect(back).toMatchObject({ from: "contacted", to: "outreach_attempted", source: "call-outcome" });
      const live = await steps(leadId);
      expect(live.filter((r) => r.step === "contacted")).toEqual([]);
      expect(live).toContainEqual(expect.objectContaining({ step: "outreach_attempted", proof: "call", proofRef: callId }));
      expect(await conversation(callId)).toBe(false);
      // Nothing moves it again: not the settling job, not the late transcript.
      await db.transaction((tx) => outreach.moveLeadForCall(tx, callId, { now: later() }));
      expect(await statusOf(leadId)).toBe("outreach_attempted");
    });

    it("keeps Contacted when No answer is set but another call was a conversation, or a person moved it there", async () => {
      const talked = await seedLead("outreach_attempted");
      const first = await cloudtalk(talked.mobile, { talkTimeSec: 52, transcript: realTalk });
      await cloudtalk(talked.mobile, { talkTimeSec: 300, transcript: realTalk });
      await db.transaction((tx) => updateCall(tx, first, { outcome: "no_answer" }));
      expect(await statusOf(talked.leadId)).toBe("contacted");

      const moved = await seedLead("outreach_attempted");
      await db.transaction((tx) => advanceLeadStatus(tx, { leadId: moved.leadId, to: "contacted", actorUserId: repId }));
      const pickup = await cloudtalk(moved.mobile, { talkTimeSec: 52, transcript: realTalk });
      await db.transaction((tx) => updateCall(tx, pickup, { outcome: "no_answer" }));
      expect(await statusOf(moved.leadId)).toBe("contacted");
    });

    it("the correction script moves back only the leads a short pickup put at Contacted, then finds nothing", async () => {
      // Moved under the old 30 seconds.
      await db.delete(schema.appSettings).where(eq(schema.appSettings.key, "connected_call_seconds"));
      const short = await seedLead("outreach_attempted");
      const shortCall = await cloudtalk(short.mobile, { talkTimeSec: 40, transcript: realTalk });
      const long = await seedLead("outreach_attempted");
      await cloudtalk(long.mobile, { talkTimeSec: 120, transcript: realTalk });
      const byHand = await seedLead("outreach_attempted");
      await cloudtalk(byHand.mobile, { talkTimeSec: 40, transcript: realTalk });
      await db.transaction((tx) => advanceLeadStatus(tx, { leadId: byHand.leadId, to: "outreach_attempted", actorUserId: repId, earlierMoveWasMistake: false }));
      await db.transaction((tx) => advanceLeadStatus(tx, { leadId: byHand.leadId, to: "contacted", actorUserId: repId }));
      const past = await seedLead("outreach_attempted");
      await cloudtalk(past.mobile, { talkTimeSec: 40, transcript: realTalk });
      await db.transaction((tx) => advanceLeadStatus(tx, { leadId: past.leadId, to: "discovery_booked", actorUserId: repId }));
      const ours = [short, long, byHand, past].map((l) => l.leadId);
      for (const id of [short, long, byHand].map((l) => l.leadId)) expect(await statusOf(id)).toBe("contacted");
      await fifty();

      const run = (apply: boolean) => db.transaction((tx) => backfill.correctCallContacted(tx, { apply, leadIds: ours }));
      const ids = (rows: Array<{ leadId: string }>) => rows.map((r) => r.leadId);
      const dry = await run(false);
      expect(ids(dry.moved)).toEqual([short.leadId]);
      expect(dry.moved[0]).toMatchObject({ callId: shortCall, talkTimeSec: 40, status: "contacted" });
      expect(ids(dry.byHand)).toEqual([byHand.leadId]);
      expect(ids(dry.past)).toEqual([past.leadId]);
      for (const id of [short, long, byHand].map((l) => l.leadId)) expect(await statusOf(id)).toBe("contacted");

      const applied = await run(true);
      expect(ids(applied.moved)).toEqual([short.leadId]);
      expect(await statusOf(short.leadId)).toBe("outreach_attempted");
      expect(await statusOf(long.leadId)).toBe("contacted");
      expect(await statusOf(byHand.leadId)).toBe("contacted");
      expect(await statusOf(past.leadId)).toBe("discovery_booked");
      const [back] = await leadStageHistory(db, short.leadId);
      expect(back).toMatchObject({ from: "contacted", to: "outreach_attempted", source: "call-rule" });
      expect((await steps(short.leadId)).filter((r) => r.step === "contacted")).toEqual([]);

      expect(ids((await run(false)).moved)).toEqual([]);
    });
  });

  it("waits for the transcript when a rep only adds notes to a call guessed connected, the outcome posted back unchanged", async () => {
    const { leadId, mobile } = await seedLead("outreach_attempted");
    const providerCallId = newId("ct");
    // Guessed call_connected from talk time, no transcript yet.
    const callId = await cloudtalk(mobile, { callId: providerCallId, talkTimeSec: 45 });
    // The Reports edit form posts the current outcome with every notes edit.
    await db.transaction((tx) => updateCall(tx, callId, { outcome: "call_connected", notes: "Left a voicemail?" }));
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    // The transcript then shows a voicemail: the lead stays where it is.
    await cloudtalk(mobile, {
      callId: providerCallId,
      talkTimeSec: 45,
      transcript: "You have reached Lerato, please leave a message after the tone.",
    });
    expect(await statusOf(leadId)).toBe("outreach_attempted");
  });

  it("moves nothing for a call to a lead at Discovery booked or in Nurture", async () => {
    for (const status of ["discovery_booked", "nurture"]) {
      const { leadId, mobile } = await seedLead(status);
      await cloudtalk(mobile, { outcome: "call_connected", talkTimeSec: 200, transcript: "A real conversation about the project." });
      await cloudtalk(mobile, { outcome: "No answer" });
      expect(await statusOf(leadId)).toBe(status);
      expect(await leadStageHistory(db, leadId)).toHaveLength(0);
    }
  });

  it("voids what an automatic move proved when a person says it was a mistake", async () => {
    const { leadId, mobile } = await seedLead();
    await cloudtalk(mobile, { outcome: "No answer" });
    expect(await steps(leadId)).toHaveLength(1);
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId, to: "new", actorUserId: repId, earlierMoveWasMistake: true }),
    );
    expect(await steps(leadId)).toEqual([]);
  });

  it("undoing the Contacted half of a call's two moves keeps the Outreach attempted row the same call proved", async () => {
    const { leadId, mobile } = await seedLead();
    // Connected by talk time, no transcript yet: Outreach attempted now, Contacted once it settles.
    const callId = await cloudtalk(mobile, { talkTimeSec: 120 });
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    const longAgo = new Date(Date.now() - 2 * 3_600_000);
    await db
      .update(schema.calls)
      .set({ startedAt: longAgo, endedAt: new Date(longAgo.getTime() + 120_000) })
      .where(eq(schema.calls.id, callId));
    await db.transaction((tx) => outreach.moveLeadForCall(tx, callId));
    expect(await statusOf(leadId)).toBe("contacted");

    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId, to: "outreach_attempted", actorUserId: repId, earlierMoveWasMistake: true }),
    );
    const live = await steps(leadId);
    expect(live.map((r) => [r.step, r.proof, r.proofRef])).toEqual([["outreach_attempted", "call", callId]]);
  });

  it("leaves a lead where a person moved it back when the settling job re-reads the call that moved it", async () => {
    const { leadId, mobile } = await seedLead();
    const providerCallId = newId("ct");
    // Guessed connected from talk time: Outreach attempted now, and the settling job is queued.
    const callId = await cloudtalk(mobile, { callId: providerCallId, talkTimeSec: 120 });
    expect(await statusOf(leadId)).toBe("outreach_attempted");
    // The transcript lands first: a real conversation.
    await cloudtalk(mobile, {
      callId: providerCallId,
      talkTimeSec: 120,
      transcript: "Hello, this is reception, I can pass on a message about the project.",
    });
    expect(await statusOf(leadId)).toBe("contacted");
    // It was a receptionist: the rep takes the Contacted move back.
    await db.transaction((tx) =>
      advanceLeadStatus(tx, { leadId, to: "outreach_attempted", actorUserId: repId, earlierMoveWasMistake: true }),
    );

    // The settling job still runs an hour after the call.
    const [job] = await db
      .select()
      .from(schema.jobOutbox)
      .where(eq(schema.jobOutbox.idempotencyKey, `call-outreach:${callId}`));
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000);
    await db
      .update(schema.calls)
      .set({ startedAt: twoHoursAgo, endedAt: new Date(twoHoursAgo.getTime() + 120_000) })
      .where(eq(schema.calls.id, callId));
    await dispatchJob({
      id: job!.id,
      kind: "call.settle_outreach",
      payload: { callId },
      attempts: 1,
      maxAttempts: 5,
      lockedBy: "outreach-test",
      leaseGeneration: 1,
      leaseExpiresAt: new Date(),
    });

    expect(await statusOf(leadId)).toBe("outreach_attempted");
    const toContacted = (await leadStageHistory(db, leadId)).filter((m) => m.to === "contacted");
    expect(toContacted).toHaveLength(1);
    expect(toContacted[0]).toMatchObject({ source: "cloudtalk-call" });
  });

  it("moves a lead entered while the person was still on the phone, dating Contacted at the call's start", async () => {
    const { leadId, mobile } = await seedLead();
    const startedAt = new Date(Date.now() - 5 * 60_000);
    // The rep entered the lead two minutes into the call; CloudTalk's webhook comes after it ends.
    await db
      .update(schema.leads)
      .set({ createdAt: new Date(startedAt.getTime() + 2 * 60_000) })
      .where(eq(schema.leads.id, leadId));
    const callId = await cloudtalk(mobile, {
      startedAt: startedAt.toISOString(),
      talkTimeSec: 240,
      transcript: "Thanks for calling back, yes we are looking at this for next quarter.",
    });
    expect(await statusOf(leadId)).toBe("contacted");
    expect((await steps(leadId)).find((r) => r.step === "contacted")).toMatchObject({
      proof: "call",
      proofRef: callId,
      happenedAt: startedAt,
    });
  });

  it("moves nothing on a late transcript of a call Fennec recorded before the lead was entered", async () => {
    const { leadId, mobile } = await seedLead();
    const providerCallId = newId("ct");
    // An inbound call, guessed connected: nothing moves until it settles.
    const callId = await cloudtalk(mobile, { callId: providerCallId, direction: "inbound", talkTimeSec: 240 });
    // It was March; the person was entered again as a lead in October.
    const march = new Date("2026-03-02T08:00:00.000Z");
    await db
      .update(schema.calls)
      .set({ startedAt: march, endedAt: new Date(march.getTime() + 240_000), createdAt: march })
      .where(eq(schema.calls.id, callId));
    await db.update(schema.leads).set({ createdAt: new Date("2026-10-01T00:00:00.000Z") }).where(eq(schema.leads.id, leadId));
    await cloudtalk(mobile, {
      callId: providerCallId,
      direction: "inbound",
      talkTimeSec: 240,
      transcript: "Thanks for calling back, yes we are looking at this for next quarter.",
    });
    expect(await statusOf(leadId)).toBe("new");
    expect(await leadStageHistory(db, leadId)).toHaveLength(0);
  });

  it("credits a call logged on a colleague's lead to whoever logged it", async () => {
    const { leadId, contactId } = await seedLead();
    const colleagueId = newId("usr");
    await db
      .insert(schema.users)
      .values({ id: colleagueId, email: `anselm-${colleagueId}@codefox.test`, name: "Anselm", role: "member" });
    const callId = await db.transaction((tx) =>
      recordManualCall(tx, { contactId, ownerId: colleagueId, outcome: "call_connected", leadId, loggedBy: repId }),
    );
    const [move] = await leadStageHistory(db, leadId);
    expect(move).toMatchObject({ to: "contacted", source: "manual-call", actorUserId: repId });
    expect(move!.detail).toMatchObject({ cause: "Call, logged by Bastian", proofRef: callId });
    // The call report still counts it for the lead's owner.
    const [row] = await db.select({ ownerId: schema.calls.ownerId }).from(schema.calls).where(eq(schema.calls.id, callId));
    expect(row!.ownerId).toBe(colleagueId);
  });

  describe("the Gmail sync", () => {
    beforeAll(async () => {
      await db
        .insert(schema.googleConnections)
        .values({ userId: repId, accountEmail: "rep@codefox.test", tokenCache: "{}" });
    });

    function message(from: string, to: string, over: Record<string, unknown> = {}) {
      return {
        id: newId("gm"),
        subject: "Re: our call",
        from: { email: from },
        to: [{ email: to }],
        cc: [],
        receivedAt: "2026-10-05T08:00:00.000Z",
        snippet: "",
        body: "Thanks",
        messageIdHeader: `<${newId("mid")}@mail.test>`,
        autoReply: false,
        ...over,
      };
    }

    async function noteFor(contactId: string) {
      const [note] = await db
        .select()
        .from(schema.activities)
        .where(and(eq(schema.activities.contactId, contactId), eq(schema.activities.kind, "note")));
      return note!;
    }

    it("moves an Outreach attempted lead to Contacted on a reply from the person's own address", async () => {
      const { leadId, contactId, email } = await seedLead("outreach_attempted");
      mailbox.items = [message(email, "rep@codefox.test")];
      await runAutoSync();

      expect(await statusOf(leadId)).toBe("contacted");
      expect((await noteFor(contactId)).payload).toMatchObject({ direction: "inbound", autoReply: false });
      const [move] = await leadStageHistory(db, leadId);
      expect(move).toMatchObject({ to: "contacted", source: "gmail-sync", actorUserId: null });
      expect((await steps(leadId)).find((r) => r.step === "contacted")).toMatchObject({
        proof: "email",
        happenedAt: new Date("2026-10-05T08:00:00.000Z"),
      });
    });

    it("does not move on an out-of-office reply", async () => {
      const { leadId, contactId, email } = await seedLead("outreach_attempted");
      mailbox.items = [message(email, "rep@codefox.test", { autoReply: true, subject: "Out of office" })];
      await runAutoSync();

      expect(await statusOf(leadId)).toBe("outreach_attempted");
      expect((await noteFor(contactId)).payload).toMatchObject({ direction: "inbound", autoReply: true });
    });

    it("moves a New lead to Outreach attempted on a message from the rep's mailbox, and once only", async () => {
      const { leadId, contactId, email } = await seedLead();
      mailbox.items = [message("rep@codefox.test", email)];
      await runAutoSync();
      await runAutoSync();

      expect(await statusOf(leadId)).toBe("outreach_attempted");
      expect((await noteFor(contactId)).payload).toMatchObject({ direction: "outbound" });
      expect(await leadStageHistory(db, leadId)).toHaveLength(1);
    });

    it("moves nothing on a message older than the lead, as a new mailbox's 90-day first sync reads", async () => {
      const { leadId, contactId, email } = await seedLead();
      await db
        .update(schema.leads)
        .set({ createdAt: new Date("2026-10-05T12:00:00.000Z") })
        .where(eq(schema.leads.id, leadId));
      mailbox.items = [message("rep@codefox.test", email, { receivedAt: "2026-03-10T08:00:00.000Z" })];
      await runAutoSync();

      expect((await noteFor(contactId)).payload).toMatchObject({ direction: "outbound" });
      expect(await statusOf(leadId)).toBe("new");
      expect(await steps(leadId)).toEqual([]);
    });

    it("counts a rep's message as outbound when the colleague they copied has their mailbox read first", async () => {
      const colleagueId = newId("usr");
      await db
        .insert(schema.users)
        .values({ id: colleagueId, email: `colleague-${colleagueId}@codefox.test`, name: "Colleague", role: "member" });
      mailbox.accounts[colleagueId] = `colleague-${colleagueId}@codefox.test`;
      await db
        .insert(schema.googleConnections)
        .values({ userId: colleagueId, accountEmail: mailbox.accounts[colleagueId], tokenCache: "{}" });
      try {
        const { leadId, contactId, email } = await seedLead();
        mailbox.items = [message("rep@codefox.test", email, { cc: [{ email: mailbox.accounts[colleagueId] }] })];
        mailbox.only = colleagueId;
        await runAutoSync();
        mailbox.only = null;
        await runAutoSync();

        expect((await noteFor(contactId)).payload).toMatchObject({ direction: "outbound", autoReply: false });
        expect(await statusOf(leadId)).toBe("outreach_attempted");
        const history = await leadStageHistory(db, leadId);
        expect(history).toHaveLength(1);
        expect(history[0]).toMatchObject({ source: "gmail-sync", actorUserId: repId });
      } finally {
        await db.delete(schema.googleConnections).where(eq(schema.googleConnections.userId, colleagueId));
      }
    });

    it("moves the lead when a rep imports the person's reply by hand, and the sync after it does not move it twice", async () => {
      const { leadId, contactId, email } = await seedLead("outreach_attempted");
      const reply = message(email, "rep@codefox.test");
      mailbox.items = [reply];
      const res = await importMessage(
        new Request("http://crm.test/api/integrations/google/import", {
          method: "POST",
          body: JSON.stringify({ leadId, messageId: reply.id }),
        }) as never,
      );
      expect(res.status).toBe(200);

      expect(await statusOf(leadId)).toBe("contacted");
      expect((await noteFor(contactId)).payload).toMatchObject({ source: "gmail-import", direction: "inbound" });
      const [move] = await leadStageHistory(db, leadId);
      expect(move).toMatchObject({ to: "contacted", source: "gmail-import" });
      expect(move!.detail).toMatchObject({ cause: "Gmail import" });

      await runAutoSync();
      expect(await leadStageHistory(db, leadId)).toHaveLength(1);
    });
  });

  it("log_outreach over MCP logs a reply and moves the lead to Contacted", async () => {
    const { leadId } = await seedLead("outreach_attempted");
    const res = await buildWriteLayer({ userId: repId, role: "member" }).logOutreach({
      leadId,
      channel: "linkedin",
      direction: "reply",
      note: "Happy to talk next week",
    });
    expect(res).toMatchObject({ ok: true, moved: true });
    expect(await statusOf(leadId)).toBe("contacted");
    await expect(
      buildWriteLayer({ userId: repId, role: "member" }).logOutreach({
        leadId,
        channel: "linkedin",
        direction: "sent",
        occurredAt: new Date(Date.now() + 86_400_000).toISOString(),
      }),
    ).rejects.toThrow("A message can't be logged with a time in the future.");
    await expect(
      buildWriteLayer({ userId: repId, role: "member" }).logOutreach({
        leadId,
        channel: "linkedin",
        direction: "sent",
        occurredAt: "yesterday",
      }),
    ).rejects.toThrow('"yesterday" is not a date: send YYYY-MM-DD, YYYY-MM-DDTHH:MM or an ISO timestamp with an offset.');
    // A time without an offset is on the business clock (Asia/Dubai, UTC+4).
    const { activityId } = await buildWriteLayer({ userId: repId, role: "member" }).logOutreach({
      leadId,
      channel: "linkedin",
      direction: "sent",
      occurredAt: "2026-10-05T09:00",
    });
    const [logged] = await db.select().from(schema.activities).where(eq(schema.activities.id, activityId));
    expect(logged!.occurredAt).toEqual(new Date("2026-10-05T05:00:00.000Z"));
  });

  it("opens the leads list on the leads still to be worked: New and Outreach attempted", async () => {
    const fresh = await seedLead();
    const tried = await seedLead("outreach_attempted");
    const talked = await seedLead("contacted");
    const { rows } = await listLeads(db, { status: "to_work", limit: 5000 });
    const ids = rows.map((r) => r.lead.id);
    expect(ids).toEqual(expect.arrayContaining([fresh.leadId, tried.leadId]));
    expect(ids).not.toContain(talked.leadId);
    expect(rows.every((r) => r.lead.status === "new" || r.lead.status === "outreach_attempted")).toBe(true);
  });

  it("the Contacted check lists every lead and changes nothing until it is applied, then moves only the outbound-only ones", async () => {
    const attemptAt = new Date("2026-09-02T09:00:00.000Z");
    const outboundCall = async (contactId: string, outcome = "no_answer") => {
      const id = newId("call");
      await db.insert(schema.calls).values({
        id,
        provider: "manual",
        providerCallId: newId("m"),
        direction: "outbound",
        outcome: outcome as never,
        connected: outcome === "call_connected",
        // A call logged in Fennec: its outcome is a person's (migration 0193).
        outcomeByHand: true,
        contactId,
        startedAt: attemptAt,
      });
      return id;
    };
    const note = (contactId: string, payload: Record<string, unknown>, participants: string[] = []) =>
      db.insert(schema.activities).values({
        id: newId("act"),
        kind: "note",
        subjectType: "contact",
        subjectId: contactId,
        contactId,
        title: "Note",
        participants,
        occurredAt: new Date("2026-09-03T09:00:00.000Z"),
        payload,
      });

    const talked = await seedLead("contacted");
    await outboundCall(talked.contactId, "call_connected");
    const tried = await seedLead("contacted");
    const attemptId = await outboundCall(tried.contactId);
    // Its Contacted row was proved by something other than a move (here a
    // logged message): applying voids it all the same.
    await db.transaction((tx) =>
      record(tx, {
        step: "contacted",
        happenedAt: attemptAt,
        proof: "manual",
        proofRef: newId("act"),
        leadId: tried.leadId,
      }),
    );
    const silent = await seedLead("contacted");
    // Listed to move too, but not on the list Bastian approves.
    const unapproved = await seedLead("contacted");
    await outboundCall(unapproved.contactId);
    // The person's reply was imported by hand, not synced: it still counts.
    const imported = await seedLead("contacted");
    await outboundCall(imported.contactId);
    await note(
      imported.contactId,
      { source: "gmail-import", direction: "inbound", autoReply: false },
      [imported.email, "rep@codefox.test"],
    );
    // A LinkedIn note from before Log reply, with no direction, and a WhatsApp
    // note may each record a conversation: a person reads them first.
    const linkedin = await seedLead("contacted");
    await note(linkedin.contactId, { channel: "linkedin" });
    const whatsapp = await seedLead("contacted");
    await outboundCall(whatsapp.contactId);
    await note(whatsapp.contactId, { channel: "whatsapp" });
    // Booked a discovery, then moved back by hand to Contacted, the person
    // answering that the booking really happened: only outbound calls since.
    const rebooked = await seedLead();
    for (const [to, mistake] of [
      ["contacted", null],
      ["discovery_booked", null],
      ["contacted", false],
    ] as const) {
      await db.transaction((tx) =>
        advanceLeadStatus(tx, { leadId: rebooked.leadId, to, actorUserId: repId, earlierMoveWasMistake: mistake }),
      );
    }
    await outboundCall(rebooked.contactId);
    // A 10 second CloudTalk call with no outcome: ingest guessed it connected, but it is no conversation.
    const hungUp = await seedLead("contacted");
    await db.insert(schema.calls).values({
      id: newId("call"),
      provider: "cloudtalk",
      providerCallId: newId("ct"),
      direction: "outbound",
      outcome: "call_connected",
      connected: true,
      talkTimeSec: 10,
      contactId: hungUp.contactId,
      startedAt: attemptAt,
      payload: { callId: "ct_hung_up", talkTimeSec: 10 },
    });
    // A test record is listed like any other, and says so.
    const flagged = await seedLead("contacted");
    await outboundCall(flagged.contactId);
    await db.update(schema.leads).set({ isTest: true }).where(eq(schema.leads.id, flagged.leadId));
    const ours = [talked, tried, silent, unapproved, imported, linkedin, whatsapp, rebooked, hungUp, flagged].map(
      (l) => l.leadId,
    );

    const plan = async () =>
      (await db.transaction((tx) => backfill.planContactedCheck(tx))).filter((r) => ours.includes(r.leadId));
    const verdicts = (rows: Awaited<ReturnType<typeof plan>>) => Object.fromEntries(rows.map((r) => [r.leadId, r.verdict]));
    // One plan of the whole database read three ways: nothing is written between the reads.
    const planned = await plan();
    expect(verdicts(planned)).toEqual({
      [talked.leadId]: "keep",
      [tried.leadId]: "move",
      [silent.leadId]: "nothing_found",
      [unapproved.leadId]: "move",
      [imported.leadId]: "keep",
      [linkedin.leadId]: "look",
      [whatsapp.leadId]: "look",
      [rebooked.leadId]: "look",
      [hungUp.leadId]: "move",
      [flagged.leadId]: "move",
    });
    const names = Object.fromEntries(planned.map((r) => [r.leadId, r.name]));
    expect(names[flagged.leadId]).toMatch(/ \(test record\)$/);
    expect(names[tried.leadId]).not.toMatch(/test record/);
    // Each row shows its evidence, with its kind and date.
    expect(planned.find((r) => r.leadId === tried.leadId)!.why).toBe(
      "1 outbound attempt(s), no conversation: outbound call, no_answer, 0 s 2026-09-02",
    );
    // Planning wrote nothing.
    for (const id of ours) expect(await statusOf(id)).toBe("contacted");
    const bookedRow = async () =>
      (await steps(rebooked.leadId)).filter((r) => r.step === "discovery_booked");
    expect(await bookedRow()).toHaveLength(1);

    // Bastian approved `tried`, and `talked` and `rebooked` by mistake: only the one still listed to move moves.
    const approved = new Set([tried.leadId, talked.leadId, rebooked.leadId]);
    const { moved, skipped } = await db.transaction(async (tx) =>
      backfill.applyContactedCheck(tx, await backfill.planContactedCheck(tx), approved),
    );
    expect(moved).toEqual([tried.leadId]);
    expect(skipped).toEqual([talked.leadId, rebooked.leadId]);
    expect(await statusOf(tried.leadId)).toBe("outreach_attempted");
    for (const id of ours.filter((id) => id !== tried.leadId)) expect(await statusOf(id)).toBe("contacted");
    // The booking the person kept still counts.
    expect(await bookedRow()).toHaveLength(1);
    expect((await leadStageHistory(db, tried.leadId))[0]).toMatchObject({ source: "contacted-check" });
    const live = await steps(tried.leadId);
    expect(live.filter((r) => r.step === "contacted")).toEqual([]);
    expect(live).toContainEqual({
      step: "outreach_attempted",
      proof: "call",
      proofRef: attemptId,
      happenedAt: attemptAt,
    });
    // A second run finds nothing left to move.
    expect(verdicts(await plan())[tried.leadId]).toBeUndefined();
  });

  it("the direction backfill fills in synced notes from their sender and mailbox, only with --apply", async () => {
    await db
      .insert(schema.googleConnections)
      .values({ userId: repId, accountEmail: "rep@codefox.test", tokenCache: "{}" })
      .onConflictDoNothing();
    const { contactId, email } = await seedLead();
    const note = async (from: string) => {
      const id = newId("act");
      await db.insert(schema.activities).values({
        id,
        kind: "note",
        subjectType: "contact",
        subjectId: contactId,
        contactId,
        title: "Email: hello",
        participants: [from, "someone@else.test"],
        payload: { source: "gmail-sync", gmailMessageId: id },
      });
      await db.insert(schema.googleSyncedItems).values({
        id: newId("gsi"),
        userId: repId,
        itemKind: "email",
        externalId: `<${id}@mail.test>`,
        contactId,
        activityId: id,
      });
      return id;
    };
    const out = await note("Rep@codefox.test");
    const inbound = await note(email);
    const planned = Object.fromEntries(
      (await db.transaction((tx) => backfill.planDirectionBackfill(tx)))
        .filter((f) => f.activityId === out || f.activityId === inbound)
        .map((f) => [f.activityId, f.direction]),
    );
    expect(planned).toEqual({ [out]: "outbound", [inbound]: "inbound" });
    const directionOf = async (id: string) =>
      (await db.select().from(schema.activities).where(eq(schema.activities.id, id)))[0]!.payload?.direction;
    expect(await directionOf(out)).toBeUndefined();

    await db.transaction(async (tx) => backfill.applyDirectionBackfill(tx, await backfill.planDirectionBackfill(tx)));
    expect(await directionOf(out)).toBe("outbound");
    expect(await directionOf(inbound)).toBe("inbound");
    const again = await db.transaction((tx) => backfill.planDirectionBackfill(tx));
    expect(again.map((f) => f.activityId)).not.toContain(out);
  });
});
