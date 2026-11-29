import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, sql as dsql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { documents, jobOutbox, recipients } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient, getRecipient, type RecipientRow } from "@/lib/documents/recipients";
import { createDocument, resendInvite, sendDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { getInstanceSettings } from "@/lib/settings";
import { sendDueReminders } from "./reminders";

/**
 * The auto-reminder sweep against real documents driven through the real
 * send service. Cadence/cap columns are seeded directly on the draft row
 * (the setter surfaces — updateSendSettings via the send body — are covered
 * in documents-api.int.test.ts); recipient timestamps are backdated by hand
 * because "days ago" cannot be produced through the services. Sweeps run
 * with an explicit `now` so lastRemindedAt assertions are exact.
 */

const DAY = 86400e3;

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function makeDoc(cfg: Partial<typeof documents.$inferInsert> = {}): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: null,
    title: "Reminder Sweep NDA",
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  if (Object.keys(cfg).length > 0) await db.update(documents).set(cfg).where(eq(documents.id, id));
  return id;
}

let fieldSlot = 0;
async function addSigner(docId: string, name: string, orderIndex?: number): Promise<RecipientRow> {
  const r = await addRecipient(db, docId, {
    name,
    email: `${name.toLowerCase()}-${docId}@x.com`,
    role: "signer",
    orderIndex,
  });
  const y = 0.05 + 0.06 * (fieldSlot++ % 15);
  await addField(db, docId, {
    recipientId: r.id, type: "signature", page: 1, x: 0.1, y, w: 0.25, h: 0.05, required: true,
  });
  return r;
}

async function backdate(
  recipientId: string,
  patch: { sentAt?: Date; lastRemindedAt?: Date },
): Promise<void> {
  await db.update(recipients).set(patch).where(eq(recipients.id, recipientId));
}

async function reminderJobs(docId: string) {
  const jobs = await db
    .select()
    .from(jobOutbox)
    .where(dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'documentId' = ${docId}`);
  return jobs.filter((j) => j.payload.emailType === "reminder");
}

async function reminderEvents(docId: string) {
  return (await listEvents(db, docId)).filter((e) => e.type === "reminder_sent");
}

describe("sendDueReminders", () => {
  it("(a) an invited signer past the doc cadence gets one reminder: counter, timestamp, event, job", async () => {
    const docId = await makeDoc({ reminderCadenceDays: 2 });
    const ada = await addSigner(docId, "Ada");
    await sendDocument(db, docId);
    const now = new Date();
    // Exactly cadence days ago — pins the inclusive (≥) due boundary.
    await backdate(ada.id, { sentAt: new Date(now.getTime() - 2 * DAY) });

    expect(await sendDueReminders(db, now)).toBe(1);

    const rcp = (await getRecipient(db, ada.id))!;
    expect(rcp.reminderCount).toBe(1);
    expect(rcp.lastRemindedAt?.getTime()).toBe(now.getTime());

    const events = await reminderEvents(docId);
    expect(events).toHaveLength(1);
    expect(events[0].payload).toEqual({ recipientId: ada.id, reminderNumber: 1 });

    const jobs = await reminderJobs(docId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].payload).toMatchObject({
      to: ada.email,
      emailType: "reminder",
      documentId: docId,
      recipientId: ada.id,
    });
    expect(String(jobs[0].payload.subject)).toBe("Reminder: Reminder Sweep NDA");
    expect(String(jobs[0].payload.html)).toContain(`/sign/${ada.signingToken}`);
  });

  it("(b) a re-run inside the cadence is a no-op; the next reminder keys off lastRemindedAt", async () => {
    const docId = await makeDoc({ reminderCadenceDays: 2 });
    const ada = await addSigner(docId, "Ada");
    await sendDocument(db, docId);
    const now = new Date();
    await backdate(ada.id, { sentAt: new Date(now.getTime() - 2 * DAY) });

    expect(await sendDueReminders(db, now)).toBe(1);
    expect(await sendDueReminders(db, now)).toBe(0); // basis moved to lastRemindedAt = now

    // One day since the last reminder — still inside the 2-day cadence.
    await backdate(ada.id, { lastRemindedAt: new Date(now.getTime() - 1 * DAY) });
    expect(await sendDueReminders(db, now)).toBe(0);
    expect((await getRecipient(db, ada.id))!.reminderCount).toBe(1);
    expect(await reminderJobs(docId)).toHaveLength(1);

    // Cadence elapsed since the LAST reminder (not since sentAt) → second one.
    await backdate(ada.id, { lastRemindedAt: new Date(now.getTime() - 2 * DAY) });
    expect(await sendDueReminders(db, now)).toBe(1);
    const events = await reminderEvents(docId);
    expect(events).toHaveLength(2);
    expect(events[1].payload).toEqual({ recipientId: ada.id, reminderNumber: 2 });
  });

  it("(c) the cap counts manual resendInvite nudges — cap reached → no auto reminder", async () => {
    const docId = await makeDoc({ reminderCap: 1 });
    const ada = await addSigner(docId, "Ada");
    await sendDocument(db, docId);

    // Manual nudge: shares the reminder counter AND stamps lastRemindedAt
    // (keeps auto-cadence from double-firing right after it).
    await resendInvite(db, ada.id);
    const nudged = (await getRecipient(db, ada.id))!;
    expect(nudged.reminderCount).toBe(1);
    expect(nudged.lastRemindedAt).not.toBeNull();

    const now = new Date();
    await backdate(ada.id, {
      sentAt: new Date(now.getTime() - 10 * DAY),
      lastRemindedAt: new Date(now.getTime() - 10 * DAY),
    });
    expect(await sendDueReminders(db, now)).toBe(0);
    expect((await getRecipient(db, ada.id))!.reminderCount).toBe(1);
    expect(await reminderJobs(docId)).toHaveLength(0);
    expect(await reminderEvents(docId)).toHaveLength(1); // the manual nudge only
  });

  it("(d) sequential: only the current stage is reminded while stage 1 is open", async () => {
    const docId = await makeDoc({ ordering: "sequential", reminderCadenceDays: 3 });
    const ada = await addSigner(docId, "Ada", 1);
    const bob = await addSigner(docId, "Bob", 2);
    await sendDocument(db, docId); // stage 1 only: Ada invited, Bob not
    const now = new Date();
    await backdate(ada.id, { sentAt: new Date(now.getTime() - 4 * DAY) });
    // Defensive hand-seed: even an (anomalously) invited stage-2 signer must
    // be skipped by the turn rule, not just the invited-signers filter.
    await backdate(bob.id, { sentAt: new Date(now.getTime() - 4 * DAY) });

    expect(await sendDueReminders(db, now)).toBe(1);

    expect((await getRecipient(db, ada.id))!.reminderCount).toBe(1);
    const b = (await getRecipient(db, bob.id))!;
    expect(b.reminderCount).toBe(0);
    expect(b.lastRemindedAt).toBeNull();
    const events = await reminderEvents(docId);
    expect(events).toHaveLength(1);
    expect((events[0].payload as Record<string, unknown>).recipientId).toBe(ada.id);
    expect(await reminderJobs(docId)).toHaveLength(1);
  });

  it("(e) reminderCadenceDays 0 turns reminders off for the document", async () => {
    const docId = await makeDoc({ reminderCadenceDays: 0 });
    const ada = await addSigner(docId, "Ada");
    await sendDocument(db, docId);
    const now = new Date();
    await backdate(ada.id, { sentAt: new Date(now.getTime() - 30 * DAY) });

    expect(await sendDueReminders(db, now)).toBe(0);

    const rcp = (await getRecipient(db, ada.id))!;
    expect(rcp.reminderCount).toBe(0);
    expect(rcp.lastRemindedAt).toBeNull();
    expect(await reminderEvents(docId)).toHaveLength(0);
    expect(await reminderJobs(docId)).toHaveLength(0);
  });

  it("(f) a null doc column falls back to the instance default cadence", async () => {
    const cadence = (await getInstanceSettings(db)).reminderCadenceDays; // seeded default: 3
    const docId = await makeDoc(); // reminderCadenceDays stays NULL
    const ada = await addSigner(docId, "Ada");
    await sendDocument(db, docId);
    const now = new Date();

    // One day short of the instance default → not due.
    await backdate(ada.id, { sentAt: new Date(now.getTime() - (cadence - 1) * DAY) });
    expect(await sendDueReminders(db, now)).toBe(0);

    await backdate(ada.id, { sentAt: new Date(now.getTime() - cadence * DAY) });
    expect(await sendDueReminders(db, now)).toBe(1);
    expect((await getRecipient(db, ada.id))!.reminderCount).toBe(1);
  });

  it("a doc past its expiresAt gets no reminders — the expiry sweep owns it", async () => {
    const docId = await makeDoc({ reminderCadenceDays: 1 });
    const ada = await addSigner(docId, "Ada");
    await sendDocument(db, docId);
    const now = new Date();
    await backdate(ada.id, { sentAt: new Date(now.getTime() - 5 * DAY) });
    await db
      .update(documents)
      .set({ expiresAt: new Date(now.getTime() - 3600e3) })
      .where(eq(documents.id, docId));

    expect(await sendDueReminders(db, now)).toBe(0);
    expect(await reminderJobs(docId)).toHaveLength(0);

    // Tombstone the doc: leave nothing due for the EXPIRY sweep — its suite's
    // global counts must stay stable regardless of file order.
    await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, docId));
  });
});
