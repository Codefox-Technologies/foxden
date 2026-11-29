import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, sql as dsql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { verifyChain } from "@/lib/audit/log";
import { db } from "@/lib/db/client";
import { documents, fields, jobOutbox, signatureIdentities } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { getObject, objectExists } from "@/lib/storage";
import {
  acceptConsent,
  adoptSavedSignature,
  adoptSignature,
  forgetSavedMark,
  insertField,
  loadCeremony,
  requestOtp,
  submitOtp,
} from "./actions";
import { ValidationError } from "./errors";
import {
  findSavedSignature,
  forgetSignature,
  type MarkKind,
  savedMarks,
  saveSignature,
  subjectDigest,
} from "./signature-identity";

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** A mark put straight into the store, as an earlier ceremony would have left it. */
async function seed(email: string, kind: MarkKind = "signature") {
  await saveSignature(db, {
    email, kind, png: PNG_1PX, mode: "draw", verifiedAt: new Date(),
    originDocumentId: "doc_none", originRecipientId: "rcp_none",
  });
}

describe("forgetSignature (consent withdrawal, called by scripts/erase-recipient.ts)", () => {
  it("hard-deletes the row and its image for that mailbox only, and a second call is a no-op", async () => {
    const run = Date.now();
    const mine = `Forget.Me+${run}@example.com`;
    const other = `keep.me+${run}@example.com`;
    for (const email of [mine, other]) await seed(email);
    const saved = await findSavedSignature(db, mine, "signature");
    expect(saved).not.toBeNull();
    expect(await objectExists(saved!.imageKey)).toBe(true);

    expect(await forgetSignature(db, ` ${mine.toUpperCase()} `)).toBe(true);
    expect(await findSavedSignature(db, mine, "signature")).toBeNull();
    expect(await objectExists(saved!.imageKey)).toBe(false);
    expect(await findSavedSignature(db, other, "signature")).not.toBeNull();

    expect(await forgetSignature(db, mine)).toBe(false);
    await db.delete(signatureIdentities).where(eq(signatureIdentities.subjectDigest, subjectDigest(other)));
  });

  it("a mailbox keeps one mark of each kind: one kind is deleted alone, and an erasure takes both", async () => {
    const email = `both+${Date.now()}@example.com`;
    await seed(email, "signature");
    await seed(email, "initials");
    await seed(email, "initials"); // a second save replaces, it does not add a row
    expect(await savedMarks(db, email)).toEqual({ signature: true, initials: true });

    expect(await forgetSignature(db, email, "initials")).toBe(true);
    expect(await savedMarks(db, email)).toEqual({ signature: true, initials: false });

    await seed(email, "initials");
    expect(await forgetSignature(db, email)).toBe(true);
    expect(await savedMarks(db, email)).toEqual({ signature: false, initials: false });
  });
});

const meta = { ip: "203.0.113.5", userAgent: "vitest" };

const NONE = { signature: false, initials: false };

/** One sent document with one signer and one required field: a signature, or initials. */
async function sentDoc(email: string, opts: { otpRequired?: boolean; field?: MarkKind } = {}) {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const { id } = await createDocument(db, {
    ownerId: null,
    title: "NDA",
    pdf: { bytes: Buffer.from(await pdf.save()), filename: "nda.pdf" },
  });
  if (opts.otpRequired) await db.update(documents).set({ otpRequired: true }).where(eq(documents.id, id));
  const signer = await addRecipient(db, id, { name: "Sam Signer", email, role: "signer" });
  const field = await addField(db, id, {
    recipientId: signer.id, type: opts.field ?? "signature", page: 1, x: 0.1, y: 0.1, w: 0.25, h: 0.05, required: true,
  });
  await sendDocument(db, id);
  return { docId: id, token: signer.signingToken!, fieldId: field.id };
}

async function active(token: string, accountEmail?: string) {
  const state = await loadCeremony(db, token, undefined, accountEmail);
  if (state.kind !== "active") throw new Error("expected an active ceremony");
  return state;
}

describe("a signature saved once is offered on the next document", () => {
  it("a signer signed in at their own address saves a drawn signature with no code, and reuses it", async () => {
    const email = `sam+${Date.now()}@example.com`;
    // The account's spelling of the address need not match the sender's.
    const signedIn = { ...meta, accountEmail: ` ${email.toUpperCase()} ` };

    const first = await sentDoc(email);
    expect(await active(first.token)).toMatchObject({ mailboxProven: false, saved: NONE });
    expect(await active(first.token, signedIn.accountEmail)).toMatchObject({
      otpRequired: false,
      mailboxProven: true,
      saved: NONE,
    });
    await acceptConsent(db, first.token, meta);

    // The link alone proves nothing: whoever holds it cannot seed a mark.
    await expect(
      adoptSignature(db, first.token, { mode: "draw", png: PNG_1PX, remember: true }, meta),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(await findSavedSignature(db, email, "signature")).toBeNull();

    await adoptSignature(db, first.token, { mode: "draw", png: PNG_1PX, remember: true }, signedIn);
    expect(await findSavedSignature(db, email, "signature")).toMatchObject({ adoptMode: "draw" });
    const remembered = (await listEvents(db, first.docId)).find((e) => e.type === "signature_remembered")!;
    expect(remembered.payload).toMatchObject({ kind: "signature", provedBy: "account" });

    const second = await sentDoc(email);
    // Told to the signer's own session only; a forwarded link learns nothing.
    expect(await active(second.token)).toMatchObject({ mailboxProven: false, saved: NONE });
    expect(await active(second.token, signedIn.accountEmail)).toMatchObject({
      mailboxProven: true,
      saved: { signature: true, initials: false },
    });
    await acceptConsent(db, second.token, meta);
    await expect(adoptSavedSignature(db, second.token, meta)).rejects.toBeInstanceOf(ValidationError);

    await adoptSavedSignature(db, second.token, signedIn);
    await insertField(db, second.token, { fieldId: second.fieldId }, signedIn);
    const [signed] = await db.select().from(fields).where(eq(fields.id, second.fieldId));
    expect(await getObject(signed.signatureImageKey!)).toEqual(PNG_1PX);

    const events = await listEvents(db, second.docId);
    expect(events.find((e) => e.type === "signature_reused")!.payload).toMatchObject({
      mode: "draw",
      provedBy: "account",
    });
    // A reuse is never recorded as a fresh adoption.
    expect(events.map((e) => e.type)).not.toContain("signature_adopted");
    expect(await verifyChain(db, second.docId)).toEqual({ ok: true });

    await forgetSignature(db, email);
  });

  it("an account at another address proves nothing: a sender signing in person is not the signer", async () => {
    const email = `client+${Date.now()}@example.com`;
    await seed(email);
    const sender = { ...meta, accountEmail: "sender@example.com" };

    const { token } = await sentDoc(email);
    expect(await active(token, sender.accountEmail)).toMatchObject({ mailboxProven: false, saved: NONE });
    await acceptConsent(db, token, meta);
    await expect(adoptSavedSignature(db, token, sender)).rejects.toBeInstanceOf(ValidationError);
    await expect(
      adoptSignature(db, token, { mode: "draw", png: PNG_1PX, remember: true }, sender),
    ).rejects.toBeInstanceOf(ValidationError);
    // Nor may they delete it.
    await expect(forgetSavedMark(db, token, "signature", sender)).rejects.toBeInstanceOf(ValidationError);
    expect(await findSavedSignature(db, email, "signature")).not.toBeNull();

    await forgetSignature(db, email);
  });

  it("verifying a code names the saved signature in its answer, so the page that asked can offer it", async () => {
    const email = `otp+${Date.now()}@example.com`;
    await seed(email);

    const { docId, token } = await sentDoc(email, { otpRequired: true });
    expect(await active(token)).toMatchObject({ mailboxProven: false, saved: NONE });

    await requestOtp(db, token);
    const [mail] = await db
      .select()
      .from(jobOutbox)
      .where(dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'documentId' = ${docId} and ${jobOutbox.payload}->>'emailType' = 'otp_code'`);
    const code = /\b(\d{6})\b/.exec(String((mail.payload as { text: string }).text))![1];

    const wrong = code === "000000" ? "000001" : "000000";
    const signatureOnly = { signature: true, initials: false };
    expect(await submitOtp(db, token, wrong)).toEqual({ verified: false, saved: NONE });
    expect(await submitOtp(db, token, code)).toEqual({ verified: true, saved: signatureOnly });
    expect(await active(token)).toMatchObject({ mailboxProven: true, saved: signatureOnly });

    await acceptConsent(db, token, meta);
    await adoptSavedSignature(db, token, meta);
    const reused = (await listEvents(db, docId)).find((e) => e.type === "signature_reused")!;
    expect(reused.payload).toMatchObject({ provedBy: "code" });

    await forgetSignature(db, email);
  });

  it("initials are kept too, apart from the signature, and applied to each initials field", async () => {
    const email = `ini+${Date.now()}@example.com`;
    const signedIn = { ...meta, accountEmail: email };

    const first = await sentDoc(email, { field: "initials" });
    await acceptConsent(db, first.token, meta);
    const inline = { fieldId: first.fieldId, signaturePng: PNG_1PX, signatureMode: "draw" as const };
    // The link alone may initial the document, and may not seed a mark.
    await expect(insertField(db, first.token, { ...inline, remember: true }, meta)).rejects.toBeInstanceOf(
      ValidationError,
    );
    await insertField(db, first.token, { ...inline, remember: true }, signedIn);
    expect(await savedMarks(db, email)).toEqual({ signature: false, initials: true });
    const remembered = (await listEvents(db, first.docId)).find((e) => e.type === "signature_remembered")!;
    expect(remembered.payload).toMatchObject({ kind: "initials", provedBy: "account" });

    const second = await sentDoc(email, { field: "initials" });
    expect(await active(second.token, email)).toMatchObject({ saved: { signature: false, initials: true } });
    await acceptConsent(db, second.token, meta);
    await expect(
      insertField(db, second.token, { fieldId: second.fieldId, saved: true }, meta),
    ).rejects.toBeInstanceOf(ValidationError);

    await insertField(db, second.token, { fieldId: second.fieldId, saved: true }, signedIn);
    const [initialled] = await db.select().from(fields).where(eq(fields.id, second.fieldId));
    expect(await getObject(initialled.signatureImageKey!)).toEqual(PNG_1PX);
    const events = await listEvents(db, second.docId);
    expect(events.find((e) => e.type === "signature_reused")!.payload).toMatchObject({
      kind: "initials",
      provedBy: "account",
    });
    expect(events.map((e) => e.type)).not.toContain("signature_adopted");
    expect(await verifyChain(db, second.docId)).toEqual({ ok: true });

    // Saved initials are not a saved signature: a signature field is not offered them.
    const third = await sentDoc(email);
    await acceptConsent(db, third.token, meta);
    await expect(adoptSavedSignature(db, third.token, signedIn)).rejects.toBeInstanceOf(ValidationError);

    await forgetSignature(db, email);
  });

  it("a signature made from a photo is kept like a drawn one, and the chain still says it was a photo", async () => {
    const email = `photo+${Date.now()}@example.com`;
    const signedIn = { ...meta, accountEmail: email };

    const first = await sentDoc(email);
    await acceptConsent(db, first.token, meta);
    await adoptSignature(db, first.token, { mode: "upload", png: PNG_1PX, remember: true }, signedIn);
    expect(await findSavedSignature(db, email, "signature")).toMatchObject({ adoptMode: "upload" });

    const second = await sentDoc(email);
    await acceptConsent(db, second.token, meta);
    await adoptSavedSignature(db, second.token, signedIn);
    const reused = (await listEvents(db, second.docId)).find((e) => e.type === "signature_reused")!;
    expect(reused.payload).toMatchObject({ kind: "signature", mode: "upload", provedBy: "account" });
    expect(await verifyChain(db, second.docId)).toEqual({ ok: true });

    await forgetSignature(db, email);
  });

  it("the signer deletes a saved mark from a ceremony: that kind only, once, and it is in the chain", async () => {
    const email = `del+${Date.now()}@example.com`;
    const signedIn = { ...meta, accountEmail: email };
    await seed(email, "signature");
    await seed(email, "initials");
    const kept = await findSavedSignature(db, email, "signature");

    // Before consenting to this document: withdrawing consent does not wait on signing.
    const { docId, token } = await sentDoc(email);
    await expect(forgetSavedMark(db, token, "signature", meta)).rejects.toBeInstanceOf(ValidationError);

    expect(await forgetSavedMark(db, token, "signature", signedIn)).toEqual({ deleted: true });
    expect(await objectExists(kept!.imageKey)).toBe(false);
    expect(await active(token, email)).toMatchObject({ saved: { signature: false, initials: true } });
    expect(await forgetSavedMark(db, token, "signature", signedIn)).toEqual({ deleted: false });

    const forgotten = (await listEvents(db, docId)).filter((e) => e.type === "signature_forgotten");
    expect(forgotten).toHaveLength(1);
    expect(forgotten[0].payload).toMatchObject({ kind: "signature" });
    expect(await verifyChain(db, docId)).toEqual({ ok: true });

    await forgetSignature(db, email);
  });
});
