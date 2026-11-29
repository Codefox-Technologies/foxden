import { describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditEvents, documents, fields } from "@/lib/db/schema";
import { appendEvent } from "@/lib/audit/log";
import { createDocument } from "./service";
import { addRecipient } from "./recipients";
import { addField, type FieldRow } from "./fields";
import {
  currentPresentedState,
  presentedStateHash,
  recomputeFromLog,
  verifyPresentedState,
} from "./presented-state";

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

// Two signers so the presented state provably spans ALL recipients.
async function makeDraft() {
  const { id: docId } = await createDocument(db, {
    ownerId: null,
    title: "NDA",
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  const [doc] = await db.select().from(documents).where(eq(documents.id, docId));
  const ada = await addRecipient(db, docId, { name: "Ada", email: "a@x.com", role: "signer" });
  const bob = await addRecipient(db, docId, { name: "Bob", email: "b@x.com", role: "signer" });
  const textField = await addField(db, docId, {
    recipientId: ada.id, type: "text", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05,
  });
  const sigField = await addField(db, docId, {
    recipientId: bob.id, type: "signature", page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06,
  });
  return { docId, sourceSha256: doc.sourceSha256!, textField, sigField };
}

// Task-7 stand-in: what the ceremony will do — update the fields row AND
// append the matching evidence event. Local to this test on purpose;
// Task 7 owns the real helper.
async function completeField(
  docId: string,
  field: FieldRow,
  opts: { value?: string; signatureImageKey?: string },
) {
  await db.update(fields)
    .set({
      value: opts.value ?? null,
      signatureImageKey: opts.signatureImageKey ?? null,
      insertedAt: new Date(),
    })
    .where(eq(fields.id, field.id));
  // Ruling: for signature fields the event's value carries the image ref.
  return appendEvent(db, {
    documentId: docId,
    type: "field_completed",
    payload: {
      recipientId: field.recipientId,
      fieldId: field.id,
      fieldType: field.type,
      value: opts.signatureImageKey ?? opts.value,
    },
    presentedStateHash: await currentPresentedState(db, docId),
  });
}

async function clearField(docId: string, field: FieldRow) {
  await db.update(fields)
    .set({ value: null, signatureImageKey: null, insertedAt: null })
    .where(eq(fields.id, field.id));
  return appendEvent(db, {
    documentId: docId,
    type: "field_cleared",
    payload: { recipientId: field.recipientId, fieldId: field.id },
    presentedStateHash: await currentPresentedState(db, docId),
  });
}

async function completeRecipient(docId: string, recipientId: string) {
  return appendEvent(db, {
    documentId: docId,
    type: "recipient_completed",
    payload: { recipientId, finishTextVersion: 1 },
    presentedStateHash: await currentPresentedState(db, docId),
  });
}

describe("presented-state hash", () => {
  it("current state equals a recompute from the log at head", async () => {
    const { docId, textField, sigField } = await makeDraft();
    await completeField(docId, textField, { value: "Ada Lovelace" });
    const head = await completeField(docId, sigField, { signatureImageKey: "sig/bob-1.png" });

    const current = await currentPresentedState(db, docId);
    expect(current).toMatch(/^[0-9a-f]{64}$/);
    expect(await recomputeFromLog(db, docId, head.seq)).toBe(current);
  });

  it("recompute at an earlier seq rebuilds the pre-clear state", async () => {
    const { docId, textField, sigField } = await makeDraft();
    await completeField(docId, textField, { value: "Ada Lovelace" });
    const beforeClear = await completeField(docId, sigField, { signatureImageKey: "sig/bob-1.png" });
    const oldHash = await currentPresentedState(db, docId);

    const afterClear = await clearField(docId, sigField);
    const newHash = await currentPresentedState(db, docId);
    expect(newHash).not.toBe(oldHash);

    expect(await recomputeFromLog(db, docId, beforeClear.seq)).toBe(oldHash);
    expect(await recomputeFromLog(db, docId, afterClear.seq)).toBe(newHash);
  });

  it("hash changes iff values change; key order is irrelevant", () => {
    const sha = "ab".repeat(32);
    const h = presentedStateHash(sha, { fld_a: "1", fld_b: "2" });
    expect(presentedStateHash(sha, { fld_b: "2", fld_a: "1" })).toBe(h); // order can't matter
    expect(presentedStateHash(sha, { fld_a: "1", fld_b: "3" })).not.toBe(h); // value change
    expect(presentedStateHash(sha, { fld_a: "1" })).not.toBe(h); // field removed
    expect(presentedStateHash("cd".repeat(32), { fld_a: "1", fld_b: "2" })).not.toBe(h); // source changed
  });

  it("verifyPresentedState replays every checkpoint; a corrupted payload names its seq", async () => {
    const { docId, textField, sigField } = await makeDraft();
    await completeField(docId, textField, { value: "Ada Lovelace" });
    await clearField(docId, textField);
    const reinserted = await completeField(docId, textField, { value: "Ada K. Lovelace" });
    await completeField(docId, sigField, { signatureImageKey: "sig/bob-1.png" });
    await completeRecipient(docId, textField.recipientId);
    await completeRecipient(docId, sigField.recipientId);

    expect(await verifyPresentedState(db, docId)).toEqual({ ok: true });

    // Tamper with the re-inserted value in place — the stored hash chain no
    // longer matches a replay from that event on, and the check names it.
    await db.update(auditEvents)
      .set({
        payload: {
          recipientId: textField.recipientId,
          fieldId: textField.id,
          fieldType: textField.type,
          value: "Mallory",
        },
      })
      .where(eq(auditEvents.id, reinserted.id));
    expect(await verifyPresentedState(db, docId)).toEqual({ ok: false, seq: reinserted.seq });
  });

  it("a field_completed event without a value is rejected at write — value is required evidence", async () => {
    const { docId, textField } = await makeDraft();
    // The guard moved earlier: rather than a valueless event landing and only
    // failing the recompute later (which 500s the public verify page), the
    // schema now refuses the write, so the poison never enters the chain.
    await expect(
      appendEvent(db, {
        documentId: docId,
        type: "field_completed",
        payload: { recipientId: textField.recipientId, fieldId: textField.id, fieldType: textField.type },
      }),
    ).rejects.toThrow();
  });
});
