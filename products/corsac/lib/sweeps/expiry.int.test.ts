import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, sql as dsql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import {
  acceptConsent,
  completeCeremony,
  insertField,
  loadCeremony,
  recordViewed,
} from "@/lib/ceremony/actions";
import { db } from "@/lib/db/client";
import { documents, jobOutbox, users, webhooks } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient, type RecipientRow } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { newId } from "@/lib/ids";
import { createWebhook, type LookupFn } from "@/lib/webhooks/service";
import { expireDueDocuments } from "./expiry";

/**
 * The expiry sweep against real documents driven through the real send and
 * ceremony services. The `expired` audit event is the durable transition
 * marker (no timestamp column), so the assertions pin: exactly one event,
 * the decline/void-shaped terminal fan-out (seal + anchor jobs, webhook),
 * notices to the owner and every invited unfinished signer, and idempotent
 * re-runs.
 */

const meta = { ip: "203.0.113.5", userAgent: "vitest" };

/** 1×1 red PNG — insertField stores signature images for real. */
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const publicLookup: LookupFn = async () => [{ address: "203.0.113.10", family: 4 }];

const ownerIds: string[] = [];
// Webhooks are instance-global and the auth suite bootstraps against an
// EMPTY users table — leave both as found.
afterAll(async () => {
  await db.delete(webhooks);
  for (const id of ownerIds) {
    await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, id));
    await db.delete(users).where(eq(users.id, id));
  }
});

async function makeOwner(): Promise<{ id: string; email: string }> {
  const id = newId("usr");
  const email = `owner-${id}@x.com`;
  await db.insert(users).values({ id, email, name: "Olive Owner", passwordHash: "x" });
  ownerIds.push(id);
  return { id, email };
}

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function makeDoc(opts: { ownerId?: string | null } = {}): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: opts.ownerId ?? null,
    title: "Expiry Sweep NDA",
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  return id;
}

let fieldSlot = 0;
async function makeField(docId: string, recipientId: string) {
  const y = 0.05 + 0.06 * (fieldSlot++ % 15);
  return addField(db, docId, {
    recipientId, type: "signature", page: 1, x: 0.1, y, w: 0.25, h: 0.05, required: true,
  });
}

async function addSigner(docId: string, name: string, email: string): Promise<RecipientRow> {
  return addRecipient(db, docId, { name, email, role: "signer" });
}

/** Full real ceremony for one signer: view, consent, sign, complete. */
async function signThrough(r: RecipientRow, fieldId: string): Promise<void> {
  const token = r.signingToken!;
  await loadCeremony(db, token);
  await recordViewed(db, token, meta);
  await acceptConsent(db, token, meta);
  await insertField(db, token, { fieldId, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
  await completeCeremony(db, token, meta);
}

async function pushPastExpiry(docId: string): Promise<void> {
  await db
    .update(documents)
    .set({ expiresAt: new Date(Date.now() - 3600e3) })
    .where(eq(documents.id, docId));
}

async function jobsFor(docId: string, kind: string) {
  return db
    .select()
    .from(jobOutbox)
    .where(dsql`${jobOutbox.kind} = ${kind} and ${jobOutbox.payload}->>'documentId' = ${docId}`);
}

async function expiryNotices(docId: string) {
  return (await jobsFor(docId, "email.send")).filter((j) => j.payload.emailType === "expiry_notice");
}

async function expiredEvents(docId: string) {
  return (await listEvents(db, docId)).filter((e) => e.type === "expired");
}

describe("expireDueDocuments", () => {
  it("1. a due pending doc expires: one event, seal+anchor jobs, webhook, notices to owner and unfinished invited signers", async () => {
    const hook = await createWebhook(
      db,
      { url: "https://hooks.example/expiry", events: ["document.expired"] },
      publicLookup,
    );
    const owner = await makeOwner();
    const docId = await makeDoc({ ownerId: owner.id });
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    const bob = await addSigner(docId, "Bob", "bob@x.com");
    const adaSig = await makeField(docId, ada.id);
    await makeField(docId, bob.id);
    await addRecipient(db, docId, { name: "Cee Copy", email: "cee@x.com", role: "cc" });
    await sendDocument(db, docId);
    await signThrough(ada, adaSig.id); // Ada finished; Bob still open — doc stays pending
    await pushPastExpiry(docId);

    expect(await expireDueDocuments(db)).toBe(1);

    // Exactly one `expired` event — the durable "we processed this" marker.
    const events = await expiredEvents(docId);
    expect(events).toHaveLength(1);
    expect(events[0].payload).toEqual({});

    // The standard terminal fan-out, keyed exactly like decline/void.
    const seals = await jobsFor(docId, "seal.terminal");
    expect(seals).toHaveLength(1);
    expect(seals[0].payload).toEqual({ documentId: docId });
    expect(seals[0].idempotencyKey).toBe(`seal:${docId}`);
    const anchors = await jobsFor(docId, "chain.anchor");
    expect(anchors).toHaveLength(1);
    expect(anchors[0].payload).toEqual({
      documentId: docId,
      seq: events[0].seq,
      headHash: events[0].eventHash,
    });
    expect(anchors[0].idempotencyKey).toBe(`anchor:${docId}:${events[0].seq}`);
    expect(anchors[0].maxAttempts).toBe(11); // §6 TSA-outage parity with seal.timestamp

    // The subscribed webhook hears document.expired.
    const deliveries = (
      await db.select().from(jobOutbox).where(eq(jobOutbox.kind, "webhook.deliver"))
    ).filter((j) => j.payload.webhookId === hook.id);
    expect(deliveries).toHaveLength(1);
    const wp = deliveries[0].payload.payload as Record<string, unknown>;
    expect(wp.event).toBe("document.expired");
    expect(wp.documentId).toBe(docId);

    // Notices: the owner AND Bob (invited, unfinished). Ada finished her
    // part; Cee is a CC — neither hears about the expiry.
    const notices = await expiryNotices(docId);
    expect(notices.map((j) => j.payload.to).sort()).toEqual(["bob@x.com", owner.email].sort());
    for (const n of notices) expect(String(n.payload.subject)).toContain("Expired");
    const bobNotice = notices.find((n) => n.payload.to === "bob@x.com")!;
    expect(bobNotice.payload.recipientId).toBe(bob.id);
  });

  it("2. a second run is a no-op: 0 expired, no duplicate events or jobs", async () => {
    const docId = await makeDoc();
    const ada = await addSigner(docId, "Ada", `ada-${docId}@x.com`);
    await makeField(docId, ada.id);
    await sendDocument(db, docId);
    await pushPastExpiry(docId);

    expect(await expireDueDocuments(db)).toBe(1);
    expect(await expireDueDocuments(db)).toBe(0);

    expect(await expiredEvents(docId)).toHaveLength(1);
    expect(await jobsFor(docId, "seal.terminal")).toHaveLength(1);
    expect(await jobsFor(docId, "chain.anchor")).toHaveLength(1);
    expect(await expiryNotices(docId)).toHaveLength(1); // ownerless — the signer's notice only
  });

  it("3. a draft with a past expiresAt is untouched (deriveStatus needs sentAt)", async () => {
    const docId = await makeDoc();
    await pushPastExpiry(docId); // never sent

    expect(await expireDueDocuments(db)).toBe(0);

    expect(await expiredEvents(docId)).toHaveLength(0);
    expect(await jobsFor(docId, "seal.terminal")).toHaveLength(0);
    expect(await expiryNotices(docId)).toHaveLength(0);
  });

  it("4. a completed doc with a past expiresAt is untouched (§4 precedence)", async () => {
    const docId = await makeDoc();
    const ada = await addSigner(docId, "Ada", `ada-${docId}@x.com`);
    const sig = await makeField(docId, ada.id);
    await sendDocument(db, docId);
    await signThrough(ada, sig.id); // last signer → completedAt set
    await pushPastExpiry(docId);

    expect(await expireDueDocuments(db)).toBe(0);

    expect(await expiredEvents(docId)).toHaveLength(0);
    expect(await expiryNotices(docId)).toHaveLength(0);
    // Only the completion transition's seal job — the sweep added nothing.
    expect(await jobsFor(docId, "seal.terminal")).toHaveLength(1);
  });
});
