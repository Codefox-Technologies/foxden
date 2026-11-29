import { afterAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, sql as dsql } from "drizzle-orm";
import { verifyChain } from "@/lib/audit/log";
import { db } from "@/lib/db/client";
import { artifactRevisions, documents, jobOutbox, recipientAccessCodes, users } from "@/lib/db/schema";
import { addField, type FieldType } from "@/lib/documents/fields";
import { addRecipient, getRecipient, setRecipientAccessCode } from "@/lib/documents/recipients";
import { createDocument, sendDocument, updateSendSettings } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { ERASED, eraseRecipient } from "@/lib/gdpr/erase-recipient";
import { newId } from "@/lib/ids";
import { RateLimitedError } from "@/lib/rate-limit";
import { buildCertificateData } from "@/lib/seal/certificate";
import { runTerminalSeal } from "@/lib/seal/pipeline";
import {
  acceptConsent,
  adoptSignature,
  completeCeremony,
  declineCeremony,
  delegateCeremony,
  insertField,
  loadCeremony,
  recordViewed,
  requestOtp,
  submitAccessCode,
  submitOtp,
} from "./actions";
import { InvalidStateError, NotFoundError, OtpRequiredError, ValidationError } from "./errors";

const adaMeta = { ip: "203.0.113.5", userAgent: "ada-browser" };
const deeMeta = { ip: "198.51.100.9", userAgent: "dee-browser" };

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

const ownerIds: string[] = [];
async function makeOwner(): Promise<{ id: string; email: string }> {
  const id = newId("usr");
  const email = `owner-${id}@x.com`;
  await db.insert(users).values({ id, email, name: "Olive Owner", passwordHash: "x" });
  ownerIds.push(id);
  return { id, email };
}

// The auth suite bootstraps against an EMPTY users table: leave it as found.
afterAll(async () => {
  for (const id of ownerIds) {
    await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, id));
    await db.delete(users).where(eq(users.id, id));
  }
});

async function makeDoc(
  opts: { allow?: boolean; testMode?: boolean; ownerId?: string | null } = {},
): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: opts.ownerId ?? null,
    title: "Delegation NDA",
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  await updateSendSettings(db, id, { signersMayDelegate: opts.allow ?? true });
  if (opts.testMode) await db.update(documents).set({ testMode: true }).where(eq(documents.id, id));
  return id;
}

let slot = 0;
async function makeField(docId: string, recipientId: string, type: FieldType, extra = {}) {
  const y = 0.05 + 0.06 * (slot++ % 15);
  return addField(db, docId, {
    recipientId, type, page: 1, x: 0.1, y, w: 0.25, h: 0.05, required: true, ...extra,
  });
}

async function mail(docId: string, emailType: string) {
  const jobs = await db
    .select()
    .from(jobOutbox)
    .where(dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'documentId' = ${docId}`);
  return jobs.filter((j) => j.payload.emailType === emailType);
}

async function otpCodeFor(docId: string, email: string): Promise<string> {
  const m = (await mail(docId, "otp_code")).filter((j) => j.payload.to === email).at(-1)!;
  return /\b(\d{6})\b/.exec(String(m.payload.text))![1];
}

const dee = { name: "Dee Delegate", email: "dee@x.com", reason: "I am on leave, Dee signs for our team" };

describe("signer delegation", () => {
  it("delegate, then the delegate signs and the document seals; the old link refuses", async () => {
    const owner = await makeOwner();
    const docId = await makeDoc({ ownerId: owner.id });
    // OTP method on the row: the delegate must meet the same step-up.
    const ada = await addRecipient(db, docId, {
      name: "Ada", email: "ada@x.com", role: "signer", authMethod: "email_link_otp",
    });
    const sig = await makeField(docId, ada.id, "signature");
    await sendDocument(db, docId);
    const oldToken = ada.signingToken!;

    // Ada opens it, proves her mailbox, and decides it is not hers to sign.
    const before = await loadCeremony(db, oldToken);
    expect(before.kind === "active" && before.canDelegate).toBe(true);
    await recordViewed(db, oldToken, adaMeta);
    // Delegating is a mutation by Ada: it needs her mailbox proved first.
    await expect(delegateCeremony(db, oldToken, dee, adaMeta)).rejects.toBeInstanceOf(OtpRequiredError);
    await requestOtp(db, oldToken);
    await submitOtp(db, oldToken, await otpCodeFor(docId, "ada@x.com"), "ada-session");
    await delegateCeremony(db, oldToken, dee, { ...adaMeta, otpSession: "ada-session" });

    // The same row now belongs to Dee, with a new credential and a clean slate.
    const row = (await getRecipient(db, ada.id))!;
    expect(row).toMatchObject({
      id: ada.id, name: "Dee Delegate", email: "dee@x.com", authMethod: "email_link_otp",
      openedAt: null, viewedAt: null, reminderCount: 0, delegatedFrom: "Ada <ada@x.com>",
    });
    expect(row.signingToken).not.toBe(oldToken);
    expect(row.sentAt).not.toBeNull();

    // The old link is dead for every action; the old OTP does not carry over.
    await expect(loadCeremony(db, oldToken)).rejects.toBeInstanceOf(NotFoundError);
    await expect(acceptConsent(db, oldToken, adaMeta)).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      delegateCeremony(db, oldToken, { ...dee, email: "eve@x.com" }, adaMeta),
    ).rejects.toBeInstanceOf(NotFoundError);

    // One transaction's worth of evidence: the event, then the new invite.
    const events = await listEvents(db, docId);
    const delegated = events.filter((e) => e.type === "recipient_delegated");
    expect(delegated).toHaveLength(1);
    expect(delegated[0].payload).toEqual({
      recipientId: ada.id,
      from: { name: "Ada", email: "ada@x.com" },
      to: { name: "Dee Delegate", email: "dee@x.com" },
      reason: dee.reason,
    });
    expect(delegated[0]).toMatchObject({
      actorEmail: "ada@x.com", authMethod: "email_link_otp", ip: adaMeta.ip,
    });
    const lastSent = events.filter((e) => e.type === "sent").at(-1)!;
    expect(lastSent.payload).toEqual({ recipientId: ada.id, email: "dee@x.com" });

    // Mail: the delegate gets a link with the NEW token; the sender is told.
    const invites = (await mail(docId, "invite")).filter((j) => j.payload.to === "dee@x.com");
    expect(invites).toHaveLength(1);
    expect(String(invites[0].payload.text)).toContain(`/sign/${row.signingToken}`);
    expect(String(invites[0].payload.text)).toContain(dee.reason);
    expect(String(invites[0].payload.text)).not.toContain(oldToken);
    const notices = await mail(docId, "delegation_notice");
    expect(notices).toHaveLength(1);
    expect(notices[0].payload.to).toBe(owner.email);

    // Dee signs: OTP first (same method), then consent, field, completion.
    const token = row.signingToken!;
    const state = await loadCeremony(db, token);
    expect(state.kind).toBe("active");
    await recordViewed(db, token, deeMeta);
    await expect(acceptConsent(db, token, deeMeta)).rejects.toBeInstanceOf(OtpRequiredError);
    await requestOtp(db, token);
    await submitOtp(db, token, await otpCodeFor(docId, "dee@x.com"), "dee-session");
    const deeFull = { ...deeMeta, otpSession: "dee-session" };
    await acceptConsent(db, token, deeFull);
    await adoptSignature(db, token, { mode: "draw", png: PNG_1PX }, deeFull);
    await insertField(db, token, { fieldId: sig.id }, deeFull);
    await completeCeremony(db, token, deeFull);

    // Sealed, chain intact, and the certificate tells the whole story.
    await runTerminalSeal(db, docId);
    const [rev] = await db.select().from(artifactRevisions).where(eq(artifactRevisions.documentId, docId));
    expect(rev.kind).toBe("sealed");
    expect((await verifyChain(db, docId)).ok).toBe(true);

    const cert = await buildCertificateData(db, docId, { vtoken: "vtk_delegate", resultSha256: "ab".repeat(32) });
    const log = cert.events.map((e) => e.text);
    expect(log).toContain(
      `Signing delegated: Ada <ada@x.com> → Dee Delegate <dee@x.com> (reason: ${dee.reason})`,
    );
    // What Ada did before the hand-over stays Ada's; what Dee did is Dee's.
    expect(log).toContain("Document viewed by ada@x.com");
    expect(log).toContain("Document viewed by dee@x.com");
    expect(log).toContain("Signing completed by dee@x.com");
    expect(log).not.toContain("Signing completed by ada@x.com");
    expect(cert.recipients).toHaveLength(1);
    expect(cert.recipients[0]).toMatchObject({
      name: "Dee Delegate", email: "dee@x.com", delegatedFrom: "Ada <ada@x.com>", emailVerified: true,
    });
    expect(cert.recipients[0].signatures).toHaveLength(1);
  });

  it("is refused when the sender has not allowed it, and the door is not drawn", async () => {
    const docId = await makeDoc({ allow: false });
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    await makeField(docId, ada.id, "signature");
    await sendDocument(db, docId);
    const state = await loadCeremony(db, ada.signingToken!);
    expect(state.kind === "active" && state.canDelegate).toBe(false);
    await expect(delegateCeremony(db, ada.signingToken!, dee, adaMeta)).rejects.toBeInstanceOf(
      InvalidStateError,
    );
    expect((await getRecipient(db, ada.id))!.email).toBe("ada@x.com");
  });

  it("is refused once the signer has consented or completed a field, and after a decline", async () => {
    const docId = await makeDoc();
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    const bob = await addRecipient(db, docId, { name: "Bob", email: "bob@x.com", role: "signer" });
    await makeField(docId, ada.id, "signature");
    const bobText = await makeField(docId, bob.id, "text");
    await sendDocument(db, docId);

    await acceptConsent(db, ada.signingToken!, adaMeta);
    const afterConsent = await loadCeremony(db, ada.signingToken!);
    expect(afterConsent.kind === "active" && afterConsent.canDelegate).toBe(false);
    await expect(delegateCeremony(db, ada.signingToken!, dee, adaMeta)).rejects.toThrow(/already started/);

    await acceptConsent(db, bob.signingToken!, adaMeta);
    await insertField(db, bob.signingToken!, { fieldId: bobText.id, value: "hello" }, adaMeta);
    await expect(
      delegateCeremony(db, bob.signingToken!, { ...dee, email: "dee2@x.com" }, adaMeta),
    ).rejects.toBeInstanceOf(InvalidStateError);

    await declineCeremony(db, ada.signingToken!, { reason: "no" }, adaMeta);
    await expect(
      delegateCeremony(db, ada.signingToken!, { ...dee, email: "dee3@x.com" }, adaMeta),
    ).rejects.toBeInstanceOf(InvalidStateError);
    expect((await verifyChain(db, docId)).ok).toBe(true);
  });

  it("a sender prefill does not count as the signer having started", async () => {
    const docId = await makeDoc();
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    await makeField(docId, ada.id, "signature");
    await makeField(docId, ada.id, "text", { readOnly: true, required: false, value: "Fixed term: 12 months" });
    await sendDocument(db, docId); // logs the prefill as a field_completed with no actor
    await delegateCeremony(db, ada.signingToken!, dee, adaMeta);
    expect((await getRecipient(db, ada.id))!.email).toBe("dee@x.com");
  });

  it("refuses an address already on the document and the sender, and rolls nothing back into the row", async () => {
    const owner = await makeOwner();
    const docId = await makeDoc({ ownerId: owner.id });
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    const bob = await addRecipient(db, docId, { name: "Bob", email: "bob@x.com", role: "signer" });
    await addRecipient(db, docId, { name: "Cee", email: "cee@x.com", role: "cc" });
    await makeField(docId, ada.id, "signature");
    await makeField(docId, bob.id, "signature");
    await sendDocument(db, docId);
    const events = (await listEvents(db, docId)).length;

    for (const email of ["BOB@x.com", "cee@x.com", "ada@x.com"])
      await expect(
        delegateCeremony(db, ada.signingToken!, { ...dee, email }, adaMeta),
      ).rejects.toThrow(/already on this document/);
    await expect(
      delegateCeremony(db, ada.signingToken!, { ...dee, email: owner.email }, adaMeta),
    ).rejects.toThrow(/sender is not a signer/);
    await expect(
      delegateCeremony(db, ada.signingToken!, { ...dee, reason: " " }, adaMeta),
    ).rejects.toBeInstanceOf(ValidationError);

    const row = (await getRecipient(db, ada.id))!;
    expect(row).toMatchObject({ email: "ada@x.com", signingToken: ada.signingToken, delegatedAt: null });
    expect((await listEvents(db, docId)).length).toBe(events); // refusals write no evidence
  });

  it("rate-limits a link that keeps trying", async () => {
    const docId = await makeDoc();
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    await makeField(docId, ada.id, "signature");
    await sendDocument(db, docId);
    const bad = { ...dee, email: "ada@x.com" };
    for (let i = 0; i < 5; i++)
      await expect(delegateCeremony(db, ada.signingToken!, bad, adaMeta)).rejects.toBeInstanceOf(ValidationError);
    await expect(delegateCeremony(db, ada.signingToken!, bad, adaMeta)).rejects.toBeInstanceOf(RateLimitedError);
  });

  it("works on a test-mode document, where the mail is queued for the same suppression gate as any other", async () => {
    const docId = await makeDoc({ testMode: true });
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer" });
    await makeField(docId, ada.id, "signature");
    await sendDocument(db, docId);
    await delegateCeremony(db, ada.signingToken!, dee, adaMeta);
    expect((await mail(docId, "invite")).some((j) => j.payload.to === "dee@x.com")).toBe(true);
  });

  it("a GDPR erasure of the delegator scrubs the address the row remembers them by, not the delegate", async () => {
    const docId = await makeDoc();
    const adaEmail = `ada-erase-${Date.now()}@x.com`;
    const ada = await addRecipient(db, docId, { name: "Ada", email: adaEmail, role: "signer" });
    await makeField(docId, ada.id, "signature");
    await sendDocument(db, docId);
    await delegateCeremony(db, ada.signingToken!, dee, adaMeta);

    const result = await eraseRecipient(db, adaEmail);
    expect(result.scope.recipientRows).toBe(1);
    expect(result.chains.every((c) => c.ok)).toBe(true);
    const row = (await getRecipient(db, ada.id))!;
    expect(row.delegatedFrom).toBe(ERASED);
    expect(row.email).toBe("dee@x.com"); // the current holder is not the subject
  });

  it("an access code does not pass to the delegate: it is cleared, the gate fails closed until the sender sets a new one", async () => {
    const owner = await makeOwner();
    const docId = await makeDoc({ ownerId: owner.id });
    const ada = await addRecipient(db, docId, {
      name: "Ada", email: "ada@x.com", role: "signer", accessCode: "Blue-Otter-42",
    });
    const sig = await makeField(docId, ada.id, "signature");
    await sendDocument(db, docId);

    // The delegator must pass the gate herself before she can hand it on.
    await expect(delegateCeremony(db, ada.signingToken!, dee, adaMeta)).rejects.toBeInstanceOf(
      OtpRequiredError,
    );
    expect((await submitAccessCode(db, ada.signingToken!, "Blue-Otter-42", "ada-ac")).verified).toBe(true);
    await delegateCeremony(db, ada.signingToken!, dee, { ...adaMeta, otpSession: "ada-ac" });

    const row = (await getRecipient(db, ada.id))!;
    expect(row.authMethod).toBe("email_link_code"); // still gated
    const stored = await db.select().from(recipientAccessCodes).where(eq(recipientAccessCodes.recipientId, ada.id));
    expect(stored).toHaveLength(0);
    const ev = (await listEvents(db, docId)).find((e) => e.type === "recipient_delegated")!;
    expect((ev.payload as { accessCodeCleared?: boolean }).accessCodeCleared).toBe(true);

    // The old code opens nothing for Dee.
    const token = row.signingToken!;
    expect((await submitAccessCode(db, token, "Blue-Otter-42", "dee-ac")).verified).toBe(false);
    const gated = await loadCeremony(db, token);
    expect(gated.kind === "active" && gated.accessCodeRequired && !gated.accessCodeVerified).toBe(true);
    await expect(acceptConsent(db, token, { ...deeMeta, otpSession: "dee-ac" })).rejects.toBeInstanceOf(
      OtpRequiredError,
    );

    // The sender is told, and a new code opens it.
    const notice = (await mail(docId, "delegation_notice"))[0];
    expect(String(notice.payload.text)).toContain("set a new access code");
    await setRecipientAccessCode(db, ada.id, "Green-Fox-77");
    expect((await submitAccessCode(db, token, "Blue-Otter-42", "dee-ac")).verified).toBe(false);
    expect((await submitAccessCode(db, token, "Green-Fox-77", "dee-ac")).verified).toBe(true);
    const deeFull = { ...deeMeta, otpSession: "dee-ac" };
    await acceptConsent(db, token, deeFull);
    await adoptSignature(db, token, { mode: "draw", png: PNG_1PX }, deeFull);
    await insertField(db, token, { fieldId: sig.id }, deeFull);
    await completeCeremony(db, token, deeFull);
    expect((await verifyChain(db, docId)).ok).toBe(true);
  });

  it("keeps the signing order: a sequential signer's delegate takes the same turn", async () => {
    const docId = await makeDoc();
    await db.update(documents).set({ ordering: "sequential" }).where(eq(documents.id, docId));
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer", orderIndex: 1 });
    const bob = await addRecipient(db, docId, { name: "Bob", email: "bob@x.com", role: "signer", orderIndex: 2 });
    await makeField(docId, ada.id, "signature");
    await makeField(docId, bob.id, "signature");
    await sendDocument(db, docId);
    // Bob's turn has not come: he sees the waiting screen and cannot delegate.
    expect((await loadCeremony(db, bob.signingToken!)).kind).toBe("waiting");
    await expect(
      delegateCeremony(db, bob.signingToken!, { ...dee, email: "bobs-friend@x.com" }, adaMeta),
    ).rejects.toThrow();
    await delegateCeremony(db, ada.signingToken!, dee, adaMeta);
    const row = (await getRecipient(db, ada.id))!;
    expect(row.orderIndex).toBe(1);
    expect((await loadCeremony(db, row.signingToken!)).kind).toBe("active");
  });
});
