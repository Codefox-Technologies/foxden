import { describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, sql as dsql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { documents, jobOutbox, recipients, users } from "@/lib/db/schema";
import {
  createDocument,
  getDocument,
  resendInvite,
  sendDocument,
  updateSendSettings,
  voidDocument,
} from "./service";
import { addField } from "./fields";
import { addRecipient, getRecipient, type RecipientRow } from "./recipients";
import { newId } from "@/lib/ids";
import { listEvents } from "./test-helpers";

async function pdfBytes(pages = 2): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function makeDraft(ordering: "parallel" | "sequential" = "parallel"): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: null,
    title: "NDA",
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  if (ordering !== "parallel")
    await db.update(documents).set({ ordering }).where(eq(documents.id, id));
  return id;
}

/** Signer with one signature field (send precondition). */
async function addSigner(
  docId: string,
  name: string,
  email: string,
  orderIndex?: number,
): Promise<RecipientRow> {
  const r = await addRecipient(db, docId, { name, email, role: "signer", orderIndex });
  await addField(db, docId, {
    recipientId: r.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05,
  });
  return r;
}

async function emailJobs(docId: string) {
  return db
    .select()
    .from(jobOutbox)
    .where(dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'documentId' = ${docId}`);
}

describe("updateSendSettings", () => {
  it("refuses a past expiresAt on every surface — the doc would be expired the moment it is sent", async () => {
    const docId = await makeDraft();

    await expect(
      updateSendSettings(db, docId, { expiresAt: new Date(Date.now() - 3600e3) }),
    ).rejects.toThrow(/past/);
    expect((await getDocument(db, docId))!.expiresAt).toBeNull();

    // A future deadline persists; clearing it back to "never" works too.
    const future = new Date(Date.now() + 7 * 86400e3);
    await updateSendSettings(db, docId, { expiresAt: future });
    expect((await getDocument(db, docId))!.expiresAt?.getTime()).toBe(future.getTime());
    await updateSendSettings(db, docId, { expiresAt: null });
    expect((await getDocument(db, docId))!.expiresAt).toBeNull();
  });
});

describe("sendDocument", () => {
  it("parallel: invites every signer, CCs get nothing", async () => {
    const docId = await makeDraft("parallel");
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    const bob = await addSigner(docId, "Bob", "bob@x.com");
    const boss = await addRecipient(db, docId, { name: "Boss", email: "boss@x.com", role: "cc" });

    await sendDocument(db, docId);

    const doc = (await getDocument(db, docId))!;
    expect(doc.status).toBe("pending");
    expect(doc.sentAt).not.toBeNull();
    expect((await getRecipient(db, ada.id))!.sentAt).not.toBeNull();
    expect((await getRecipient(db, bob.id))!.sentAt).not.toBeNull();
    expect((await getRecipient(db, boss.id))!.sentAt).toBeNull();

    const jobs = await emailJobs(docId);
    expect(jobs).toHaveLength(2);
    expect(jobs.map((j) => j.payload.to).sort()).toEqual(["ada@x.com", "bob@x.com"]);
    for (const j of jobs) {
      expect(j.payload).toMatchObject({ emailType: "invite", documentId: docId });
      expect(String(j.payload.subject)).toBe("Signature requested: NDA");
    }
    const adaJob = jobs.find((j) => j.payload.to === "ada@x.com")!;
    expect(String(adaJob.payload.html)).toContain(`/sign/${ada.signingToken}`);
    // ownerId null → sender falls back to ORG_NAME (int-setup: "Codefox")
    expect(String(adaJob.payload.text)).toContain("Codefox");

    const sent = (await listEvents(db, docId)).filter((e) => e.type === "sent");
    expect(sent.map((e) => (e.payload as Record<string, unknown>).recipientId).sort()).toEqual(
      [ada.id, bob.id].sort(),
    );
  });

  /**
   * The first live external envelope: the sender had put themselves on the
   * document as a signer and sat waiting for a "Signature requested" mail
   * that, by design, never came. It comes now — worded for the person who
   * sent it, so it does not read as a stranger asking them for a signature.
   */
  it("invites the owner's own signing row too, in the sender's own words", async () => {
    const ownerId = newId("usr");
    const ownerEmail = `owner-${ownerId}@test.local`;
    await db.insert(users).values({
      id: ownerId,
      email: ownerEmail,
      name: "Anselm Owner",
      passwordHash: "x",
    });
    try {
      const { id: docId } = await createDocument(db, {
        ownerId,
        title: "NDA",
        pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
      });
      await addSigner(docId, "Anselm Owner", ownerEmail);
      await addSigner(docId, "Counterparty", "cp@x.com");

      await sendDocument(db, docId);

      const jobs = await emailJobs(docId);
      expect(jobs.map((j) => j.payload.to).sort()).toEqual([ownerEmail, "cp@x.com"].sort());
      const own = jobs.find((j) => j.payload.to === ownerEmail)!;
      expect(own.payload).toMatchObject({ emailType: "invite", documentId: docId });
      expect(String(own.payload.subject)).toBe("Your signature is needed: NDA");
      expect(String(own.payload.text)).toContain("Your signature is needed");
      // The counterparty's copy is unchanged.
      const theirs = jobs.find((j) => j.payload.to === "cp@x.com")!;
      expect(String(theirs.payload.subject)).toBe("Signature requested: NDA");
      expect(String(theirs.payload.text)).toContain("Anselm Owner has requested your signature");

      // Nagging yourself is still suppressed: the manual resend refuses.
      const [ownRow] = await db
        .select()
        .from(recipients)
        .where(dsql`${recipients.documentId} = ${docId} and ${recipients.email} = ${ownerEmail}`);
      await expect(resendInvite(db, ownRow.id)).rejects.toThrow(/your own signing link/i);
    } finally {
      // Leave `users` as found — the auth suite bootstraps against it empty.
      await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, ownerId));
      await db.delete(users).where(eq(users.id, ownerId));
    }
  });

  it("sequential: invites only the lowest-orderIndex stage, ties together", async () => {
    const docId = await makeDraft("sequential");
    const ada = await addSigner(docId, "Ada", "ada@x.com", 1);
    const bea = await addSigner(docId, "Bea", "bea@x.com", 1);
    const cid = await addSigner(docId, "Cid", "cid@x.com", 2);

    await sendDocument(db, docId);

    expect((await getRecipient(db, ada.id))!.sentAt).not.toBeNull();
    expect((await getRecipient(db, bea.id))!.sentAt).not.toBeNull();
    expect((await getRecipient(db, cid.id))!.sentAt).toBeNull();

    const jobs = await emailJobs(docId);
    expect(jobs.map((j) => j.payload.to).sort()).toEqual(["ada@x.com", "bea@x.com"]);

    const sent = (await listEvents(db, docId)).filter((e) => e.type === "sent");
    expect(sent.map((e) => (e.payload as Record<string, unknown>).recipientId).sort()).toEqual(
      [ada.id, bea.id].sort(),
    );
  });

  it("a field-less signer blocks the send and is named in the error", async () => {
    const docId = await makeDraft();
    await addSigner(docId, "Ada", "ada@x.com");
    await addRecipient(db, docId, { name: "Bob", email: "bob@x.com", role: "signer" });

    await expect(sendDocument(db, docId)).rejects.toThrow('Recipient "Bob" has no fields');

    expect((await getDocument(db, docId))!.sentAt).toBeNull();
    expect(await emailJobs(docId)).toHaveLength(0);
  });

  it("places a field as required unless told otherwise, as the builder does", async () => {
    const docId = await makeDraft();
    const r = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    const at = { recipientId: r.id, page: 1, x: 0.1, w: 0.2, h: 0.05 };
    const sig = await addField(db, docId, { ...at, type: "signature", y: 0.1 });
    const box = await addField(db, docId, { ...at, type: "checkbox", y: 0.2 });
    const locked = await addField(db, docId, { ...at, type: "text", y: 0.3, readOnly: true, value: "Acme" });
    const opted = await addField(db, docId, { ...at, type: "text", y: 0.4, required: false });
    expect([sig, box, locked, opted].map((f) => f.required)).toEqual([true, false, false, false]);
  });

  it("refuses a signer whose fields are all optional, since they could finish without signing", async () => {
    const docId = await makeDraft();
    await addSigner(docId, "Ada", "ada@x.com");
    const bob = await addRecipient(db, docId, { name: "Bob", email: "bob@x.com", role: "signer" });
    const at = { recipientId: bob.id, page: 1, x: 0.1, w: 0.2, h: 0.05 };
    await addField(db, docId, { ...at, type: "signature", y: 0.3, required: false });
    await addField(db, docId, { ...at, type: "text", y: 0.4, readOnly: true, value: "Acme" });

    await expect(sendDocument(db, docId)).rejects.toThrow('Recipient "Bob" has no required field');
    expect((await getDocument(db, docId))!.sentAt).toBeNull();
    expect(await emailJobs(docId)).toHaveLength(0);
  });

  it("refuses a document with no signers", async () => {
    const docId = await makeDraft();
    await addRecipient(db, docId, { name: "Boss", email: "boss@x.com", role: "cc" });
    await expect(sendDocument(db, docId)).rejects.toThrow(/signer/i);
  });

  it("is draft-only: sending twice throws", async () => {
    const docId = await makeDraft();
    await addSigner(docId, "Ada", "ada@x.com");
    await sendDocument(db, docId);
    await expect(sendDocument(db, docId)).rejects.toThrow(/draft/i);
    expect(await emailJobs(docId)).toHaveLength(1);
  });
});

describe("voidDocument", () => {
  it("void on a completed document throws", async () => {
    const docId = await makeDraft();
    await addSigner(docId, "Ada", "ada@x.com");
    await sendDocument(db, docId);
    await db.update(documents).set({ completedAt: new Date() }).where(eq(documents.id, docId));

    await expect(voidDocument(db, docId, {})).rejects.toThrow(/completed/);
    expect((await getDocument(db, docId))!.voidedAt).toBeNull();
  });

  it("notifies only previously-sent recipients, never the unsent or the owner", async () => {
    const docId = await makeDraft("sequential");
    const ada = await addSigner(docId, "Ada", "ada@x.com", 1);
    await addSigner(docId, "Bob", "bob@x.com", 2);
    await sendDocument(db, docId); // stage 1 only: Ada is sent, Bob is not

    await voidDocument(db, docId, { reason: "wrong counterparty", actor: { name: "Sam", email: "sam@x.com" } });

    const doc = (await getDocument(db, docId))!;
    expect(doc.status).toBe("voided");
    const voided = (await listEvents(db, docId)).find((e) => e.type === "voided")!;
    expect(voided.payload).toEqual({ reason: "wrong counterparty" });
    // Who voided it sits in the hashed actor slot, not the payload.
    expect(voided).toMatchObject({ actorName: "Sam", actorEmail: "sam@x.com" });

    const notices = (await emailJobs(docId)).filter((j) => j.payload.emailType === "void_notice");
    expect(notices).toHaveLength(1);
    expect(notices[0].payload).toMatchObject({ to: "ada@x.com", recipientId: ada.id });
  });

  it("voids a draft with no notices at all", async () => {
    const docId = await makeDraft();
    await addSigner(docId, "Ada", "ada@x.com");

    await voidDocument(db, docId, {});

    expect((await getDocument(db, docId))!.status).toBe("voided");
    expect(await emailJobs(docId)).toHaveLength(0);
    const voided = (await listEvents(db, docId)).find((e) => e.type === "voided")!;
    expect(voided.payload).toEqual({});
  });
});

describe("resendInvite", () => {
  it("bumps reminderCount, stamps lastRemindedAt, appends reminder_sent, re-enqueues the invite", async () => {
    const docId = await makeDraft();
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    await sendDocument(db, docId);

    await resendInvite(db, ada.id, { name: "Sam", email: "sam@x.com" });

    expect((await getRecipient(db, ada.id))!.reminderCount).toBe(1);
    // Stamped so the auto-sweep's cadence keys off this manual nudge too.
    expect((await getRecipient(db, ada.id))!.lastRemindedAt).not.toBeNull();
    const reminders = (await listEvents(db, docId)).filter((e) => e.type === "reminder_sent");
    expect(reminders).toHaveLength(1);
    expect(reminders[0].payload).toEqual({ recipientId: ada.id, reminderNumber: 1 });
    expect(reminders[0]).toMatchObject({ actorName: "Sam", actorEmail: "sam@x.com" });

    const invites = (await emailJobs(docId)).filter((j) => j.payload.emailType === "invite");
    expect(invites).toHaveLength(2);
    expect(String(invites.at(-1)!.payload.html)).toContain(`/sign/${ada.signingToken}`);

    await resendInvite(db, ada.id);
    expect((await getRecipient(db, ada.id))!.reminderCount).toBe(2);
  });

  it("refuses a recipient who has completed or declined", async () => {
    const docId = await makeDraft();
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    await sendDocument(db, docId);
    await db.update(recipients).set({ completedAt: new Date() }).where(eq(recipients.id, ada.id));
    await expect(resendInvite(db, ada.id)).rejects.toThrow(/signed/i);
  });

  it("refuses when the document is no longer pending", async () => {
    const docId = await makeDraft();
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    await sendDocument(db, docId);
    await voidDocument(db, docId, {});
    await expect(resendInvite(db, ada.id)).rejects.toThrow(/voided/);
  });

  it("refuses a recipient who was never invited", async () => {
    const docId = await makeDraft("sequential");
    await addSigner(docId, "Ada", "ada@x.com", 1);
    const bob = await addSigner(docId, "Bob", "bob@x.com", 2);
    await sendDocument(db, docId);
    await expect(resendInvite(db, bob.id)).rejects.toThrow(/not been invited/i);
  });
});

/**
 * Draft edits and a send used to check "is it still a draft" and write afterwards with nothing held between, so two
 * of them racing each other both passed the check. Each of these fires the two together, several times over, and
 * asserts what the evidence chain must never show.
 */
describe("a draft being changed while it is sent", () => {
  const ROUNDS = 8;

  it("two sends at once invite each signer once", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const docId = await makeDraft();
      await addSigner(docId, "A", `a-${docId}@x.com`);
      await addSigner(docId, "B", `b-${docId}@x.com`);

      const results = await Promise.allSettled([sendDocument(db, docId), sendDocument(db, docId)]);

      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const sent = (await listEvents(db, docId)).filter((e) => e.type === "sent");
      expect(sent).toHaveLength(2);
      expect(await emailJobs(docId)).toHaveLength(2);
    }
  });

  it("a send and a void at once never leave an invitation after the void", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const docId = await makeDraft();
      await addSigner(docId, "A", `a-${docId}@x.com`);

      await Promise.allSettled([sendDocument(db, docId), voidDocument(db, docId, { reason: "race" })]);

      const events = await listEvents(db, docId);
      const voidedAt = events.find((e) => e.type === "voided")?.seq;
      const lastSent = Math.max(-1, ...events.filter((e) => e.type === "sent").map((e) => e.seq));
      expect(voidedAt).toBeDefined();
      expect(lastSent).toBeLessThan(voidedAt!);
      if (lastSent === -1) expect(await emailJobs(docId)).toHaveLength(0);
    }
  });

  it("a viewer added while the document is sent is either invited or refused, never left out", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const docId = await makeDraft();
      await addSigner(docId, "A", `a-${docId}@x.com`);

      const [, added] = await Promise.allSettled([
        sendDocument(db, docId),
        addRecipient(db, docId, { name: "Late", email: `late-${docId}@x.com`, role: "viewer" }),
      ]);

      const rows = await db.select().from(recipients).where(eq(recipients.documentId, docId));
      expect((await getDocument(db, docId))!.sentAt).not.toBeNull();
      // Everyone on a sent parallel document was invited: a late row is refused, or it made it into the send.
      for (const r of rows) expect(r.sentAt, `${r.email} was never invited`).not.toBeNull();
      if (added.status === "rejected") expect(rows).toHaveLength(1);
    }
  });
});

describe("resendInvite, twice at once", () => {
  it("counts both reminders and numbers them apart", async () => {
    const docId = await makeDraft();
    const r = await addSigner(docId, "A", `a-${docId}@x.com`);
    await sendDocument(db, docId);

    await Promise.all([resendInvite(db, r.id), resendInvite(db, r.id)]);

    expect((await getRecipient(db, r.id))!.reminderCount).toBe(2);
    const numbers = (await listEvents(db, docId))
      .filter((e) => e.type === "reminder_sent")
      .map((e) => (e.payload as { reminderNumber: number }).reminderNumber)
      .sort();
    expect(numbers).toEqual([1, 2]);
  });
});
