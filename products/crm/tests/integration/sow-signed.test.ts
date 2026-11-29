import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, like } from "drizzle-orm";
import { buildDocumentCompleted } from "@codefox/shared/contracts/events.ts";
import { newId } from "@/common/ids";
import { writeCodefoxSteps } from "./codefox-steps";

// Before anything reads env(): Corsac is configured, and these are our domains.
process.env.CORSAC_API_KEY = "csk_integration_do_not_leak";
process.env.CORSAC_ORIGIN = "https://sign.test.invalid";
process.env.ALLOWED_EMAIL_DOMAINS = "codefox.test";

/**
 * Play 18, rung 1: a signed SOW stamps the deal it was drawn for — once, from
 * whichever of the two paths hears it first — and an NDA never does.
 */
describe("a signed SOW stamps its deal", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let recordWebhookDelivery: typeof import("@/modules/capture/service").recordWebhookDelivery;
  let processDelivery: typeof import("@/modules/capture/service").processDelivery;
  let syncPaper: typeof import("@/modules/paper/send").syncPaper;
  let processCorsacDocument: typeof import("@/modules/capture/corsac-document").processCorsacDocument;
  let evaluateRules: typeof import("@/modules/automations/service").evaluateRules;
  let confirmProposal: typeof import("@/modules/deals/proposals").confirmProposal;

  let ownerId: string;
  let pipelineId: string;
  let stageId: string;

  const SIGNED_AT = "2026-09-15T13:05:00.000Z";

  async function deal() {
    const email = `buyer-${newId("t")}@acme.test`;
    const contactId = newId("cnt");
    await db.insert(schema.contacts).values({
      id: contactId,
      firstName: "Matthew",
      lastName: "Adams",
      email,
      normalizedEmail: email,
      source: "outbound",
    });
    const dealId = newId("dl");
    await db.insert(schema.deals).values({ id: dealId, pipelineId, stageId, contactId, ownerId, title: "Acme" });
    return { email, contactId, dealId };
  }

  async function paper(d: { dealId: string; contactId: string }, kind: string, status: "sent" | "completed" = "sent") {
    const documentId = `doc_${newId("t")}`;
    const [row] = await db
      .insert(schema.dealPapers)
      .values({ id: newId("ppr"), dealId: d.dealId, kind, status, corsacDocumentId: documentId, contactId: d.contactId, sentAt: new Date("2026-09-12T09:00:00Z") })
      .returning();
    return row!;
  }

  const completed = (documentId: string, email: string, title = "Statement of Work — Acme") =>
    buildDocumentCompleted({
      orgId: "org_codefox_ai",
      documentId,
      title,
      signers: [
        { email, name: "Matthew Adams", signedAt: SIGNED_AT },
        { email: "ellis@codefox.test", name: "Ellis Carver", signedAt: SIGNED_AT },
      ],
      completedAt: SIGNED_AT,
      emittedAt: "2026-09-15T13:05:30.000Z",
    });

  async function deliver(event: ReturnType<typeof completed>) {
    const key = `corsac:${event.id}`;
    await db.transaction((tx) => recordWebhookDelivery(tx, "corsac", key, event as unknown as Record<string, unknown>));
    const [row] = await db
      .select()
      .from(schema.webhookDeliveries)
      .where(and(eq(schema.webhookDeliveries.source, "corsac"), eq(schema.webhookDeliveries.idempotencyKey, key)));
    await db.transaction((tx) => processDelivery(tx, row!.id));
  }

  const dealRow = async (id: string) =>
    (await db.select().from(schema.deals).where(eq(schema.deals.id, id)))[0]!;
  const evaluateJobs = (dealId: string) =>
    db.select().from(schema.jobOutbox).where(like(schema.jobOutbox.idempotencyKey, `sow-signed:${dealId}%`));

  /** Corsac, as the nightly sync sees it: this document, now completed. */
  function corsacSays(documentId: string, email: string, testMode = false) {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname !== `/api/v1/documents/${documentId}`) return new Response(null, { status: 404 });
      return Response.json({
        id: documentId,
        kind: "document",
        title: "Statement of Work — Acme",
        status: "completed",
        testMode,
        sentAt: "2026-09-12T09:00:00.000Z",
        completedAt: SIGNED_AT,
        recipients: [
          { id: "rcp_them", name: "Matthew Adams", email, role: "signer", roleName: null, orderIndex: null, completedAt: SIGNED_AT },
          { id: "rcp_us", name: "Ellis Carver", email: "ellis@codefox.test", role: "signer", roleName: null, orderIndex: null, completedAt: SIGNED_AT },
          { id: "rcp_cc", name: "Finance", email: "finance@acme.test", role: "cc", roleName: null, orderIndex: null },
        ],
        fields: [],
      });
    });
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ recordWebhookDelivery, processDelivery } = await import("@/modules/capture/service"));
    ({ syncPaper } = await import("@/modules/paper/send"));
    ({ processCorsacDocument } = await import("@/modules/capture/corsac-document"));
    ({ evaluateRules } = await import("@/modules/automations/service"));
    ({ confirmProposal } = await import("@/modules/deals/proposals"));
    ownerId = newId("usr");
    await db.insert(schema.users).values({ id: ownerId, email: `${ownerId}@codefox.test`, name: "Hugo", role: "member" });
    const brandId = newId("br");
    pipelineId = newId("pip");
    stageId = newId("stg");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "SOW Brand" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "SOW" });
    await writeCodefoxSteps(db, pipelineId);
    await db.insert(schema.pipelineStages).values([
      { id: stageId, pipelineId, name: "Proposal & Commercials", slug: "proposal-commercials", position: 1 },
      // What the shipped sow_signed rule proposes; only the last test wins a deal.
      { id: newId("stg"), pipelineId, name: "Closed Won", slug: "closed-won", position: 3, isWon: true },
    ]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("the webhook stamps the deal with Corsac's time, and queues the sow_signed rules once", async () => {
    const d = await deal();
    const sow = await paper(d, "sow");
    await deliver(completed(sow.corsacDocumentId!, d.email));

    const row = await dealRow(d.dealId);
    expect(row.sowSignedAt).toEqual(new Date(SIGNED_AT));
    expect(row.sowCorsacDocumentId).toBe(sow.corsacDocumentId);
    expect(row.stageId).toBe(stageId);
    expect(row.status).toBe("open");

    const jobs = await evaluateJobs(d.dealId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.kind).toBe("automation.evaluate");
    // Names only, and not ours: Ellis countersigning is not the news.
    expect(jobs[0]!.payload).toMatchObject({
      trigger: "sow_signed",
      dealId: d.dealId,
      stageSlug: "proposal-commercials",
      documentId: sow.corsacDocumentId,
      documentTitle: "Statement of Work — Acme",
      signedAt: SIGNED_AT,
      signers: ["Matthew Adams"],
    });
    expect(JSON.stringify(jobs[0]!.payload)).not.toContain("@");
  });

  it("a signer whose name is really their address is never named", async () => {
    const d = await deal();
    const sow = await paper(d, "sow");
    await deliver(
      buildDocumentCompleted({
        orgId: "org_codefox_ai",
        documentId: sow.corsacDocumentId!,
        title: "Statement of Work — Acme",
        signers: [
          { email: d.email, name: d.email, signedAt: SIGNED_AT },
          { email: "priya@acme.test", name: "Priya Naidoo", signedAt: SIGNED_AT },
        ],
        completedAt: SIGNED_AT,
        emittedAt: "2026-09-15T13:05:30.000Z",
      }),
    );
    const [job] = await evaluateJobs(d.dealId);
    expect(job!.payload).toMatchObject({ signers: ["Priya Naidoo"] });
    expect(JSON.stringify(job!.payload)).not.toContain("@");
  });

  it("a redelivery, even one Corsac re-sends with a later clock, changes nothing", async () => {
    const d = await deal();
    const sow = await paper(d, "sow");
    await deliver(completed(sow.corsacDocumentId!, d.email));
    // A second completion for the same document under a fresh delivery key is
    // what a replayed body would look like; the stamp must still hold.
    await db.transaction((tx) =>
      processCorsacDocument(tx, { ...completed(sow.corsacDocumentId!, d.email), completedAt: "2026-09-16T08:00:00.000Z" }),
    );
    expect((await dealRow(d.dealId)).sowSignedAt).toEqual(new Date(SIGNED_AT));
    expect(await evaluateJobs(d.dealId)).toHaveLength(1);
  });

  it("an NDA never stamps anything, whatever it is called", async () => {
    const d = await deal();
    const nda = await paper(d, "nda");
    await deliver(completed(nda.corsacDocumentId!, d.email, "SOW phase — Mutual NDA"));
    expect((await dealRow(d.dealId)).sowSignedAt).toBeNull();
    expect(await evaluateJobs(d.dealId)).toHaveLength(0);
    // The signature itself is still recorded, as it always was.
    const [line] = await db.select().from(schema.activities).where(eq(schema.activities.dealId, d.dealId));
    expect(line?.title).toBe("Signed — SOW phase — Mutual NDA");
  });

  it("a document Fennec did not draw is recorded and stamps nothing", async () => {
    const d = await deal();
    await deliver(completed(`doc_${newId("t")}`, d.email));
    expect((await dealRow(d.dealId)).sowSignedAt).toBeNull();
    expect(await evaluateJobs(d.dealId)).toHaveLength(0);
  });

  it("the nightly sync stamps it when the webhook never came", async () => {
    const d = await deal();
    const sow = await paper(d, "sow");
    corsacSays(sow.corsacDocumentId!, d.email);
    expect(await syncPaper(db, sow)).toBe("completed");

    const row = await dealRow(d.dealId);
    expect(row.sowSignedAt).toEqual(new Date(SIGNED_AT));
    const jobs = await evaluateJobs(d.dealId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.payload).toMatchObject({ signers: ["Matthew Adams"], signedAt: SIGNED_AT });
  });

  it("a test document the sync finds signed is practice: the paper says so, the deal is not stamped", async () => {
    const d = await deal();
    const sow = await paper(d, "sow");
    corsacSays(sow.corsacDocumentId!, d.email, true);
    expect(await syncPaper(db, sow)).toBe("completed");
    expect((await dealRow(d.dealId)).sowSignedAt).toBeNull();
    expect(await evaluateJobs(d.dealId)).toHaveLength(0);
  });

  it("the sync first and the webhook after: one stamp, and the webhook still leaves its line", async () => {
    const d = await deal();
    const sow = await paper(d, "sow");
    corsacSays(sow.corsacDocumentId!, d.email);
    await syncPaper(db, sow);
    vi.unstubAllGlobals();
    await deliver(completed(sow.corsacDocumentId!, d.email));

    expect(await evaluateJobs(d.dealId)).toHaveLength(1);
    const lines = await db.select().from(schema.activities).where(eq(schema.activities.dealId, d.dealId));
    expect(lines.map((l) => l.title)).toContain("Signed — Statement of Work — Acme");
  });

  it("whichever kind the pipeline says closes the deal stamps it, and no other (DEAL-11)", async () => {
    const { setPaperKind } = await import("@/modules/paper/kinds");
    const adminId = newId("usr");
    await db.insert(schema.users).values({ id: adminId, email: `${adminId}@codefox.test`, name: "Admin", role: "admin" });
    await db.transaction(async (tx) => {
      await setPaperKind(tx, adminId, { pipelineId, key: "Master agreement", add: true, closesDeal: true });
      await setPaperKind(tx, adminId, { pipelineId, key: "sow", closesDeal: false });
    });
    try {
      const d = await deal();
      await deliver(completed((await paper(d, "sow")).corsacDocumentId!, d.email));
      expect((await dealRow(d.dealId)).sowSignedAt).toBeNull();
      const msa = await paper(d, "master_agreement");
      await deliver(completed(msa.corsacDocumentId!, d.email, "Master agreement — Acme"));
      expect((await dealRow(d.dealId)).sowCorsacDocumentId).toBe(msa.corsacDocumentId);
      expect((await evaluateJobs(d.dealId)).map((j) => (j.payload as { trigger: string }).trigger)).toEqual(["sow_signed"]);
      // A kind names its own Corsac template, and a template id that is not one is refused.
      const { pipelinePaperKinds } = await import("@/modules/paper/kinds");
      await db.transaction((tx) => setPaperKind(tx, adminId, { pipelineId, key: "master_agreement", templateId: "doc_msa" }));
      expect((await pipelinePaperKinds(db, pipelineId)).find((k) => k.key === "master_agreement")).toMatchObject({ closesDeal: true, templateId: "doc_msa" });
      await expect(db.transaction((tx) => setPaperKind(tx, adminId, { pipelineId, key: "master_agreement", templateId: "../x" }))).rejects.toThrow("not a Corsac template id");
      // One Corsac does not give this instance's key is refused as it is named, not found by the next deal,
      // asked by every caller before its transaction opens (paper.test.ts proves the callers do).
      const { refusePaperKindTemplate } = await import("@/modules/paper/kinds");
      vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
      await expect(refusePaperKindTemplate(db, { pipelineId, key: "master_agreement", templateId: "doc_gone" })).rejects.toThrow(
        /^Corsac has no template doc_gone for this instance's key: it was deleted in Corsac/,
      );
      await refusePaperKindTemplate(db, { pipelineId, key: "master_agreement", templateId: "doc_msa" }); // its own already: not asked
      vi.unstubAllGlobals();
    } finally {
      // The kinds back as the other tests read them.
      await db.transaction(async (tx) => {
        await setPaperKind(tx, adminId, { pipelineId, key: "sow", closesDeal: true });
        await setPaperKind(tx, adminId, { pipelineId, key: "master_agreement", archived: true });
      });
    }
  });

  it("the webhook first and the sync after: the sync has nothing left to do", async () => {
    const d = await deal();
    const sow = await paper(d, "sow");
    await deliver(completed(sow.corsacDocumentId!, d.email));
    const [fresh] = await db.select().from(schema.dealPapers).where(eq(schema.dealPapers.id, sow.id));
    corsacSays(sow.corsacDocumentId!, d.email);
    expect(await syncPaper(db, fresh!)).toBe("completed");
    expect(await evaluateJobs(d.dealId)).toHaveLength(1);
  });

  it("the same signature three times — the sync, the webhook, a replay after the win — is one proposal and one message to Pulse", async () => {
    const d = await deal();
    // Qualified for Pulse, so Confirm can win it and the win is a message.
    const companyId = newId("cmp");
    await db.insert(schema.companies).values({ id: companyId, name: "Acme" });
    await db
      .update(schema.deals)
      .set({
        companyId,
        pulseFennecCompanyId: companyId,
        pulseCompanyId: "org_pulse",
        pulseDiscoveryChannelId: `chn_${d.dealId}`,
        pulseQualifiedAt: new Date("2026-09-01T10:00:00Z"),
      })
      .where(eq(schema.deals.id, d.dealId));
    const sow = await paper(d, "sow");

    // The worker after each arrival, running every sow_signed job the deal has
    // — the ones it already ran included, as a retry would.
    const evaluate = async () => {
      for (const job of await evaluateJobs(d.dealId)) await db.transaction((tx) => evaluateRules(tx, job.payload as never));
    };

    // The nightly sync first: the path an instance without the suite rail has.
    corsacSays(sow.corsacDocumentId!, d.email);
    await syncPaper(db, sow);
    vi.unstubAllGlobals();
    await evaluate();
    // Then the webhook, for a paper the sync has already completed.
    await deliver(completed(sow.corsacDocumentId!, d.email));
    await evaluate();

    const [open] = await db.select().from(schema.stageProposals).where(eq(schema.stageProposals.dealId, d.dealId));
    const agreedStartAt = new Date("2026-10-01T05:00:00.000Z");
    expect(await db.transaction((tx) => confirmProposal(tx, { proposalId: open!.id, agreedStartAt, actorUserId: ownerId }))).toEqual({
      ok: true,
      dealId: d.dealId,
      won: true,
    });

    // Then Corsac again, after the win and with a later clock. The stamp
    // refuses it, and re-running the original evaluate job against the now-won
    // deal still makes no second proposal.
    await db.transaction((tx) =>
      processCorsacDocument(tx, { ...completed(sow.corsacDocumentId!, d.email), completedAt: "2026-09-16T08:00:00.000Z" }),
    );
    await evaluate();

    expect(await evaluateJobs(d.dealId)).toHaveLength(1);
    const proposals = await db.select().from(schema.stageProposals).where(eq(schema.stageProposals.dealId, d.dealId));
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ resolution: "confirmed" });
    const toPulse = await db.select().from(schema.jobOutbox).where(like(schema.jobOutbox.idempotencyKey, `pulse-won:${d.dealId}:%`));
    expect(toPulse).toHaveLength(1);
    expect(toPulse[0]!.payload).toMatchObject({ eventType: "opportunity.signed", data: { signedAt: SIGNED_AT } });
    expect((await dealRow(d.dealId)).sowSignedAt).toEqual(new Date(SIGNED_AT));
  });
});
