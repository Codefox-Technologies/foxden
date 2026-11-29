import { PDFDocument } from "@cantoo/pdf-lib";
import { asc, eq, sql as dsql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import {
  acceptConsent,
  completeCeremony,
  insertField,
  loadCeremony,
  recordViewed,
} from "@/lib/ceremony/actions";
import { db } from "@/lib/db/client";
import {
  accessLog,
  apiIdempotency,
  artifactRevisions,
  auditEvents,
  documents,
  emailBounces,
  fields,
  jobOutbox,
  recipients,
  webhookDeliveries,
  webhooks,
} from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import { ERASED, eraseRecipient, planErasure } from "./erase-recipient";

/**
 * GDPR Art. 17 erasure (runbook §7) against a real ceremony driven through
 * the real services. The two halves are tested as one: what goes, and — the
 * half that is easy to get wrong and impossible to undo — what must survive.
 */

const meta = { ip: "203.0.113.9", userAgent: "vitest" };
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

// Unique per run: `recipients` and `documents` are shared with every other
// suite and cannot be truncated (restrict FKs from the evidence tables), so a
// fixed address would match rows this suite did not create.
const RUN = Date.now();
const SUBJECT = `Erasable.Person+${RUN}@example.com`;
const BYSTANDER = `bystander+${RUN}@example.com`;
const PREBROKEN = `broken+${RUN}@example.com`;

let docId: string;
let subjectRecipientId: string;
let bystanderRecipientId: string;
let eventsBefore: { seq: number; eventHash: string; canonicalBytes: Buffer }[];
let fieldsBefore: { id: string; value: string | null; signatureImageKey: string | null }[];

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

beforeAll(async () => {
  // Absolute counts below need these tables to hold only this suite's rows.
  // Files run sequentially (vitest.integration.config.ts), and every suite
  // that uses them seeds its own — the same contract healthz's suite relies on.
  await db.delete(jobOutbox);
  await db.delete(apiIdempotency);
  await db.delete(webhookDeliveries);
  await db.delete(webhooks);
  await db.delete(emailBounces);

  const created = await createDocument(db, {
    ownerId: null,
    title: "Erasure NDA",
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  docId = created.id;

  // Mixed case on purpose: addresses are stored as the sender typed them and
  // a request naming the same mailbox in another case is the same request.
  const subject = await addRecipient(db, docId, {
    name: "Erasable Person",
    email: SUBJECT,
    role: "signer",
  });
  subjectRecipientId = subject.id;
  const bystander = await addRecipient(db, docId, {
    name: "Bystander",
    email: BYSTANDER,
    role: "signer",
  });
  bystanderRecipientId = bystander.id;

  const subjectField = await addField(db, docId, {
    recipientId: subject.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.25, h: 0.05, required: true,
  });
  await addField(db, docId, {
    recipientId: bystander.id, type: "signature", page: 1, x: 0.1, y: 0.3, w: 0.25, h: 0.05, required: true,
  });
  await sendDocument(db, docId);

  // A real ceremony for the subject — this is what writes audit events whose
  // canonical_bytes carry the actor's name and address.
  const token = subject.signingToken!;
  await loadCeremony(db, token);
  await recordViewed(db, token, meta);
  await acceptConsent(db, token, meta);
  await insertField(db, token, { fieldId: subjectField.id, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
  await completeCeremony(db, token, meta);

  // The four tables §7's own severable/retained table omits, each seeded with
  // a row that genuinely carries the address, plus a control that does not.
  await db.insert(accessLog).values([
    { id: newId("acc"), documentId: docId, type: "verified", ip: "198.51.100.7", userAgent: "curl/8" },
  ]);
  await db.insert(jobOutbox).values([
    { id: newId("job"), kind: "email.send", payload: { to: SUBJECT, html: "<a>sign here</a>" } },
    { id: newId("job"), kind: "email.send", payload: { to: BYSTANDER } },
    // Nested one level down, the webhook.deliver envelope shape.
    { id: newId("job"), kind: "webhook.deliver", payload: { payload: { email: SUBJECT } } },
    // Mid-flight: must survive untouched and be reported.
    {
      id: newId("job"), kind: "email.send", status: "running",
      payload: { to: SUBJECT, note: "in flight" },
    },
  ]);
  await db.insert(apiIdempotency).values([
    { key: newId("prt"), requestSha256: "x", status: 200, body: { recipients: [{ email: SUBJECT }] } },
    { key: newId("prt"), requestSha256: "y", status: 200, body: { recipients: [{ email: BYSTANDER }] } },
  ]);
  const hookId = newId("wbh");
  await db.insert(webhooks).values({ id: hookId, url: "https://x.test/h", secret: "s", events: ["*"] });
  await db.insert(webhookDeliveries).values({
    id: newId("dlv"), webhookId: hookId, event: "recipient.completed",
    payload: { email: SUBJECT }, attempt: 1, statusCode: 200,
  });
  await db.insert(emailBounces).values([
    { email: SUBJECT.toLowerCase(), bounceType: "hard" },
    { email: BYSTANDER, bounceType: "hard" },
  ]);

  eventsBefore = await db
    .select({ seq: auditEvents.seq, eventHash: auditEvents.eventHash, canonicalBytes: auditEvents.canonicalBytes })
    .from(auditEvents)
    .where(eq(auditEvents.documentId, docId))
    .orderBy(asc(auditEvents.seq));
  fieldsBefore = await db
    .select({ id: fields.id, value: fields.value, signatureImageKey: fields.signatureImageKey })
    .from(fields)
    .where(eq(fields.documentId, docId))
    .orderBy(asc(fields.id));
});

describe("planErasure", () => {
  it("reports the scope without changing anything", async () => {
    const scope = await planErasure(db, SUBJECT);
    expect(scope.recipientRows).toBe(1);
    expect(scope.documentIds).toEqual([docId]);
    // Two top-level, the nested webhook envelope, and the running one — the
    // plan reports everything that carries the address, including the row the
    // erasure will deliberately leave alone.
    expect(scope.jobRows).toBe(4);
    const [row] = await db
      .select({ email: recipients.email })
      .from(recipients)
      .where(eq(recipients.id, subjectRecipientId));
    expect(row!.email).toBe(SUBJECT);
  });

  it("matches case-insensitively", async () => {
    expect((await planErasure(db, SUBJECT.toUpperCase())).recipientRows).toBe(1);
  });
});

describe("eraseRecipient", () => {
  let result: Awaited<ReturnType<typeof eraseRecipient>>;

  beforeAll(async () => {
    result = await eraseRecipient(db, SUBJECT.toUpperCase());
  });

  it("overwrites the severable recipient fields with [erased], never NULL", async () => {
    const [row] = await db
      .select()
      .from(recipients)
      .where(eq(recipients.id, subjectRecipientId));
    expect(row!.name).toBe(ERASED);
    expect(row!.email).toBe(ERASED);
    expect(row!.declineReason).toBe(ERASED);
    // A blank would be indistinguishable from "this ceremony had no
    // recipient", which is a different fact about the document.
    expect(row!.name).not.toBeNull();
  });

  it("leaves the other party on the same document untouched", async () => {
    const [row] = await db
      .select()
      .from(recipients)
      .where(eq(recipients.id, bystanderRecipientId));
    expect(row!.email).toBe(BYSTANDER);
    expect(row!.name).toBe("Bystander");
  });

  it("erases access_log ip/user_agent on the affected documents", async () => {
    const rows = await db.select().from(accessLog).where(eq(accessLog.documentId, docId));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.ip).toBe(ERASED);
      expect(r.userAgent).toBe(ERASED);
    }
  });

  it("clears the four tables §7 omitted, and only the rows carrying the address", async () => {
    const jobs = await db.select().from(jobOutbox);
    const carrying = jobs.filter((j) => JSON.stringify(j.payload).toLowerCase().includes(SUBJECT.toLowerCase()));
    // Only the RUNNING one survives — see below.
    expect(carrying).toHaveLength(1);
    expect(carrying[0]!.status).toBe("running");
    expect(jobs.some((j) => JSON.stringify(j.payload).includes(BYSTANDER))).toBe(true);

    const idem = await db.select().from(apiIdempotency);
    expect(idem.some((r) => JSON.stringify(r.body).includes(SUBJECT))).toBe(false);
    expect(idem.some((r) => JSON.stringify(r.body).includes(BYSTANDER))).toBe(true);

    const deliveries = await db.select().from(webhookDeliveries);
    // The delivery log survives; only its payload is emptied.
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.statusCode).toBe(200);
    expect(deliveries[0]!.payload).toEqual({ erased: true });

    const bounces = await db.select().from(emailBounces);
    expect(bounces.some((b) => b.email === SUBJECT.toLowerCase())).toBe(false);
    expect(bounces.some((b) => b.email === BYSTANDER)).toBe(true);
  });

  it("never touches a RUNNING outbox row, and reports it", async () => {
    // Deleting a leased row underneath its handler is the corrupt path: the
    // handler's later inserts hit FK errors and its putObject bytes become
    // orphans nothing will ever collect.
    expect(result.runningJobs).toHaveLength(1);
    expect(result.runningJobs[0]!.kind).toBe("email.send");
  });

  it("RETAINS audit_events byte for byte — the chain is not severable", async () => {
    const after = await db
      .select({ seq: auditEvents.seq, eventHash: auditEvents.eventHash, canonicalBytes: auditEvents.canonicalBytes })
      .from(auditEvents)
      .where(eq(auditEvents.documentId, docId))
      .orderBy(asc(auditEvents.seq));
    expect(after).toEqual(eventsBefore);
    // And the actor's identity really is still in there — that is the point
    // of Art. 17(3)(e), not an oversight.
    expect(
      after.some((e) => e.canonicalBytes.toString("utf8").toLowerCase().includes(SUBJECT.toLowerCase())),
    ).toBe(true);
  });

  it("RETAINS fields, including the signature image key", async () => {
    const after = await db
      .select({ id: fields.id, value: fields.value, signatureImageKey: fields.signatureImageKey })
      .from(fields)
      .where(eq(fields.documentId, docId))
      .orderBy(asc(fields.id));
    expect(after).toEqual(fieldsBefore);
    expect(after.some((f) => f.signatureImageKey !== null)).toBe(true);
  });

  it("never sets documents.deleted_at — erasure is not deletion", async () => {
    const [doc] = await db.select().from(documents).where(eq(documents.id, docId));
    expect(doc!.deletedAt).toBeNull();
  });

  it("leaves artifact revisions and their stored objects alone", async () => {
    // Nothing in the erasure path may call deleteObject: sealed bytes are
    // covered by the PKCS#7 signature and altering them invalidates the seal.
    const revs = await db
      .select()
      .from(artifactRevisions)
      .where(eq(artifactRevisions.documentId, docId));
    for (const r of revs) expect(r.fileKey).toBeTruthy();
  });

  it("re-verifies the chain on every affected document (§7 step 6)", async () => {
    expect(result.chains).toHaveLength(1);
    expect(result.chains[0]).toEqual({ documentId: docId, ok: true });
  });

  it("is idempotent — a second run finds nothing and breaks nothing", async () => {
    const again = await eraseRecipient(db, SUBJECT);
    expect(again.scope.recipientRows).toBe(0);
    expect(again.chains).toEqual([]);
    const [doc] = await db.select().from(documents).where(eq(documents.id, docId));
    expect(doc!.deletedAt).toBeNull();
  });
});

describe("chain reporting", () => {
  it("reports a broken chain rather than claiming success", async () => {
    // A document whose chain was ALREADY broken before the request arrived.
    // The script must surface it — "an erasure that broke it is an incident,
    // not a completed request" only means something if a break is detected.
    const created = await createDocument(db, {
      ownerId: null,
      title: "Pre-broken",
      pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
    });
    const r = await addRecipient(db, created.id, {
      name: "Broken", email: PREBROKEN, role: "signer",
    });
    await addField(db, created.id, {
      recipientId: r.id, type: "signature", page: 1, x: 0.1, y: 0.5, w: 0.25, h: 0.05, required: true,
    });
    await sendDocument(db, created.id);
    // Corrupt one event's hash directly — the one thing the erasure itself
    // must never do, done here deliberately to prove detection works.
    await db.execute(
      dsql`update audit_events set event_hash = repeat('0', 64)
           where document_id = ${created.id}
             and seq = (select min(seq) from audit_events where document_id = ${created.id})`,
    );

    const out = await eraseRecipient(db, PREBROKEN);
    expect(out.chains[0]!.ok).toBe(false);
    expect(out.chains[0]!.brokenAtSeq).toBeGreaterThanOrEqual(1);
  });
});
