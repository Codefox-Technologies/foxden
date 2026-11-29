import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { newId } from "@/common/ids";

process.env.ALLOWED_EMAIL_DOMAINS = "codefox.test";

/**
 * Play 15, V-3's extension: the notification's Call button may ring the
 * customer with no further tap, so the rules for that live on the server and
 * are attempted here — including the ones a copied or restored URL would try.
 */
describe("the one call a notification may place", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let recordWebhookDelivery: typeof import("@/modules/capture/service").recordWebhookDelivery;
  let processDelivery: typeof import("@/modules/capture/service").processDelivery;
  let claimDial: typeof import("@/modules/document-views/dial").claimDial;

  let ownerId: string;
  let memberId: string;
  let adminId: string;
  let pipelineId: string;
  let stageId: string;

  async function viewOnDeal(
    opts: { paper?: boolean; phone?: string | null; doNotCall?: boolean; ownerId?: string | null } = {},
  ) {
    const email = `d-${newId("t")}@dial.test`;
    const contactId = newId("cnt");
    const phone = opts.phone === undefined ? `+2782${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}` : opts.phone;
    await db.insert(schema.contacts).values({
      id: contactId,
      firstName: "Matthew",
      lastName: "Adams",
      email,
      normalizedEmail: email,
      phone,
      normalizedPhone: phone,
      doNotCall: opts.doNotCall ?? false,
      source: "outbound",
    });
    const dealId = newId("dl");
    await db.insert(schema.deals).values({
      id: dealId,
      pipelineId,
      stageId,
      contactId,
      ownerId: opts.ownerId === undefined ? ownerId : opts.ownerId,
      title: "Dial deal",
    });
    const documentId = `doc_${newId("t")}`;
    const recipientId = `rcp_${newId("t")}`;
    if (opts.paper) {
      await db.insert(schema.dealPapers).values({
        id: newId("ppr"),
        dealId,
        kind: "nda",
        status: "sent",
        corsacDocumentId: documentId,
        counterpartyRecipientId: recipientId,
        contactId,
      });
    }
    const key = `corsac-view:${documentId}:${recipientId}`;
    await db.transaction((tx) =>
      recordWebhookDelivery(tx, "corsac_activity", key, {
        event: "recipient.viewed",
        timestamp: new Date().toISOString(),
        documentId,
        title: "Mutual NDA — Acme",
        recipientId,
        name: "Matthew Adams",
        email,
      }),
    );
    const [row] = await db
      .select()
      .from(schema.webhookDeliveries)
      .where(and(eq(schema.webhookDeliveries.source, "corsac_activity"), eq(schema.webhookDeliveries.idempotencyKey, key)));
    await db.transaction((tx) => processDelivery(tx, row!.id));
    const [line] = await db.select().from(schema.activities).where(eq(schema.activities.contactId, contactId));
    return { viewId: line!.id, dealId, contactId, documentId };
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ recordWebhookDelivery, processDelivery } = await import("@/modules/capture/service"));
    ({ claimDial } = await import("@/modules/document-views/dial"));
    ownerId = newId("usr");
    memberId = newId("usr");
    adminId = newId("usr");
    await db.insert(schema.users).values([
      { id: ownerId, email: `${ownerId}@codefox.test`, name: "Bastian", role: "member" },
      { id: memberId, email: `${memberId}@codefox.test`, name: "A colleague", role: "member" },
      { id: adminId, email: `${adminId}@codefox.test`, name: "Admin", role: "admin" },
    ]);
    const brandId = newId("br");
    pipelineId = newId("pip");
    stageId = newId("stg");
    await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Dial Brand" });
    await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Dial" });
    await db.insert(schema.pipelineStages).values({ id: stageId, pipelineId, name: "Qualified", slug: "qualified", position: 0 });
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("lets the deal's owner place it once, on the mobile — and never again, from any tab or device", async () => {
    const v = await viewOnDeal();
    expect(await claimDial(db, { viewId: v.viewId, userId: ownerId, role: "member" })).toEqual({
      ok: true,
      contactId: v.contactId,
      field: "phone",
    });
    expect(await claimDial(db, { viewId: v.viewId, userId: ownerId, role: "member" })).toEqual({
      ok: false,
      reason: "already",
    });
  });

  it("does not dial on a colleague's phone because they were forwarded the link", async () => {
    const v = await viewOnDeal();
    expect(await claimDial(db, { viewId: v.viewId, userId: memberId, role: "member" })).toEqual({
      ok: false,
      reason: "not_yours",
    });
    // …and it has not spent the owner's one call.
    expect((await claimDial(db, { viewId: v.viewId, userId: ownerId, role: "member" })).ok).toBe(true);
  });

  it("lets a manager — the alert goes to them on an unowned deal", async () => {
    const v = await viewOnDeal();
    expect((await claimDial(db, { viewId: v.viewId, userId: adminId, role: "admin" })).ok).toBe(true);
  });

  it("lets the person named for unowned deals dial one — and still not anybody else's deal", async () => {
    const { setSetting } = await import("@/modules/settings/registry");
    await db.transaction((tx) => setSetting(tx, "corsac_view_push_unowned", `${memberId}@codefox.test`, adminId));
    try {
      const unowned = await viewOnDeal({ ownerId: null });
      // Somebody else, on the same unowned deal: the pop-up did not go to them.
      expect(await claimDial(db, { viewId: unowned.viewId, userId: ownerId, role: "member" })).toEqual({
        ok: false,
        reason: "not_yours",
      });
      expect((await claimDial(db, { viewId: unowned.viewId, userId: memberId, role: "member" })).ok).toBe(true);

      const owned = await viewOnDeal();
      expect(await claimDial(db, { viewId: owned.viewId, userId: memberId, role: "member" })).toEqual({
        ok: false,
        reason: "not_yours",
      });
    } finally {
      await db.transaction((tx) => setSetting(tx, "corsac_view_push_unowned", "", adminId));
    }
  });

  it("never chases a customer who has signed since the notification went out", async () => {
    const v = await viewOnDeal({ paper: true });
    await db.update(schema.dealPapers).set({ status: "completed" }).where(eq(schema.dealPapers.corsacDocumentId, v.documentId));
    expect(await claimDial(db, { viewId: v.viewId, userId: ownerId, role: "member" })).toEqual({
      ok: false,
      reason: "signed",
    });
  });

  it("refuses a closed deal", async () => {
    const v = await viewOnDeal();
    await db.update(schema.deals).set({ status: "lost" }).where(eq(schema.deals.id, v.dealId));
    expect(await claimDial(db, { viewId: v.viewId, userId: ownerId, role: "member" })).toEqual({
      ok: false,
      reason: "closed",
    });
  });

  it("refuses anything that is not a view — a crafted id dials nobody", async () => {
    expect(await claimDial(db, { viewId: "act_made_up", userId: ownerId, role: "member" })).toEqual({
      ok: false,
      reason: "no_view",
    });
  });

  it("refuses a Do-Not-Call contact, and one with no number", async () => {
    const dnc = await viewOnDeal({ doNotCall: true });
    expect(await claimDial(db, { viewId: dnc.viewId, userId: ownerId, role: "member" })).toEqual({
      ok: false,
      reason: "no_number",
    });
    const none = await viewOnDeal({ phone: null });
    expect((await claimDial(db, { viewId: none.viewId, userId: ownerId, role: "member" })).ok).toBe(false);
  });
});
