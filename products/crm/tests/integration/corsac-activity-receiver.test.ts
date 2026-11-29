import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, sql as dsql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { buildDocumentCompleted } from "@codefox/shared/contracts/events.ts";
import { newId } from "@/common/ids";

/**
 * Play 15, V-2: the second Corsac receiver, through its real route.
 *
 * Both secrets are named before anything reads `env()`, which caches. They are
 * different on purpose — the two receivers are two trust relationships, and a
 * body signed for one must never authenticate on the other.
 */
const ACTIVITY_SECRET = "whsec_activityIntegrationSecret0123456789";
const PAIR_SECRET = "pair-secret-integration-0123456789";
process.env.CORSAC_ACTIVITY_WEBHOOK_SECRET = ACTIVITY_SECRET;
process.env.CORSAC_WEBHOOK_SECRET = PAIR_SECRET;
// A signature asks Corsac whether we still owe ours (FNC-116); `fetch` is stubbed
// per test. And these are our own sign-in domains.
process.env.CORSAC_API_KEY = "csk_integration_do_not_leak";
process.env.CORSAC_ORIGIN = "https://sign.test.invalid";
process.env.ALLOWED_EMAIL_DOMAINS = "codefox.test";

/** Exactly how Corsac's `webhook.deliver` signs: hex HMAC-SHA256 of the raw body, whole secret as key. */
function corsacSign(body: string, secret: string): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function viewBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event: "recipient.viewed",
    timestamp: new Date().toISOString(),
    documentId: `doc_${newId("t")}`,
    title: "Mutual NDA — Acme",
    recipientId: `rcp_${newId("t")}`,
    name: "Matthew Adams",
    email: "matthew@acme.co.za",
    ...over,
  };
}

function request(url: string, body: string, headers: Record<string, string>): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    body,
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9", ...headers },
  });
}

describe("POST /api/webhooks/corsac/activity", () => {
  let db: typeof import("@/db/client").db;
  let sql: typeof import("@/db/client").sql;
  let schema: typeof import("@/db/schema");
  let activityPOST: typeof import("@/app/api/webhooks/corsac/activity/route").POST;
  let completedPOST: typeof import("@/app/api/webhooks/corsac/route").POST;
  let processDelivery: typeof import("@/modules/capture/service").processDelivery;

  function post(payload: Record<string, unknown>, secret = ACTIVITY_SECRET, header = "x-corsac-signature") {
    const raw = JSON.stringify(payload);
    return activityPOST(
      request("http://localhost/api/webhooks/corsac/activity", raw, {
        [header]: corsacSign(raw, secret),
        "x-corsac-event": String(payload.event),
        "x-corsac-delivery": newId("dlv"),
      }),
    );
  }

  async function deliveriesFor(key: string) {
    return db
      .select()
      .from(schema.webhookDeliveries)
      .where(
        and(eq(schema.webhookDeliveries.source, "corsac_activity"), eq(schema.webhookDeliveries.idempotencyKey, key)),
      );
  }

  beforeAll(async () => {
    ({ db, sql } = await import("@/db/client"));
    schema = await import("@/db/schema");
    ({ POST: activityPOST } = await import("@/app/api/webhooks/corsac/activity/route"));
    ({ POST: completedPOST } = await import("@/app/api/webhooks/corsac/route"));
    ({ processDelivery } = await import("@/modules/capture/service"));
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  it("stores a real view once, acknowledges, and leaves the work to the outbox", async () => {
    const body = viewBody();
    const res = await post(body);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: true, replay: false });

    const key = `corsac-view:${body.documentId}:${body.recipientId}`;
    const rows = await deliveriesFor(key);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("pending");

    // Deferred, not done inline: a slow Fennec must never become a failed
    // Corsac delivery. The job is queued; nothing has been matched yet.
    const jobs = await db
      .select()
      .from(schema.jobOutbox)
      .where(eq(schema.jobOutbox.idempotencyKey, `webhook-process:${rows[0]!.id}`));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.kind).toBe("webhook.process");
  });

  it("creates nothing twice when the retry ladder redelivers", async () => {
    const body = viewBody();
    expect((await post(body)).status).toBe(202);
    const again = await post(body);
    expect(again.status).toBe(202);
    expect(await again.json()).toEqual({ accepted: true, replay: true });
    expect(await deliveriesFor(`corsac-view:${body.documentId}:${body.recipientId}`)).toHaveLength(1);
  });

  it("treats a second view of the same document by the same person as the same event", async () => {
    // Corsac sends one view per recipient, ever. A body claiming a second one is
    // a replay with the timestamp edited, and must not become a second anything.
    const body = viewBody();
    await post(body);
    const later = await post({ ...body, timestamp: new Date(Date.now() + 3_600_000).toISOString() });
    expect(await later.json()).toEqual({ accepted: true, replay: true });
  });

  it("refuses a body signed with the wrong secret, and says nothing about why", async () => {
    const body = viewBody();
    const res = await post(body, "whsec_notTheSecretCorsacIssuedUs0000000");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "invalid signature" });
    expect(await deliveriesFor(`corsac-view:${body.documentId}:${body.recipientId}`)).toHaveLength(0);
  });

  it("refuses the pair secret: the suite rail's credential is not this endpoint's", async () => {
    const res = await post(viewBody(), PAIR_SECRET);
    expect(res.status).toBe(401);
  });

  it("refuses a signature in the suite rail's header", async () => {
    const res = await post(viewBody(), ACTIVITY_SECRET, "x-codefox-signature");
    expect(res.status).toBe(401);
  });

  it("refuses a view with no recipient as an invalid payload", async () => {
    const res = await post(viewBody({ recipientId: undefined }));
    expect(res.status).toBe(400);
  });

  it("stores a test document's view, then drops it without a timeline line", async () => {
    const body = viewBody({ test_mode: true });
    await post(body);
    const [row] = await deliveriesFor(`corsac-view:${body.documentId}:${body.recipientId}`);
    await db.transaction((tx) => processDelivery(tx, row!.id));
    const [after] = await deliveriesFor(`corsac-view:${body.documentId}:${body.recipientId}`);
    expect(after).toMatchObject({ status: "skipped", error: "test document" });
    const lines = await db
      .select()
      .from(schema.activities)
      .where(dsql`${schema.activities.payload}->>'corsacDocumentId' = ${body.documentId as string}`);
    expect(lines).toHaveLength(0);
  });

  it("never re-decides a skipped delivery — a re-drive leaves it exactly as it was", async () => {
    const body = viewBody({ test_mode: true });
    await post(body);
    const key = `corsac-view:${body.documentId}:${body.recipientId}`;
    const [row] = await deliveriesFor(key);
    await db.transaction((tx) => processDelivery(tx, row!.id));
    const [first] = await deliveriesFor(key);
    // An operator's re-drive runs the processor again; a skip is final.
    await db.transaction((tx) => processDelivery(tx, row!.id));
    const [second] = await deliveriesFor(key);
    expect(second).toMatchObject({ status: "skipped", processedAt: first!.processedAt });
  });

  it("accepts an event it does not act on, and skips it rather than making Corsac retry", async () => {
    // A document event, so no recipient: Corsac's own shape for `document.sent`.
    const body = viewBody({ event: "document.sent", recipientId: undefined, name: undefined, email: undefined });
    const res = await post(body);
    expect(res.status).toBe(202);
    const key = `corsac-document.sent:${body.documentId}:document`;
    const [row] = await deliveriesFor(key);
    await db.transaction((tx) => processDelivery(tx, row!.id));
    const [after] = await deliveriesFor(key);
    expect(after).toMatchObject({ status: "skipped", error: "not a view or a signature (document.sent)" });
  });

  /**
   * FNC-116 (Bastian, Q4): the client signing before we have
   * countersigned is worth a line on the deal. `recipient.signed` arrives on this
   * same endpoint, through the same gates as a view — but it is not a view, and
   * it never rings anybody.
   */
  describe("a signature", () => {
    const SIGNED_AT = "2026-09-28T14:05:00.000Z";
    let ownerId: string;
    let adminId: string;
    let pipelineId: string;
    let stageId: string;
    let listDocumentViews: typeof import("@/modules/document-views/read").listDocumentViews;
    let setSetting: typeof import("@/modules/settings/registry").setSetting;

    /** A buyer on an open deal. */
    async function buyerOnDeal() {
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
      return { email, contactId, dealId, documentId: `doc_${newId("t")}`, recipientId: `rcp_${newId("t")}` };
    }

    /** …and the NDA Fennec drew for that deal, sent and waiting in Corsac. */
    async function ndaOnDeal() {
      const b = await buyerOnDeal();
      const paperId = newId("ppr");
      await db.insert(schema.dealPapers).values({
        id: paperId,
        dealId: b.dealId,
        kind: "nda",
        status: "sent",
        corsacDocumentId: b.documentId,
        counterpartyRecipientId: b.recipientId,
        contactId: b.contactId,
      });
      return { ...b, paperId };
    }

    const signer = (id: string, name: string, email: string, completedAt: string | null) => ({
      id,
      name,
      email,
      role: "signer",
      roleName: null,
      orderIndex: null,
      completedAt,
    });
    const ellis = (completedAt: string | null) => signer("rcp_ours", "Ellis Carver", "ellis@codefox.test", completedAt);

    /** Corsac's live copy of the document, as `getDocument` reads it. Returns the paths Fennec asked for. */
    function corsacSays(documentId: string, status: string, recipients: unknown[]): string[] {
      const asked: string[] = [];
      vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        asked.push(url.pathname);
        if (url.pathname !== `/api/v1/documents/${documentId}`) return new Response(null, { status: 404 });
        return Response.json({
          id: documentId,
          kind: "document",
          title: "Mutual NDA — Acme",
          status,
          sentAt: "2026-09-28T09:00:00.000Z",
          completedAt: status === "completed" ? SIGNED_AT : null,
          recipients,
          fields: [],
        });
      });
      return asked;
    }

    function signedBody(b: { email: string; documentId: string; recipientId: string }, over: Record<string, unknown> = {}) {
      return viewBody({
        event: "recipient.signed",
        timestamp: SIGNED_AT,
        documentId: b.documentId,
        recipientId: b.recipientId,
        email: b.email,
        ...over,
      });
    }

    /** The whole path: Corsac's delivery through the route, then the worker. */
    async function deliver(body: Record<string, unknown>) {
      expect((await post(body)).status).toBe(202);
      const key =
        body.event === "recipient.viewed"
          ? `corsac-view:${body.documentId}:${body.recipientId}`
          : `corsac-${body.event}:${body.documentId}:${body.recipientId}`;
      const [row] = await deliveriesFor(key);
      await db.transaction((tx) => processDelivery(tx, row!.id));
      return (await deliveriesFor(key))[0]!;
    }

    const linesFor = (documentId: string) =>
      db
        .select()
        .from(schema.activities)
        .where(dsql`${schema.activities.payload}->>'corsacDocumentId' = ${documentId}`);

    const pushJobsFor = (activityId: string) =>
      db
        .select()
        .from(schema.jobOutbox)
        .where(
          and(
            eq(schema.jobOutbox.kind, "corsac.view_push"),
            dsql`${schema.jobOutbox.payload}->>'activityId' = ${activityId}`,
          ),
        );

    beforeAll(async () => {
      ({ listDocumentViews } = await import("@/modules/document-views/read"));
      ({ setSetting } = await import("@/modules/settings/registry"));
      ownerId = newId("usr");
      adminId = newId("usr");
      await db.insert(schema.users).values([
        { id: ownerId, email: `${ownerId}@codefox.test`, name: "Hugo", role: "member" },
        { id: adminId, email: `${adminId}@codefox.test`, name: "Admin", role: "admin" },
      ]);
      const brandId = newId("br");
      pipelineId = newId("pip");
      stageId = newId("stg");
      await db.insert(schema.brands).values({ id: brandId, slug: brandId, name: "Signature Brand" });
      await db.insert(schema.pipelines).values({ id: pipelineId, brandId, slug: pipelineId, name: "Signature" });
      await db.insert(schema.pipelineStages).values({ id: stageId, pipelineId, name: "Qualified", slug: "qualified", position: 0 });
      // The pop-ups ON, so a signature that queued one could not hide behind the
      // switch being off.
      await db.transaction((tx) => setSetting(tx, "corsac_view_push", true, adminId));
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    afterAll(async () => {
      await db.transaction((tx) => setSetting(tx, "corsac_view_push", false, adminId));
    });

    it("the client signing Fennec's NDA before us: one line on its deal, saying so, and nothing rings — however often it arrives", async () => {
      const nda = await ndaOnDeal();
      corsacSays(nda.documentId, "pending", [signer(nda.recipientId, "Matthew Adams", nda.email, SIGNED_AT), ellis(null)]);
      const body = signedBody(nda);
      expect(await deliver(body)).toMatchObject({ status: "processed" });
      // Corsac's retry ladder delivering it again is a replay and nothing more.
      expect(await (await post(body)).json()).toEqual({ accepted: true, replay: true });

      const lines = await linesFor(nda.documentId);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        kind: "system",
        subjectType: "deal",
        subjectId: nda.dealId,
        dealId: nda.dealId,
        contactId: nda.contactId,
        title: "Matthew Adams signed Mutual NDA — Acme. Waiting for our countersignature.",
        participants: ["Matthew Adams"],
        actorUserId: null,
      });
      expect(lines[0]!.occurredAt.toISOString()).toBe(SIGNED_AT);
      // Exactly this: no `push` decision was ever written on it.
      expect(lines[0]!.payload).toEqual({
        source: "corsac",
        event: "recipient.signed",
        corsacDocumentId: nda.documentId,
        corsacRecipientId: nda.recipientId,
        documentTitle: "Mutual NDA — Acme",
        paperId: nda.paperId,
        paperKind: "nda",
      });
      expect(await pushJobsFor(lines[0]!.id)).toHaveLength(0);
    });

    it("is not a view: list_document_views still sees only the opening, and only the opening queued a pop-up", async () => {
      const nda = await ndaOnDeal();
      corsacSays(nda.documentId, "pending", [signer(nda.recipientId, "Matthew Adams", nda.email, SIGNED_AT), ellis(null)]);
      await deliver(viewBody({ documentId: nda.documentId, recipientId: nda.recipientId, email: nda.email }));
      await deliver(signedBody(nda, { timestamp: new Date().toISOString() }));

      const lines = await linesFor(nda.documentId);
      expect(lines).toHaveLength(2);
      const on = (event: string) => lines.find((l) => (l.payload as { event?: string }).event === event)!;
      const opened = on("recipient.viewed");
      const signed = on("recipient.signed");

      const views = await listDocumentViews(db, { dealId: nda.dealId });
      expect(views.map((v) => v.activityId)).toEqual([opened.id]);
      expect(views[0]!.title).toBe("Matthew Adams opened Mutual NDA — Acme");
      expect(await pushJobsFor(opened.id)).toHaveLength(1);
      expect(await pushJobsFor(signed.id)).toHaveLength(0);
    });

    it("says nothing about us when we signed first — by the time Fennec asks, Corsac has completed it", async () => {
      // Corsac sends the LAST signer's event before `document.completed`, so the
      // event alone looks exactly like the case above.
      const nda = await ndaOnDeal();
      corsacSays(nda.documentId, "completed", [
        signer(nda.recipientId, "Matthew Adams", nda.email, SIGNED_AT),
        ellis("2026-09-28T10:00:00.000Z"),
      ]);
      await deliver(signedBody(nda));
      const [line] = await linesFor(nda.documentId);
      expect(line!.title).toBe("Matthew Adams signed Mutual NDA — Acme");
    });

    it("owes nothing on a document voided since — ours is unsigned, but nobody is waiting for it", async () => {
      const nda = await ndaOnDeal();
      corsacSays(nda.documentId, "voided", [signer(nda.recipientId, "Matthew Adams", nda.email, SIGNED_AT), ellis(null)]);
      await deliver(signedBody(nda));
      const [line] = await linesFor(nda.documentId);
      expect(line!.title).toBe("Matthew Adams signed Mutual NDA — Acme");
    });

    it("counts only our signers: a colleague on copy is not a countersignature we owe", async () => {
      // Still pending, because their second signer has not signed — not us.
      const nda = await ndaOnDeal();
      corsacSays(nda.documentId, "pending", [
        signer(nda.recipientId, "Matthew Adams", nda.email, SIGNED_AT),
        signer("rcp_cfo", "Thabo Nkosi", "thabo@acme.test", null),
        ellis("2026-09-28T10:00:00.000Z"),
        { id: "rcp_cc", name: "Finance", email: "finance@codefox.test", role: "cc", roleName: null, orderIndex: null },
      ]);
      await deliver(signedBody(nda));
      const [line] = await linesFor(nda.documentId);
      expect(line!.title).toBe("Matthew Adams signed Mutual NDA — Acme");
    });

    it("still writes the line when Corsac does not answer — just without the claim", async () => {
      const nda = await ndaOnDeal();
      vi.stubGlobal("fetch", async () => {
        throw new TypeError("fetch failed");
      });
      expect(await deliver(signedBody(nda))).toMatchObject({ status: "processed" });
      const [line] = await linesFor(nda.documentId);
      expect(line).toMatchObject({ dealId: nda.dealId, title: "Matthew Adams signed Mutual NDA — Acme" });
    });

    it("never asks about a document made by hand — the line lands on their open deal with no suffix", async () => {
      const buyer = await buyerOnDeal();
      const asked = corsacSays(buyer.documentId, "pending", [
        signer(buyer.recipientId, "Matthew Adams", buyer.email, SIGNED_AT),
        ellis(null),
      ]);
      await deliver(signedBody(buyer));
      const [line] = await linesFor(buyer.documentId);
      expect(line).toMatchObject({ dealId: buyer.dealId, title: "Matthew Adams signed Mutual NDA — Acme" });
      expect(line!.payload).toMatchObject({ paperId: null, paperKind: null });
      expect(asked).toEqual([]);
    });

    it("our own signature is not news: a colleague signing is skipped, with the reason", async () => {
      const nda = await ndaOnDeal();
      const delivery = await deliver(
        signedBody(nda, { recipientId: `rcp_${newId("t")}`, email: "ellis@codefox.test", name: "Ellis Carver" }),
      );
      expect(delivery).toMatchObject({ status: "skipped", error: "a colleague signed it" });
      expect(await linesFor(nda.documentId)).toHaveLength(0);
    });

    it("a test document's signature is stored and dropped, with no line", async () => {
      const nda = await ndaOnDeal();
      const delivery = await deliver(signedBody(nda, { test_mode: true }));
      expect(delivery).toMatchObject({ status: "skipped", error: "test document" });
      expect(await linesFor(nda.documentId)).toHaveLength(0);
    });
  });

  describe("the suite rail's receiver is unchanged", () => {
    function completed(documentId: string) {
      return buildDocumentCompleted({
        orgId: "org_codefox_ai",
        documentId,
        title: "Mutual NDA — Acme",
        sourceUrl: null,
        signers: [{ email: "matthew@acme.co.za", name: "Matthew Adams", signedAt: new Date().toISOString() }],
        completedAt: new Date().toISOString(),
        emittedAt: new Date().toISOString(),
      });
    }

    it("still takes document.completed on the pair secret, keyed on the document", async () => {
      const documentId = `doc_${newId("t")}`;
      const raw = JSON.stringify(completed(documentId));
      const res = await completedPOST(
        request("http://localhost/api/webhooks/corsac", raw, { "x-codefox-signature": corsacSign(raw, PAIR_SECRET) }),
      );
      expect(res.status).toBe(202);
      const rows = await db
        .select()
        .from(schema.webhookDeliveries)
        .where(
          and(eq(schema.webhookDeliveries.source, "corsac"), eq(schema.webhookDeliveries.idempotencyKey, `corsac:${documentId}`)),
        );
      expect(rows).toHaveLength(1);
    });

    it("refuses the activity secret: the two credentials do not cross", async () => {
      const raw = JSON.stringify(completed(`doc_${newId("t")}`));
      const res = await completedPOST(
        request("http://localhost/api/webhooks/corsac", raw, { "x-codefox-signature": corsacSign(raw, ACTIVITY_SECRET) }),
      );
      expect(res.status).toBe(401);
    });
  });
});
