import { afterAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, sql as dsql } from "drizzle-orm";
import { verifyChain } from "@/lib/audit/log";
import { db } from "@/lib/db/client";
import { artifactRevisions, documents, jobOutbox, users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient, getRecipient, type RecipientRow } from "@/lib/documents/recipients";
import { createDocument, sendDocument, updateSendSettings } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { newId } from "@/lib/ids";
import { buildCertificateData } from "@/lib/seal/certificate";
import { runTerminalSeal } from "@/lib/seal/pipeline";
import {
  acceptConsent,
  acknowledgeCeremony,
  approveCeremony,
  completeCeremony,
  declineCeremony,
  insertField,
  loadCeremony,
  recordViewed,
  submitAccessCode,
} from "./actions";
import { OtpRequiredError, TurnError, ValidationError } from "./errors";

/**
 * Approvers and viewers: no fields, a turn like a signer's, and a finishing
 * act of their own (recipient_approved / recipient_acknowledged).
 */

const meta = { ip: "203.0.113.5", userAgent: "vitest" };
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const ownerIds: string[] = [];
afterAll(async () => {
  for (const id of ownerIds) {
    await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, id));
    await db.delete(users).where(eq(users.id, id));
  }
});

async function makeOwner(): Promise<string> {
  const id = newId("usr");
  await db.insert(users).values({ id, email: `owner-${id}@x.com`, name: "Olive Owner", passwordHash: "x" });
  ownerIds.push(id);
  return id;
}

async function makeDoc(ordering: "parallel" | "sequential", ownerId: string | null = null) {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const { id } = await createDocument(db, {
    ownerId,
    title: "Roles NDA",
    pdf: { bytes: Buffer.from(await pdf.save()), filename: "nda.pdf" },
  });
  if (ordering === "sequential")
    await db.update(documents).set({ ordering }).where(eq(documents.id, id));
  return id;
}

let slot = 0;
async function sigField(docId: string, recipientId: string) {
  return addField(db, docId, {
    recipientId, type: "signature", page: 1, x: 0.1, y: 0.05 + 0.06 * (slot++ % 15), w: 0.25, h: 0.05, required: true,
  });
}

async function emails(docId: string, emailType: string) {
  const jobs = await db
    .select()
    .from(jobOutbox)
    .where(dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'documentId' = ${docId}`)
    // The order they were queued in. Without it Postgres returns heap order, which an update to a row can change,
    // and the turn assertions below read the second email as the next recipient's.
    .orderBy(jobOutbox.createdAt, jobOutbox.id);
  return jobs.filter((j) => j.payload.emailType === emailType);
}

async function consent(r: RecipientRow) {
  await loadCeremony(db, r.signingToken!);
  await recordViewed(db, r.signingToken!, meta);
  await acceptConsent(db, r.signingToken!, meta);
}

async function sign(r: RecipientRow, fieldId: string) {
  await consent(r);
  await insertField(db, r.signingToken!, { fieldId, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
  await completeCeremony(db, r.signingToken!, meta);
}

describe("approver and viewer roles", () => {
  it("1. sequential: signer, then approver, then viewer; each invited only after the one before finishes", async () => {
    const docId = await makeDoc("sequential");
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer", orderIndex: 1 });
    const grace = await addRecipient(db, docId, { name: "Grace", email: "grace@x.com", role: "approver", orderIndex: 2 });
    const vera = await addRecipient(db, docId, { name: "Vera", email: "vera@x.com", role: "viewer", orderIndex: 3 });
    const cee = await addRecipient(db, docId, { name: "Cee", email: "cee@x.com", role: "cc" });
    expect(grace.signingToken).toMatch(/^sgn_/);
    expect(vera.signingToken).toMatch(/^sgn_/);
    expect(cee.signingToken).toBeNull();
    const sig = await sigField(docId, ada.id);
    await sendDocument(db, docId);

    // Only the first stage is invited; the others wait.
    expect((await getRecipient(db, grace.id))!.sentAt).toBeNull();
    expect((await loadCeremony(db, grace.signingToken!)).kind).toBe("waiting");
    expect((await loadCeremony(db, vera.signingToken!)).kind).toBe("waiting");
    await expect(approveCeremony(db, grace.signingToken!, meta)).rejects.toBeInstanceOf(TurnError);

    await sign(ada, sig.id);
    expect((await getRecipient(db, grace.id))!.sentAt).not.toBeNull();
    expect((await getRecipient(db, vera.id))!.sentAt).toBeNull();
    const turn1 = await emails(docId, "your_turn");
    expect(turn1.map((j) => j.payload.to)).toEqual(["grace@x.com"]);
    expect(String(turn1[0].payload.subject)).toBe("Your turn to approve: Roles NDA");

    const state = await loadCeremony(db, grace.signingToken!);
    expect(state.kind).toBe("active");

    await consent(grace);
    await approveCeremony(db, grace.signingToken!, meta);
    expect((await getRecipient(db, vera.id))!.sentAt).not.toBeNull();
    const turn2 = await emails(docId, "your_turn");
    expect(turn2.map((j) => j.payload.to)).toEqual(["grace@x.com", "vera@x.com"]);
    expect(String(turn2[1].payload.subject)).toBe("Your turn to review: Roles NDA");
    // The document is not complete until the viewer has acknowledged.
    expect((await db.select().from(documents).where(eq(documents.id, docId)))[0].completedAt).toBeNull();

    await consent(vera);
    await acknowledgeCeremony(db, vera.signingToken!, meta);
    const [doc] = await db.select().from(documents).where(eq(documents.id, docId));
    expect(doc.completedAt).not.toBeNull();

    const types = (await listEvents(db, docId)).map((e) => e.type);
    expect(types).toContain("recipient_approved");
    expect(types).toContain("recipient_acknowledged");
    expect(types.filter((t) => t === "recipient_completed")).toHaveLength(1); // the signer only
    expect(types.at(-1)).toBe("completed");
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("2. parallel: a viewer who has not acknowledged holds the document open", async () => {
    const docId = await makeDoc("parallel");
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    const vera = await addRecipient(db, docId, { name: "Vera", email: "vera@x.com", role: "viewer" });
    const sig = await sigField(docId, ada.id);
    await sendDocument(db, docId);
    expect((await emails(docId, "invite")).map((j) => j.payload.subject).sort()).toEqual([
      "Review requested: Roles NDA",
      "Signature requested: Roles NDA",
    ]);

    await sign(ada, sig.id);
    const [mid] = await db.select().from(documents).where(eq(documents.id, docId));
    expect(mid.completedAt).toBeNull();

    // Acknowledging needs the consent step first, like every act in the ceremony.
    await loadCeremony(db, vera.signingToken!);
    await expect(acknowledgeCeremony(db, vera.signingToken!, meta)).rejects.toThrow(/consent/i);

    await consent(vera);
    expect(await acknowledgeCeremony(db, vera.signingToken!, meta)).toEqual({ already: false, complete: true });
    expect(await acknowledgeCeremony(db, vera.signingToken!, meta)).toEqual({ already: true, complete: true });
    const [done] = await db.select().from(documents).where(eq(documents.id, docId));
    expect(done.completedAt).not.toBeNull();
    const acks = (await listEvents(db, docId)).filter((e) => e.type === "recipient_acknowledged");
    expect(acks).toHaveLength(1);
  });

  it("3. a link only does what its role does", async () => {
    const docId = await makeDoc("parallel");
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    const grace = await addRecipient(db, docId, { name: "Grace", email: "grace@x.com", role: "approver" });
    const vera = await addRecipient(db, docId, { name: "Vera", email: "vera@x.com", role: "viewer" });
    await sigField(docId, ada.id);
    await sendDocument(db, docId);
    for (const r of [grace, vera]) await consent(r);
    await consent(ada);

    await expect(completeCeremony(db, grace.signingToken!, meta)).rejects.toBeInstanceOf(ValidationError);
    await expect(acknowledgeCeremony(db, grace.signingToken!, meta)).rejects.toBeInstanceOf(ValidationError);
    await expect(approveCeremony(db, vera.signingToken!, meta)).rejects.toBeInstanceOf(ValidationError);
    // A signer cannot dodge their required field through the approval route.
    await expect(approveCeremony(db, ada.signingToken!, meta)).rejects.toBeInstanceOf(ValidationError);
    expect((await getRecipient(db, ada.id))!.completedAt).toBeNull();
  });

  it("4. fields cannot be assigned to an approver or a viewer, and a document needs a signer", async () => {
    const docId = await makeDoc("parallel");
    const grace = await addRecipient(db, docId, { name: "Grace", email: "grace@x.com", role: "approver" });
    const vera = await addRecipient(db, docId, { name: "Vera", email: "vera@x.com", role: "viewer" });
    for (const r of [grace, vera])
      await expect(sigField(docId, r.id)).rejects.toThrow(/signer recipients/);
    await expect(sendDocument(db, docId)).rejects.toThrow(/at least one signer/);
    // A role with no fields is not "a recipient with no fields".
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    await sigField(docId, ada.id);
    await sendDocument(db, docId);
  });

  it("5. an approver can decline (the existing path); a viewer cannot", async () => {
    const docId = await makeDoc("parallel");
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    const grace = await addRecipient(db, docId, { name: "Grace", email: "grace@x.com", role: "approver" });
    const vera = await addRecipient(db, docId, { name: "Vera", email: "vera@x.com", role: "viewer" });
    await sigField(docId, ada.id);
    await sendDocument(db, docId);

    await expect(
      declineCeremony(db, vera.signingToken!, { reason: "no" }, meta),
    ).rejects.toBeInstanceOf(ValidationError);
    await declineCeremony(db, grace.signingToken!, { reason: "Numbers are wrong" }, meta);
    const [doc] = await db.select().from(documents).where(eq(documents.id, docId));
    expect(doc.declinedAt).not.toBeNull();
    const declined = (await listEvents(db, docId)).filter((e) => e.type === "declined");
    expect(declined).toHaveLength(1);
    expect(declined[0].payload).toMatchObject({ recipientId: grace.id, reason: "Numbers are wrong" });
  });

  it("6. approver and viewer take part in the signing order set at send", async () => {
    const docId = await makeDoc("sequential");
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    const grace = await addRecipient(db, docId, { name: "Grace", email: "grace@x.com", role: "approver" });
    await sigField(docId, ada.id);
    // The sender reorders: the approver goes first.
    await updateSendSettings(db, docId, { signerOrder: [grace.id, ada.id] });
    await sendDocument(db, docId);
    expect((await getRecipient(db, grace.id))!.sentAt).not.toBeNull();
    expect((await getRecipient(db, ada.id))!.sentAt).toBeNull();
    expect((await loadCeremony(db, ada.signingToken!)).kind).toBe("waiting");
  });

  it("6b. an approver and a viewer with an access code pass the code gate before acting", async () => {
    const docId = await makeDoc("parallel");
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    const grace = await addRecipient(db, docId, {
      name: "Grace", email: "grace@x.com", role: "approver", accessCode: "Blue-Otter-42",
    });
    const vera = await addRecipient(db, docId, {
      name: "Vera", email: "vera@x.com", role: "viewer", accessCode: "Green-Fox-77",
    });
    expect(grace.authMethod).toBe("email_link_code");
    await sigField(docId, ada.id);
    await sendDocument(db, docId);

    const s = (r: RecipientRow) => ({ ...meta, otpSession: `cer_${r.id}` });
    // Without the code nothing is allowed, consent included.
    await expect(acceptConsent(db, grace.signingToken!, s(grace))).rejects.toBeInstanceOf(OtpRequiredError);
    await expect(approveCeremony(db, grace.signingToken!, s(grace))).rejects.toBeInstanceOf(OtpRequiredError);
    await expect(acknowledgeCeremony(db, vera.signingToken!, s(vera))).rejects.toBeInstanceOf(OtpRequiredError);

    expect(await submitAccessCode(db, grace.signingToken!, "Blue-Otter-42", s(grace).otpSession)).toEqual({ verified: true });
    await acceptConsent(db, grace.signingToken!, s(grace));
    // A code verified in one browser session does not carry to another.
    await expect(approveCeremony(db, grace.signingToken!, { ...meta, otpSession: "cer_other" })).rejects.toBeInstanceOf(OtpRequiredError);
    expect(await approveCeremony(db, grace.signingToken!, s(grace))).toEqual({ already: false, complete: false });

    expect(await submitAccessCode(db, vera.signingToken!, "Green-Fox-77", s(vera).otpSession)).toEqual({ verified: true });
    await acceptConsent(db, vera.signingToken!, s(vera));
    expect(await acknowledgeCeremony(db, vera.signingToken!, s(vera))).toEqual({ already: false, complete: false });
  });

  it("7. the sealed document and certificate carry the approval and the acknowledgement", async () => {
    const owner = await makeOwner();
    const docId = await makeDoc("sequential", owner);
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer", orderIndex: 1 });
    const grace = await addRecipient(db, docId, { name: "Grace", email: "grace@x.com", role: "approver", orderIndex: 2 });
    const vera = await addRecipient(db, docId, { name: "Vera", email: "vera@x.com", role: "viewer", orderIndex: 3 });
    const sig = await sigField(docId, ada.id);
    await sendDocument(db, docId);
    await sign(ada, sig.id);
    await consent(grace);
    await approveCeremony(db, grace.signingToken!, { ip: "198.51.100.7", userAgent: "approver-ua" });
    await consent(vera);
    await acknowledgeCeremony(db, vera.signingToken!, { ip: "192.0.2.9", userAgent: "viewer-ua" });

    await runTerminalSeal(db, docId);
    const revs = await db.select().from(artifactRevisions).where(eq(artifactRevisions.documentId, docId));
    expect(revs).toHaveLength(1);
    expect(await verifyChain(db, docId)).toEqual({ ok: true });

    const cert = await buildCertificateData(db, docId, { vtoken: "vtk_roles", resultSha256: "ab".repeat(32) });
    expect(cert.recipients.map((r) => [r.name, r.roleLabel])).toEqual([
      ["Ada", "Signer"],
      ["Grace", "Approver"],
      ["Vera", "Viewer"],
    ]);
    // The act is cited with the same IP and user agent a signature's is.
    const graceCard = cert.recipients.find((r) => r.name === "Grace")!;
    expect(graceCard.ip).toBe("198.51.100.7");
    expect(graceCard.userAgent).toBe("approver-ua");
    const texts = cert.events.map((e) => e.text);
    expect(texts).toContain("Approved by grace@x.com");
    expect(texts).toContain("Document acknowledged as read by vera@x.com");
  });
});
