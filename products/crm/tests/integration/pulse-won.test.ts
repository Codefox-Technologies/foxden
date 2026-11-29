import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";
import { eq, like } from "drizzle-orm";
import { newId } from "@/common/ids";

/**
 * Play 18, rung 2: a win reaches Pulse as `opportunity.signed`.
 *
 * `tests/integration/setup.ts` configures the Pulse handoff for this suite;
 * Pulse itself is a stubbed `fetch`.
 */
describe("the win reaches Pulse", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let moveDealStage: typeof import("@/modules/deals/service").moveDealStage;
  let updateDeal: typeof import("@/modules/deals/service").updateDeal;
  let sendPulseEvent: typeof import("@/modules/pulse/handoff").sendPulseEvent;
  let leaseJobs: typeof import("@/modules/jobs/service").leaseJobs;
  let completeJob: typeof import("@/modules/jobs/service").completeJob;
  let failJob: typeof import("@/modules/jobs/service").failJob;
  let listJobs: typeof import("@/modules/jobs/read").listJobs;
  let dispatchJob: typeof import("@/worker/handlers").dispatchJob;

  let ownerId: string;
  let pipelineId: string;
  let proposalStageId: string;
  let wonStageId: string;

  async function qualifiedDeal(over: Partial<typeof import("@/db/schema").deals.$inferInsert> = {}) {
    const companyId = newId("cmp");
    await db.insert(schema.companies).values({ id: companyId, name: "Acme" });
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({ id: contactId, firstName: "Matthew", source: "outbound" });
    const dealId = newId("dl");
    await db.insert(schema.deals).values({
      id: dealId,
      pipelineId,
      stageId: proposalStageId,
      contactId,
      companyId,
      ownerId,
      title: "Acme",
      pulseFennecCompanyId: companyId,
      pulseCompanyId: "org_pulse_1",
      pulseDiscoveryChannelId: "chn_pulse_1",
      pulseQualifiedAt: new Date("2026-09-01T10:00:00Z"),
      agreedStartAt: new Date("2026-10-01T05:00:00Z"),
      ...over,
    });
    return { dealId, companyId };
  }

  const wonJobs = (dealId: string) =>
    db.select().from(schema.jobOutbox).where(like(schema.jobOutbox.idempotencyKey, `pulse-won:${dealId}:%`));

  /**
   * One pass of the worker loop (src/worker/index.ts) over this job: lease,
   * dispatch, then complete or fail. Due at the epoch, so it is the row the
   * lease takes rather than another file's leftovers — and if it is not, the
   * pass says so instead of running somebody else's job.
   */
  async function workerPass(jobId: string) {
    await db.update(schema.jobOutbox).set({ runAt: new Date(0) }).where(eq(schema.jobOutbox.id, jobId));
    const [job] = await leaseJobs(db, "worker-pulse-down", 1);
    expect(job?.id).toBe(jobId);
    try {
      await dispatchJob(job!);
      await completeJob(db, job!);
    } catch (err) {
      await failJob(db, job!, err);
    }
  }

  type Sent = { url: string; body: string; signature: string | null; signal: AbortSignal | null };
  function pulseAnswers(status: number, body: unknown): Sent[] {
    const sent: Sent[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
      sent.push({
        url: String(input),
        body: String(init.body),
        signature: new Headers(init.headers).get("x-codefox-signature"),
        signal: init.signal ?? null,
      });
      return Response.json(body, { status });
    });
    return sent;
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ moveDealStage, updateDeal } = await import("@/modules/deals/service"));
    ({ sendPulseEvent } = await import("@/modules/pulse/handoff"));
    ({ leaseJobs, completeJob, failJob } = await import("@/modules/jobs/service"));
    ({ listJobs } = await import("@/modules/jobs/read"));
    ({ dispatchJob } = await import("@/worker/handlers"));
    ownerId = newId("usr");
    await db.insert(schema.users).values({ id: ownerId, email: `${ownerId}@codefox.test`, name: "Bastian", role: "member" });
    const brandId = newId("br");
    pipelineId = newId("pip");
    proposalStageId = newId("stg");
    wonStageId = newId("stg");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Won Brand" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Won" });
    await db.insert(schema.pipelineStages).values([
      { id: proposalStageId, pipelineId, name: "Proposal & Commercials", slug: "proposal-commercials", position: 1 },
      { id: wonStageId, pipelineId, name: "Closed Won", slug: "closed-won", position: 3, isWon: true },
    ]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("carries the SOW's own signature time when Corsac told us of one", async () => {
    const { dealId } = await qualifiedDeal({ sowSignedAt: new Date("2026-09-15T13:05:00Z"), sowCorsacDocumentId: "doc_sow" });
    expect((await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: wonStageId, actorUserId: ownerId }))).ok).toBe(true);
    const [job] = await wonJobs(dealId);
    expect(job!.payload).toMatchObject({
      eventType: "opportunity.signed",
      data: { signedAt: "2026-09-15T13:05:00.000Z", agreedStartAt: "2026-10-01T05:00:00.000Z" },
    });
  });

  it("sends exactly the stored bytes, signed, with a timeout — and writes nothing back", async () => {
    const { dealId, companyId } = await qualifiedDeal();
    await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: wonStageId, actorUserId: ownerId }));
    const [job] = await wonJobs(dealId);
    const before = (await db.select().from(schema.deals).where(eq(schema.deals.id, dealId)))[0]!;

    const sent = pulseAnswers(201, { ok: true, companyId: "org_pulse_1", discoveryChannelId: "chn_pulse_1" });
    await sendPulseEvent(job!.payload);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toMatch(/\/api\/webhooks\/fennec$/);
    expect(JSON.parse(sent[0]!.body)).toEqual(job!.payload);
    const secret = process.env.PULSE_HANDOFF_SECRET!;
    expect(sent[0]!.signature).toBe(`sha256=${createHmac("sha256", secret).update(sent[0]!.body).digest("hex")}`);
    expect(sent[0]!.signal).not.toBeNull();
    expect(JSON.parse(sent[0]!.body).data.fennecCompanyId).toBe(companyId);

    // A retry must be byte-identical: Pulse refuses a reused event id whose
    // body hashes differently, for ever.
    await sendPulseEvent(job!.payload);
    expect(sent[1]!.body).toBe(sent[0]!.body);

    const after = (await db.select().from(schema.deals).where(eq(schema.deals.id, dealId)))[0]!;
    expect(after.pulseQualifiedAt).toEqual(before.pulseQualifiedAt);
    expect(after.pulseHandoffAt).toEqual(before.pulseHandoffAt);
  });

  it("Pulse down: the send throws so the outbox retries, and the deal stays won", async () => {
    const { dealId } = await qualifiedDeal();
    await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: wonStageId, actorUserId: ownerId }));
    const [job] = await wonJobs(dealId);
    pulseAnswers(500, { message: "down" });
    await expect(sendPulseEvent(job!.payload)).rejects.toThrow(/Pulse handoff failed: 500/);
    const [deal] = await db.select().from(schema.deals).where(eq(schema.deals.id, dealId));
    expect(deal!.status).toBe("won");
  });

  it("Pulse down for good: the signed SOW's message dead-letters with Pulse's error, and the deal stays won", async () => {
    const { dealId } = await qualifiedDeal({ sowSignedAt: new Date("2026-09-15T13:05:00Z"), sowCorsacDocumentId: "doc_sow" });
    await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: wonStageId, actorUserId: ownerId }));
    const [job] = await wonJobs(dealId);
    const sent = pulseAnswers(500, { message: "down" });
    for (let i = 0; i < job!.maxAttempts; i++) await workerPass(job!.id);

    // Every attempt reached Pulse: none was swallowed on the way as done.
    expect(sent).toHaveLength(job!.maxAttempts);
    // listJobs is what list_jobs reads; the Job queue page runs its own query
    // over the same status = 'dead'.
    const dead = (await listJobs(db, { status: "dead" })).find((j) => j.id === job!.id);
    expect(dead).toMatchObject({ kind: "pulse.opportunity_won", attempts: job!.maxAttempts });
    expect(dead!.lastError).toMatch(/Pulse handoff failed: 500/);
    const [deal] = await db.select().from(schema.deals).where(eq(schema.deals.id, dealId));
    expect(deal!.status).toBe("won");
  });

  it("never tells Pulse an older signedAt than it was told: a stamp landing after a hand-made win", async () => {
    const { dealId } = await qualifiedDeal();
    await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: wonStageId, actorUserId: ownerId }));
    const won = (await db.select().from(schema.deals).where(eq(schema.deals.id, dealId)))[0]!;
    // The nightly sync finds the signature a day late — earlier than the win.
    await db.update(schema.deals).set({ sowSignedAt: new Date(won.wonAt!.getTime() - 3_600_000) }).where(eq(schema.deals.id, dealId));
    await db.transaction((tx) => updateDeal(tx, dealId, { agreedStartAt: "2026-10-08T05:00:00.000Z" }, ownerId));
    const jobs = (await wonJobs(dealId)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    expect(jobs).toHaveLength(2);
    const sent = jobs.map((j) => (j.payload as { data: { signedAt: string } }).data.signedAt);
    expect(sent[1]).toBe(sent[0]);
  });

  it("a snapshot overtaken before it went out is not sent: a later start date, or a reopened deal", async () => {
    const { dealId } = await qualifiedDeal();
    await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: wonStageId, actorUserId: ownerId }));
    await db.transaction((tx) => updateDeal(tx, dealId, { agreedStartAt: "2026-10-08T05:00:00.000Z" }, ownerId));
    const [first, second] = (await wonJobs(dealId)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const sent = pulseAnswers(201, { ok: true, companyId: "org_pulse_1", discoveryChannelId: "chn_pulse_1" });
    // The newer snapshot first (the older was waiting on a retry), then the older.
    await sendPulseEvent(second!.payload);
    await sendPulseEvent(first!.payload);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]!.body).data.agreedStartAt).toBe("2026-10-08T05:00:00.000Z");

    // Reopened before the retry: nothing is sent at all.
    await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: proposalStageId, actorUserId: ownerId }));
    await sendPulseEvent(second!.payload);
    expect(sent).toHaveLength(1);
  });

  it("sends the agreed start as 09:00 business time on its day, however it was stored", async () => {
    // Local midnight on 1 October in Dubai is 30 September in UTC — the day
    // Pulse would have scheduled from.
    const { dealId } = await qualifiedDeal({ agreedStartAt: new Date("2026-09-30T20:00:00Z") });
    await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: wonStageId, actorUserId: ownerId }));
    const [job] = await wonJobs(dealId);
    expect((job!.payload as { data: { agreedStartAt: string } }).data.agreedStartAt).toBe("2026-10-01T05:00:00.000Z");
  });

  it("a Pulse that answers for a different channel is refused, not believed", async () => {
    const { dealId } = await qualifiedDeal();
    await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: wonStageId, actorUserId: ownerId }));
    const [job] = await wonJobs(dealId);
    pulseAnswers(201, { ok: true, companyId: "org_pulse_1", discoveryChannelId: "chn_someone_else" });
    await expect(sendPulseEvent(job!.payload)).rejects.toThrow(/conflicting discoveryChannelId/);
  });

  it("an owner cleared after qualification refuses the win, and a won deal keeps its owner", async () => {
    const { dealId } = await qualifiedDeal();
    // Allowed here: only the handoff stage itself holds on to the owner.
    await db.transaction((tx) => updateDeal(tx, dealId, { ownerId: null }, ownerId));
    expect(await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: wonStageId, actorUserId: ownerId }))).toEqual({
      ok: false,
      error: "Assign an owner before marking the opportunity won",
    });
    expect(await wonJobs(dealId)).toHaveLength(0);

    await db.transaction((tx) => updateDeal(tx, dealId, { ownerId }, ownerId));
    expect((await db.transaction((tx) => moveDealStage(tx, { dealId, toStageId: wonStageId, actorUserId: ownerId }))).ok).toBe(true);
    await expect(db.transaction((tx) => updateDeal(tx, dealId, { ownerId: null }, ownerId))).rejects.toThrow(
      "An owner is required for a won opportunity",
    );
    const [row] = await db.select().from(schema.deals).where(eq(schema.deals.id, dealId));
    expect(row!.ownerId).toBe(ownerId);
  });
});
