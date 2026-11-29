import { describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq } from "drizzle-orm";
import {
  acceptConsent,
  completeCeremony,
  declineCeremony,
  insertField,
  loadCeremony,
  recordViewed,
  requestOtp,
  submitOtp,
} from "@/lib/ceremony/actions";
import { db } from "@/lib/db/client";
import { documents, jobOutbox } from "@/lib/db/schema";
import { addField, type FieldType } from "@/lib/documents/fields";
import { addRecipient, editRecipient, getRecipient } from "@/lib/documents/recipients";
import { createDocument, sendDocument, voidDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { sql as dsql } from "drizzle-orm";
import { buildCertificateData } from "./certificate";

/**
 * §7 contract: every certificate value derives from the audit log — via a
 * REAL ceremony (real services, real events), never hand-inserted rows.
 */

const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const IOS_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const adaMeta = { ip: "203.0.113.5", userAgent: CHROME_UA };
const bobMeta = { ip: "198.51.100.7", userAgent: IOS_UA };

const CERT_ARGS = { vtoken: "vtk_certificate_int", resultSha256: "ab".repeat(32) };
const SENDER = { name: "Sam Sender", email: "sam@x.com" };

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function makeDoc(): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: null,
    title: "Certificate NDA",
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
    actor: SENDER,
  });
  return id;
}

let fieldSlot = 0;
async function makeField(docId: string, recipientId: string, type: FieldType, label?: string) {
  const y = 0.05 + 0.06 * (fieldSlot++ % 15);
  return addField(db, docId, {
    recipientId, type, page: 1, x: 0.1, y, w: 0.25, h: 0.05, required: true, label,
  });
}

async function otpCodeFor(docId: string, email: string): Promise<string> {
  const jobs = await db
    .select()
    .from(jobOutbox)
    .where(dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'documentId' = ${docId}`);
  const mail = jobs.filter((j) => j.payload.emailType === "otp_code" && j.payload.to === email).at(-1)!;
  return /\b(\d{6})\b/.exec(String(mail.payload.text))![1];
}

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

describe("buildCertificateData", () => {
  it("derives party blocks and the event log from the chain", async () => {
    const docId = await makeDoc();
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    let bob = await addRecipient(db, docId, {
      name: "Bob", email: "bob@x.com", role: "signer", authMethod: "email_link_otp",
    });
    await addRecipient(db, docId, { name: "Cee", email: "cee@x.com", role: "cc" });
    const adaTitle = await makeField(docId, ada.id, "text", "Title");
    const adaSig = await makeField(docId, ada.id, "signature");
    const bobSig = await makeField(docId, bob.id, "signature");
    await sendDocument(db, docId, SENDER);

    // Ada: plain email-link ceremony with an explicit render beacon.
    await loadCeremony(db, ada.signingToken!);
    await recordViewed(db, ada.signingToken!, adaMeta);
    await acceptConsent(db, ada.signingToken!, adaMeta);
    await insertField(db, ada.signingToken!, { fieldId: adaTitle.id, value: "Countess" }, adaMeta);
    await insertField(db, ada.signingToken!, { fieldId: adaSig.id, signaturePng: PNG_1PX, signatureMode: "type" }, adaMeta);
    await completeCeremony(db, ada.signingToken!, adaMeta);

    // Contact edit before Bob views: recipient_updated + token rotation + re-send.
    await editRecipient(db, bob.id, { name: "Robert", email: "robert@x.com" }, SENDER);
    bob = (await getRecipient(db, bob.id))!;
    expect(bob.signingToken).not.toBeNull();

    // Bob: OTP step-up on the ROTATED token; consent doubles as the render beacon.
    await loadCeremony(db, bob.signingToken!);
    await requestOtp(db, bob.signingToken!);
    await submitOtp(db, bob.signingToken!, await otpCodeFor(docId, "robert@x.com"));
    await acceptConsent(db, bob.signingToken!, bobMeta);
    await insertField(db, bob.signingToken!, { fieldId: bobSig.id, signaturePng: PNG_1PX, signatureMode: "type" }, bobMeta);
    await completeCeremony(db, bob.signingToken!, bobMeta);

    const data = await buildCertificateData(db, docId, CERT_ARGS);
    const events = await listEvents(db, docId);
    const [docRow] = await db.select().from(documents).where(eq(documents.id, docId));

    // Document block.
    expect(data.documentId).toBe(docId);
    expect(data.title).toBe("Certificate NDA");
    expect(data.filename).toBe("nda.pdf");
    expect(data.status).toBe("completed");
    expect(data.testMode).toBe(false);
    expect(data.outcomeReason).toBeNull();
    expect(data.originalSha256).toBe(docRow.sourceSha256);
    expect(data.resultSha256).toBe(CERT_ARGS.resultSha256);
    expect(data.verifyUrl).toBe(`http://localhost:3000/verify/${CERT_ARGS.vtoken}`);
    expect(data.generatedAt).toBeInstanceOf(Date);

    // Party blocks: signers first, CC last.
    expect(data.recipients).toHaveLength(3);
    expect(data.recipients.at(-1)!.roleLabel).toBe("CC");
    const cardA = data.recipients.find((r) => r.email === "ada@x.com")!;
    const cardB = data.recipients.find((r) => r.email === "robert@x.com")!;
    const cardC = data.recipients.find((r) => r.email === "cee@x.com")!;

    // Ada: no OTP was exercised, so verification is stated false, not implied.
    expect(cardA.roleLabel).toBe("Signer");
    expect(cardA.name).toBe("Ada");
    expect(cardA.emailVerified).toBe(false);
    expect(cardA.ip).toBe(adaMeta.ip);
    expect(cardA.userAgent).toBe(CHROME_UA);
    // Values come from field_completed, labels from the field row.
    expect(cardA.fieldValues).toEqual([{ label: "Title", value: "Countess" }]);
    // Signature fields never leak their storage key as a printed value.
    expect(cardA.signatures).toEqual([{ label: "signature", png: PNG_1PX }]);

    // Bob: OTP stepped up, so the block states Verified.
    expect(cardB.name).toBe("Robert");
    expect(cardB.emailVerified).toBe(true);
    expect(cardB.ip).toBe(bobMeta.ip);
    expect(cardB.userAgent).toBe(IOS_UA);
    expect(cardB.fieldValues).toEqual([]);
    expect(cardB.signatures).toHaveLength(1);

    // CC: identity only — no ceremony evidence of any kind exists for it.
    expect(cardC.roleLabel).toBe("CC");
    expect(cardC.name).toBe("Cee");
    expect(cardC.emailVerified).toBeNull();
    expect(cardC.ip).toBeNull();
    expect(cardC.userAgent).toBeNull();
    expect(cardC.fieldValues).toEqual([]);
    expect(cardC.signatures).toEqual([]);

    // Event log: chain order, one row per event, per-field churn excluded.
    const logged = events.filter((e) => e.type !== "field_completed" && e.type !== "field_cleared");
    expect(data.events).toHaveLength(logged.length);
    expect(data.events.map((e) => e.at.toISOString())).toEqual(
      logged.map((e) => e.createdAt.toISOString()),
    );
    const texts = data.events.map((e) => e.text);
    // Creating and sending are the sender's acts, and the log says whose.
    expect(texts).toContain("Document created by Sam Sender <sam@x.com>");
    expect(texts).toContain("Invitation issued to ada@x.com by Sam Sender <sam@x.com>");
    // So are a contact edit and the re-send it makes.
    expect(texts).toContain("Invitation issued to robert@x.com by Sam Sender <sam@x.com>");
    expect(texts).toContain("Document viewed by ada@x.com");
    expect(texts).toContain("Electronic records consent accepted by ada@x.com");
    expect(texts).toContain("Signing completed by ada@x.com");
    // otp_* carry the signing token, and still resolve to the recipient.
    expect(texts).toContain("Email verified by robert@x.com");
    expect(texts).toContain("Recipient updated by Sam Sender <sam@x.com>: Bob <bob@x.com> → Robert <robert@x.com>");
    expect(texts).toContain("All recipients completed");
    expect(texts.some((t) => t.includes("Field"))).toBe(false);
  });

  it("declined document: the reason reaches both the outcome and the log row", async () => {
    const docId = await makeDoc();
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    await makeField(docId, ada.id, "signature");
    await sendDocument(db, docId);

    await loadCeremony(db, ada.signingToken!);
    await declineCeremony(db, ada.signingToken!, { reason: "Terms unacceptable" }, adaMeta);

    const data = await buildCertificateData(db, docId, CERT_ARGS);

    expect(data.status).toBe("declined");
    expect(data.outcomeReason).toBe("Terms unacceptable");
    expect(data.events.map((e) => e.text)).toContain(
      "Declined by ada@x.com: Terms unacceptable",
    );
    // A send with no actor (as every chain before attribution has) still reads plainly.
    expect(data.events.map((e) => e.text)).toContain("Invitation issued to ada@x.com");
    expect(data.recipients[0].signatures).toEqual([]);
  });

  it("voided document: the log names who voided it", async () => {
    const docId = await makeDoc();
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    await makeField(docId, ada.id, "signature");
    await sendDocument(db, docId);
    await voidDocument(db, docId, { reason: "Changed terms", actor: SENDER });

    const data = await buildCertificateData(db, docId, CERT_ARGS);
    expect(data.events.map((e) => e.text)).toContain("Document voided by Sam Sender <sam@x.com>: Changed terms");
  });
});
