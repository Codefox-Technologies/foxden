import { PDFDocument } from "@cantoo/pdf-lib";
import { and, eq, inArray, isNotNull, like, sql as dsql } from "drizzle-orm";
import postgres from "postgres";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as playgroundModule from "@/lib/playground";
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
  artifactRevisions,
  auditEvents,
  chainAnchors,
  documents,
  fields,
  jobOutbox,
  notifications,
  otpCodes,
  recipients,
  signatureHandoffs,
  users,
} from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient, type RecipientRow } from "@/lib/documents/recipients";
import { createDocument, sendDocument, voidDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { newId } from "@/lib/ids";
import { dispatchJob } from "@/lib/jobs/handlers";
import { enqueueJob } from "@/lib/jobs/service";
import { deleteObject, objectExists, putObject } from "@/lib/storage";
import {
  enqueueChainReconcile,
  enqueueReminderSweep,
  enqueueTestmodePurge,
  purgeTestModeDocuments,
  rearmUnsealedSeals,
  reconcileChains,
  registerSweepHandlers,
} from "./housekeeping";

/**
 * The hourly/daily housekeeping ticks (spec §9–§11) against real documents
 * driven through the real send, void, and ceremony services. The handler
 * tests pin the directlink.reap shape: the NEXT window is enqueued BEFORE
 * any body runs, so a failing body never breaks the periodic chain, and
 * the windowed idempotency keys keep re-entry from stacking sweeps.
 */

const meta = { ip: "203.0.113.9", userAgent: "vitest" };

/** A test's own DDL, through the owner in the `corsac_app` run (CORSAC_TEST_OWNER_DATABASE_URL); else the suite's db. */
async function ownerExec(statement: string): Promise<void> {
  const ownerUrl = process.env.CORSAC_TEST_OWNER_DATABASE_URL;
  if (!ownerUrl) {
    await db.execute(dsql.raw(statement));
    return;
  }
  const owner = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    await owner.unsafe(statement);
  } finally {
    await owner.end({ timeout: 5 });
  }
}
const HOUR = 3600e3;
const DAY = 86400e3;

/** 1×1 red PNG — insertField stores signature images for real. */
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function makeDoc(
  opts: { testMode?: boolean; cfg?: Partial<typeof documents.$inferInsert> } = {},
): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: null,
    title: "Housekeeping NDA",
    testMode: opts.testMode,
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  if (opts.cfg) await db.update(documents).set(opts.cfg).where(eq(documents.id, id));
  return id;
}

let fieldSlot = 0;
async function addSigner(
  docId: string,
  name: string,
): Promise<{ r: RecipientRow; fieldId: string }> {
  const r = await addRecipient(db, docId, {
    name,
    email: `${name.toLowerCase()}-${docId}@x.com`,
    role: "signer",
  });
  const y = 0.05 + 0.06 * (fieldSlot++ % 15);
  const f = await addField(db, docId, {
    recipientId: r.id, type: "signature", page: 1, x: 0.1, y, w: 0.25, h: 0.05, required: true,
  });
  return { r, fieldId: f.id };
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

/** Sent then voided through the real services — terminal, seal job enqueued. */
async function voidedDoc(): Promise<string> {
  const docId = await makeDoc();
  await addSigner(docId, "Vic");
  await sendDocument(db, docId);
  await voidDocument(db, docId, { reason: "housekeeping test" });
  return docId;
}

async function sealJobOf(docId: string) {
  const [job] = await db
    .select()
    .from(jobOutbox)
    .where(eq(jobOutbox.idempotencyKey, `seal:${docId}`));
  expect(job).toBeDefined();
  return job;
}

async function deadenSealJob(docId: string): Promise<void> {
  await db
    .update(jobOutbox)
    .set({ status: "dead", attempts: 5, lastError: "rigged dead" })
    .where(eq(jobOutbox.idempotencyKey, `seal:${docId}`));
}

/** Every outbox row referencing a doc — top-level and webhook-nested payload, plus the seal key. */
async function docJobs(docId: string) {
  return db
    .select()
    .from(jobOutbox)
    .where(
      dsql`${jobOutbox.payload}->>'documentId' = ${docId} or ${jobOutbox.payload}->'payload'->>'documentId' = ${docId} or ${jobOutbox.idempotencyKey} = ${`seal:${docId}`}`,
    );
}

const sweepJob = (kind: "reminder.sweep" | "testmode.purge" | "chain.reconcile") => ({
  id: newId("job"), kind, payload: {},
  attempts: 1, maxAttempts: 5, lockedBy: "t", leaseGeneration: 1, leaseExpiresAt: new Date(),
});

/** Boundary-tolerant next-window keys captured around a dispatch. */
const windowKeys = (prefix: string, w1: number, w2: number) =>
  [...new Set([w1, w2])].map((w) => `${prefix}:${w}`);

describe("reminder.sweep handler", () => {
  it("one tick runs expire → remind → re-arm and enqueues the next hourly window", async () => {
    // Expiry-due: sent, past its window, not terminal.
    const docE = await makeDoc();
    await addSigner(docE, "Eve");
    await sendDocument(db, docE);
    // An owner, so the expiry has someone to tell in the bell.
    const ownerE = newId("usr");
    await db.insert(users).values({ id: ownerE, email: `owner-${ownerE}@x.com`, name: "Owner", role: "member" });
    await db
      .update(documents)
      .set({ expiresAt: new Date(Date.now() - HOUR), ownerId: ownerE })
      .where(eq(documents.id, docE));

    // Reminder-due: cadence 1 day, signer invited 2 days ago.
    const docR = await makeDoc({ cfg: { reminderCadenceDays: 1 } });
    const { r: ray } = await addSigner(docR, "Ray");
    await sendDocument(db, docR);
    await db
      .update(recipients)
      .set({ sentAt: new Date(Date.now() - 2 * DAY) })
      .where(eq(recipients.id, ray.id));

    // Re-armable: voided (terminal), seal job dead, no artifact revision.
    const docA = await voidedDoc();
    await deadenSealJob(docA);

    registerSweepHandlers();
    const w1 = Math.floor(Date.now() / HOUR) + 1;
    await dispatchJob(sweepJob("reminder.sweep"));
    const w2 = Math.floor(Date.now() / HOUR) + 1;

    // expireDueDocuments ran: the durable expiry marker exists.
    const expired = (await listEvents(db, docE)).filter((e) => e.type === "expired");
    expect(expired).toHaveLength(1);
    // ...and the owner hears it in the bell, not only by email.
    const bell = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.documentId, docE), eq(notifications.userId, ownerE)));
    expect(bell.map((n) => n.event)).toEqual(["document.expired"]);

    // sendDueReminders ran: Ray's reminder email is enqueued.
    const reminders = await db
      .select()
      .from(jobOutbox)
      .where(
        dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'emailType' = 'reminder' and ${jobOutbox.payload}->>'to' = ${ray.email}`,
      );
    expect(reminders).toHaveLength(1);

    // rearmUnsealedSeals ran: the dead seal job is pending again, fresh budget.
    const seal = await sealJobOf(docA);
    expect(seal.status).toBe("pending");
    expect(seal.attempts).toBe(0);

    // The next hourly window is enqueued (self-re-enqueue, windowed key).
    const requeued = await db
      .select()
      .from(jobOutbox)
      .where(inArray(jobOutbox.idempotencyKey, windowKeys("reminder.sweep", w1, w2)));
    expect(requeued).toHaveLength(1);
  });

  it("a failing body never breaks the hourly chain (next window enqueued FIRST)", async () => {
    registerSweepHandlers();
    // Clear self-enqueued rows so the next-window row can only come from THIS dispatch.
    await db.delete(jobOutbox).where(like(jobOutbox.idempotencyKey, "reminder.sweep:%"));
    // Hide instance_settings: sendDueReminders' first read throws for real.
    // As the owner in the corsac_app run (CORSAC_TEST_OWNER_DATABASE_URL): renaming a table is the owner's alone.
    await ownerExec('alter table instance_settings rename to instance_settings_hidden');
    const w1 = Math.floor(Date.now() / HOUR) + 1;
    try {
      await expect(dispatchJob(sweepJob("reminder.sweep"))).rejects.toThrow();
    } finally {
      await ownerExec('alter table instance_settings_hidden rename to instance_settings');
    }
    const w2 = Math.floor(Date.now() / HOUR) + 1;

    const requeued = await db
      .select()
      .from(jobOutbox)
      .where(inArray(jobOutbox.idempotencyKey, windowKeys("reminder.sweep", w1, w2)));
    expect(requeued).toHaveLength(1);
  });
});

describe("reminder.sweep handoff purge", () => {
  it("drops expired pending handoffs, keeps live and non-pending ones, and a second tick is a no-op", async () => {
    const docId = await makeDoc();
    const { r, fieldId } = await addSigner(docId, "Hal");
    const base = { documentId: docId, recipientId: r.id, fieldId };
    const past = new Date(Date.now() - HOUR);
    const future = new Date(Date.now() + HOUR);
    const expired = newId("hof");
    const live = newId("hof");
    const capturedOld = newId("hof");
    await db.insert(signatureHandoffs).values([
      { ...base, id: expired, pairCode: `x-${expired}`, state: "pending", expiresAt: past },
      { ...base, id: live, pairCode: `x-${live}`, state: "pending", expiresAt: future },
      { ...base, id: capturedOld, pairCode: `x-${capturedOld}`, state: "captured", expiresAt: past },
    ]);

    registerSweepHandlers();
    await dispatchJob(sweepJob("reminder.sweep"));
    const left = () =>
      db
        .select({ id: signatureHandoffs.id })
        .from(signatureHandoffs)
        .where(eq(signatureHandoffs.documentId, docId));
    expect((await left()).map((x) => x.id).sort()).toEqual([live, capturedOld].sort());

    await dispatchJob(sweepJob("reminder.sweep"));
    expect((await left()).map((x) => x.id).sort()).toEqual([live, capturedOld].sort());
  });
});

describe("window keys", () => {
  it("double seeding never stacks: one hourly and one daily row per NEXT window", async () => {
    const fixed = new Date("2031-03-04T05:30:00Z");

    await enqueueReminderSweep(db, fixed);
    await enqueueReminderSweep(db, fixed);
    const hourKey = `reminder.sweep:${Math.floor(fixed.getTime() / HOUR) + 1}`;
    const hourly = await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, hourKey));
    expect(hourly).toHaveLength(1);
    expect(hourly[0].runAt.getTime()).toBe(fixed.getTime() + HOUR);

    await enqueueTestmodePurge(db, fixed);
    await enqueueTestmodePurge(db, fixed);
    const dayKey = `testmode.purge:${Math.floor(fixed.getTime() / DAY) + 1}`;
    const daily = await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, dayKey));
    expect(daily).toHaveLength(1);
    expect(daily[0].runAt.getTime()).toBe(fixed.getTime() + DAY);
  });
});

describe("rearmUnsealedSeals", () => {
  it("re-arms dead seal jobs; sealed docs and pending/running seal jobs are untouched", async () => {
    // Terminal, dead seal job, no revision → re-armed.
    const deadDoc = await voidedDoc();
    await deadenSealJob(deadDoc);

    // Terminal, dead seal job, but revision 1 EXISTS → sealed, untouched.
    const sealedDoc = await voidedDoc();
    await deadenSealJob(sealedDoc);
    await db.insert(artifactRevisions).values({
      id: newId("art"), documentId: sealedDoc, revision: 1, kind: "sealed",
      sha256: "00".repeat(32), fileKey: `artifacts/${sealedDoc}/r1-test.pdf`,
    });

    // Terminal, seal job running → the pipeline is on it, untouched.
    const runningDoc = await voidedDoc();
    await db
      .update(jobOutbox)
      .set({ status: "running", attempts: 2 })
      .where(eq(jobOutbox.idempotencyKey, `seal:${runningDoc}`));

    expect(await rearmUnsealedSeals(db)).toBe(1);

    const dead = await sealJobOf(deadDoc);
    expect(dead.status).toBe("pending");
    expect(dead.attempts).toBe(0);
    expect(dead.runAt.getTime()).toBeLessThanOrEqual(Date.now());

    expect((await sealJobOf(sealedDoc)).status).toBe("dead");

    const running = await sealJobOf(runningDoc);
    expect(running.status).toBe("running");
    expect(running.attempts).toBe(2);
  });

  it("leaves playground samples alone on the playground: terminal by design, never sealed", async () => {
    const on = vi.spyOn(playgroundModule, "playgroundOn").mockReturnValue(true);
    onTestFinished(() => on.mockRestore());
    const sample = await voidedDoc();
    await deadenSealJob(sample);
    await db.update(documents).set({ sourceFilename: "playground-sample-v2-voided.pdf" }).where(eq(documents.id, sample));
    const orphan = await voidedDoc();
    await db.update(documents).set({ sourceFilename: "playground-sample-v2-completed.pdf" }).where(eq(documents.id, orphan));
    await db.delete(jobOutbox).where(eq(jobOutbox.idempotencyKey, `seal:${orphan}`));

    expect(await rearmUnsealedSeals(db)).toBe(0);
    expect((await sealJobOf(sample)).status).toBe("dead");
    expect(await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, `seal:${orphan}`))).toHaveLength(0);
  });

  it("re-arms a document merely named like a sample anywhere but the playground", async () => {
    const doc = await voidedDoc();
    await deadenSealJob(doc);
    await db.update(documents).set({ sourceFilename: "playground-sample-v2-voided.pdf" }).where(eq(documents.id, doc));

    expect(await rearmUnsealedSeals(db)).toBeGreaterThanOrEqual(1);
    expect((await sealJobOf(doc)).status).toBe("pending");
  });

  it("a terminal doc with NO seal job (anomaly) gets one enqueued, loudly", async () => {
    const docId = await voidedDoc();
    await db.delete(jobOutbox).where(eq(jobOutbox.idempotencyKey, `seal:${docId}`));

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await rearmUnsealedSeals(db)).toBe(1);
      expect(warn.mock.calls.some((c) => String(c[0]).includes(docId))).toBe(true);
    } finally {
      warn.mockRestore(); // clears mock.calls too — assert before this
    }

    const seal = await sealJobOf(docId);
    expect(seal.status).toBe("pending");
    expect(seal.kind).toBe("seal.terminal");
    expect(seal.payload).toEqual({ documentId: docId });
  });
});

describe("testmode.purge", () => {
  it("the handler enqueues the next daily window and purges", async () => {
    const aged = await makeDoc({ testMode: true });
    await db
      .update(documents)
      .set({ createdAt: new Date(Date.now() - 31 * DAY) })
      .where(eq(documents.id, aged));

    registerSweepHandlers();
    await db.delete(jobOutbox).where(like(jobOutbox.idempotencyKey, "testmode.purge:%"));
    const d1 = Math.floor(Date.now() / DAY) + 1;
    await dispatchJob(sweepJob("testmode.purge"));
    const d2 = Math.floor(Date.now() / DAY) + 1;

    const requeued = await db
      .select()
      .from(jobOutbox)
      .where(inArray(jobOutbox.idempotencyKey, windowKeys("testmode.purge", d1, d2)));
    expect(requeued).toHaveLength(1);
    expect(await db.select().from(documents).where(eq(documents.id, aged))).toHaveLength(0);
  });

  it("a 31-day-old test doc is fully gone — rows and storage; younger and non-test docs untouched", async () => {
    // The doomed doc: a real completed ceremony (real source PDF, real
    // signature image, real audit chain), then a fabricated sealed artifact,
    // certificate, chain anchor, and access-log row — every §10 surface.
    const docId = await makeDoc({ testMode: true });
    const { r, fieldId } = await addSigner(docId, "Tess");
    await sendDocument(db, docId);
    await signThrough(r, fieldId);

    const [doc0] = await db.select().from(documents).where(eq(documents.id, docId));
    const sourceKey = doc0.sourceFileKey!;
    const [sigField] = await db
      .select()
      .from(fields)
      .where(and(eq(fields.documentId, docId), isNotNull(fields.signatureImageKey)));
    const sigKey = sigField.signatureImageKey!;
    const artifactKey = `artifacts/${docId}/r1-${newId("art")}.pdf`;
    const certKey = `certificates/${docId}-${newId("art")}.pdf`;
    await putObject(artifactKey, Buffer.from("artifact bytes"));
    await putObject(certKey, Buffer.from("certificate bytes"));
    await db.insert(artifactRevisions).values({
      id: newId("art"), documentId: docId, revision: 1, kind: "sealed",
      sha256: "00".repeat(32), fileKey: artifactKey,
    });
    await db.update(documents).set({ certificateFileKey: certKey }).where(eq(documents.id, docId));
    const head = (await listEvents(db, docId)).at(-1)!;
    await db.insert(chainAnchors).values({
      id: newId("anc"), documentId: docId, seq: head.seq, headHash: head.eventHash,
      tsaUrl: "http://tsa.test", tst: Buffer.from("tst"),
    });
    await db.insert(accessLog).values({ id: newId("acc"), documentId: docId, type: "downloaded" });
    // The outbox trail: send + ceremony left real invite/seal/completion
    // jobs (payload documentId, PII in the email HTML); add a
    // webhook.deliver row (documentId nested one level down) and an OTP
    // row keyed by the signing token — every surface the purge must clear.
    await enqueueJob(db, "webhook.deliver", {
      webhookId: "wh_purgetest", event: "document.completed", payload: { documentId: docId },
    });
    await db.insert(otpCodes).values({
      id: newId("otp"), subject: r.signingToken!, codeHash: "00".repeat(32),
      consumedAt: new Date(), expiresAt: new Date(),
    });
    expect((await docJobs(docId)).length).toBeGreaterThanOrEqual(3);
    await db
      .update(documents)
      .set({ createdAt: new Date(Date.now() - 31 * DAY) })
      .where(eq(documents.id, docId));
    for (const key of [sourceKey, sigKey, artifactKey, certKey]) {
      expect(await objectExists(key)).toBe(true);
    }

    // Survivors: a 29-day-old test doc and a 31-day-old REAL doc.
    const freshTest = await makeDoc({ testMode: true });
    await db
      .update(documents)
      .set({ createdAt: new Date(Date.now() - 29 * DAY) })
      .where(eq(documents.id, freshTest));
    const oldReal = await makeDoc();
    await db
      .update(documents)
      .set({ createdAt: new Date(Date.now() - 31 * DAY) })
      .where(eq(documents.id, oldReal));
    // Survivors get outbox rows too — the job wipe must be per-doc.
    await enqueueJob(db, "email.send", { documentId: freshTest, to: "keep@x.com", emailType: "invite" });
    await enqueueJob(db, "email.send", { documentId: oldReal, to: "keep@x.com", emailType: "invite" });

    expect(await purgeTestModeDocuments(db)).toBe(1);

    // Every row: the document, cascades, and all restrict-FK evidence.
    expect(await db.select().from(documents).where(eq(documents.id, docId))).toHaveLength(0);
    expect(await db.select().from(recipients).where(eq(recipients.documentId, docId))).toHaveLength(0);
    expect(await db.select().from(fields).where(eq(fields.documentId, docId))).toHaveLength(0);
    expect(await db.select().from(auditEvents).where(eq(auditEvents.documentId, docId))).toHaveLength(0);
    expect(await db.select().from(artifactRevisions).where(eq(artifactRevisions.documentId, docId))).toHaveLength(0);
    expect(await db.select().from(chainAnchors).where(eq(chainAnchors.documentId, docId))).toHaveLength(0);
    expect(await db.select().from(accessLog).where(eq(accessLog.documentId, docId))).toHaveLength(0);
    // The outbox trail and the token-keyed OTP row are gone with it.
    expect(await docJobs(docId)).toHaveLength(0);
    expect(await db.select().from(otpCodes).where(eq(otpCodes.subject, r.signingToken!))).toHaveLength(0);
    // Every byte: source, certificate, artifact revision, signature image.
    for (const key of [sourceKey, sigKey, artifactKey, certKey]) {
      expect(await objectExists(key)).toBe(false);
    }

    // Survivors untouched — rows AND jobs; a second run has nothing left to purge.
    expect(await db.select().from(documents).where(eq(documents.id, freshTest))).toHaveLength(1);
    expect(await db.select().from(documents).where(eq(documents.id, oldReal))).toHaveLength(1);
    expect(await docJobs(freshTest)).toHaveLength(1);
    expect(await docJobs(oldReal)).toHaveLength(1);
    expect(await purgeTestModeDocuments(db)).toBe(0);
  });
});

describe("chain.reconcile", () => {
  const WEEK = 7 * DAY;

  /** A document with a real artifact revision whose bytes really exist. */
  async function sealedDoc(): Promise<{ docId: string; fileKey: string }> {
    const docId = await makeDoc();
    await addSigner(docId, "Rec");
    await sendDocument(db, docId);
    const fileKey = `artifacts/${docId}/r1-${newId("art")}.pdf`;
    await putObject(fileKey, await pdfBytes());
    await db.insert(artifactRevisions).values({
      id: newId("art"), documentId: docId, revision: 1,
      kind: "sealed", sha256: "0".repeat(64), fileKey,
    });
    return { docId, fileKey };
  }

  it("passes a document whose artifact bytes exist and whose chain reconciles", async () => {
    const { docId } = await sealedDoc();
    const report = await reconcileChains(db);
    expect(report.documentsChecked).toBeGreaterThanOrEqual(1);
    expect(report.missingObjects.map((m) => m.documentId)).not.toContain(docId);
    expect(report.brokenChains.map((b) => b.documentId)).not.toContain(docId);
  });

  it("reports an artifact the catalogue lists but storage does not hold", async () => {
    // The silent failure this sweep exists for: the row is untouched, so
    // nothing in the product notices until a counterparty opens a verify link.
    const { docId, fileKey } = await sealedDoc();
    await deleteObject(fileKey);
    const report = await reconcileChains(db);
    expect(report.missingObjects).toContainEqual({ documentId: docId, fileKey });
  });

  it("reports a chain that no longer reconciles, with the seq", async () => {
    const { docId } = await sealedDoc();
    await db.execute(
      dsql`update audit_events set event_hash = repeat('0', 64)
           where document_id = ${docId}
             and seq = (select min(seq) from audit_events where document_id = ${docId})`,
    );
    const report = await reconcileChains(db);
    const broken = report.brokenChains.find((b) => b.documentId === docId);
    expect(broken).toBeDefined();
    expect(broken!.brokenAtSeq).toBeGreaterThanOrEqual(1);
  });

  it("does NOT flag a document that legitimately has no chain anchor", async () => {
    // runChainAnchor no-ops on testMode / TSA off / no TSA urls, so "no anchor
    // row" is a normal state. A sweep that called it a failure would fire on
    // every test-mode document and get switched off.
    const { docId } = await sealedDoc();
    const anchors = await db
      .select()
      .from(chainAnchors)
      .where(eq(chainAnchors.documentId, docId));
    expect(anchors).toHaveLength(0); // precondition: this doc really has none
    const report = await reconcileChains(db);
    expect(report.brokenChains.map((b) => b.documentId)).not.toContain(docId);
    expect(report.missingObjects.map((m) => m.documentId)).not.toContain(docId);
  });

  it("pages its scan rather than loading every document at once", async () => {
    // verifyChain loads EVERY audit event for a document, so an unpaged pass
    // over an instance's whole history is O(all events). A batch size of 1
    // forces every page boundary, proving the cursor advances and nothing is
    // visited twice or skipped.
    await sealedDoc();
    await sealedDoc();
    const paged = await reconcileChains(db, 1);
    const whole = await reconcileChains(db);
    expect(paged.documentsChecked).toBe(whole.documentsChecked);
    expect(paged.documentsChecked).toBeGreaterThanOrEqual(2);
  });

  it("enqueues the NEXT week before the body runs, and never stacks", async () => {
    registerSweepHandlers();
    await db.delete(jobOutbox).where(like(jobOutbox.idempotencyKey, "chain.reconcile:%"));
    const w1 = Math.floor(Date.now() / WEEK) + 1;
    await dispatchJob(sweepJob("chain.reconcile"));
    const w2 = Math.floor(Date.now() / WEEK) + 1;
    const requeued = await db
      .select()
      .from(jobOutbox)
      .where(inArray(jobOutbox.idempotencyKey, windowKeys("chain.reconcile", w1, w2)));
    expect(requeued).toHaveLength(1);

    // Re-entry (a restart, a handler retry) must not stack a second week.
    await enqueueChainReconcile(db);
    const again = await db
      .select()
      .from(jobOutbox)
      .where(inArray(jobOutbox.idempotencyKey, windowKeys("chain.reconcile", w1, w2)));
    expect(again).toHaveLength(1);
  });

  it("seeds a full week out, so a quiet instance still reports zero DUE jobs", async () => {
    const fixed = new Date("2031-03-04T05:30:00Z");
    await enqueueChainReconcile(db, fixed);
    const key = `chain.reconcile:${Math.floor(fixed.getTime() / WEEK) + 1}`;
    const [row] = await db.select().from(jobOutbox).where(eq(jobOutbox.idempotencyKey, key));
    expect(row!.runAt.getTime()).toBe(fixed.getTime() + WEEK);
  });
});
