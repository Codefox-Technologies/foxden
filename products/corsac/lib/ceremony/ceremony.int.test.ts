import { afterAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, sql as dsql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { verifyChain } from "@/lib/audit/log";
import { documents, fields, jobOutbox, users } from "@/lib/db/schema";
import { MAX_FIELD_VALUE_CHARS } from "@/lib/documents/field-types";
import { addField, type FieldType } from "@/lib/documents/fields";
import { recomputeFromLog } from "@/lib/documents/presented-state";
import { addRecipient, getRecipient, type RecipientRow } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { newId } from "@/lib/ids";
import { OtpLockedError } from "@/lib/otp";
import { RateLimitedError } from "@/lib/rate-limit";
import { getObject } from "@/lib/storage";
import { POST as otpRequestRoute } from "@/app/api/sign/[token]/otp/request/route";
import {
  acceptConsent,
  adoptSignature,
  clearField,
  completeCeremony,
  declineCeremony,
  insertField,
  loadCeremony,
  recordViewed,
  requestOtp,
  submitOtp,
} from "./actions";
import {
  InvalidStateError,
  NotFoundError,
  OtpRequiredError,
  TurnError,
  ValidationError,
} from "./errors";

const meta = { ip: "203.0.113.5", userAgent: "vitest" };
const HASHED_TYPES = ["consent_accepted", "field_completed", "field_cleared", "recipient_completed"];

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

// The auth suite bootstraps against an EMPTY users table (first boot) —
// leave it the way we found it (documents.ownerId is nullable, the FK is not cascading).
afterAll(async () => {
  for (const id of ownerIds) {
    await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, id));
    await db.delete(users).where(eq(users.id, id));
  }
});

async function makeDoc(
  opts: { ordering?: "parallel" | "sequential"; otpRequired?: boolean; ownerId?: string | null } = {},
): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: opts.ownerId ?? null,
    title: "NDA",
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  const patch: { ordering?: string; otpRequired?: boolean } = {};
  if (opts.ordering === "sequential") patch.ordering = "sequential";
  if (opts.otpRequired) patch.otpRequired = true;
  if (Object.keys(patch).length > 0)
    await db.update(documents).set(patch).where(eq(documents.id, id));
  return id;
}

let fieldSlot = 0;
async function makeField(
  docId: string,
  recipientId: string,
  type: FieldType,
  opts: { required?: boolean } = {},
) {
  // Stack fields down page 1; ids are what matters, geometry just has to be valid.
  const y = 0.05 + 0.06 * (fieldSlot++ % 15);
  return addField(db, docId, {
    recipientId, type, page: 1, x: 0.1, y, w: 0.25, h: 0.05, required: opts.required ?? false,
  });
}

async function addSigner(
  docId: string,
  name: string,
  email: string,
  orderIndex?: number,
): Promise<RecipientRow> {
  return addRecipient(db, docId, { name, email, role: "signer", orderIndex });
}

async function emailJobs(docId: string) {
  return db
    .select()
    .from(jobOutbox)
    .where(dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'documentId' = ${docId}`);
}

async function sealTerminalJobs(docId: string) {
  return db
    .select()
    .from(jobOutbox)
    .where(dsql`${jobOutbox.kind} = 'seal.terminal' and ${jobOutbox.payload}->>'documentId' = ${docId}`);
}

async function docRow(docId: string) {
  const [row] = await db.select().from(documents).where(eq(documents.id, docId));
  return row;
}

async function fieldRow(fieldId: string) {
  const [row] = await db.select().from(fields).where(eq(fields.id, fieldId));
  return row;
}

/** Every hash-carrying event recomputes from the log alone (the golden check). */
async function expectHashesRecompute(docId: string) {
  const events = await listEvents(db, docId);
  for (const e of events.filter((e) => HASHED_TYPES.includes(e.type))) {
    expect(e.presentedStateHash, `${e.type} seq ${e.seq}`).toMatch(/^[0-9a-f]{64}$/);
    expect(await recomputeFromLog(db, docId, e.seq)).toBe(e.presentedStateHash);
  }
}

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

describe("ceremony", () => {
  it("1. parallel happy path: two signers, full evidence, completion fan-out incl. CC", async () => {
    const owner = await makeOwner();
    const docId = await makeDoc({ ownerId: owner.id });
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    const bob = await addSigner(docId, "Bob", "bob@x.com");
    await addRecipient(db, docId, { name: "Cee", email: "cee@x.com", role: "cc" });
    const adaSig = await makeField(docId, ada.id, "signature", { required: true });
    const adaTxt = await makeField(docId, ada.id, "text", { required: true });
    const bobSig = await makeField(docId, bob.id, "signature", { required: true });
    await sendDocument(db, docId);

    let state = await loadCeremony(db, ada.signingToken!);
    expect(state.kind).toBe("active");
    if (state.kind !== "active") throw new Error("unreachable");
    expect(state.otpRequired).toBe(false);
    expect(state.consented).toBe(false);
    expect(state.fields.map((f) => f.id).sort()).toEqual([adaSig.id, adaTxt.id].sort()); // nothing inserted yet — own fields only

    await loadCeremony(db, ada.signingToken!); // second GET: no second link_opened
    await recordViewed(db, ada.signingToken!, meta);
    await recordViewed(db, ada.signingToken!, meta); // idempotent
    await acceptConsent(db, ada.signingToken!, meta);
    await acceptConsent(db, ada.signingToken!, meta); // idempotent

    const pngA = PNG_1PX;
    const adoption = await adoptSignature(db, ada.signingToken!, { mode: "draw", png: pngA }, meta);
    expect(adoption.key).toBe(`signatures/${ada.id}-1.png`);
    await insertField(db, ada.signingToken!, { fieldId: adaSig.id }, meta); // one-click reuse of the adoption
    await insertField(db, ada.signingToken!, { fieldId: adaTxt.id, value: "Ada Lovelace" }, meta);

    const sigRow = await fieldRow(adaSig.id);
    expect(sigRow.signatureImageKey).toBe(`signatures/${adaSig.id}-1.png`);
    expect(await getObject(sigRow.signatureImageKey!)).toEqual(pngA); // adopted bytes copied to the field

    // Bob still has a turn, so Ada's finish screen does not say everyone has signed.
    expect(await completeCeremony(db, ada.signingToken!, meta)).toEqual({ already: false, complete: false });
    const ownerSigned = (await emailJobs(docId)).filter((j) => j.payload.emailType === "owner_signed");
    expect(ownerSigned).toHaveLength(1);
    expect(ownerSigned[0].payload.to).toBe(owner.email);
    // The role rides along, so the closed page can say "approved" or "read" for someone who signed nothing.
    expect(await loadCeremony(db, ada.signingToken!)).toMatchObject({ kind: "already_signed", role: "signer" });

    state = await loadCeremony(db, bob.signingToken!);
    expect(state.kind).toBe("active");
    if (state.kind !== "active") throw new Error("unreachable");
    // Overlay: Bob's own field plus Ada's inserted values.
    expect(state.fields.map((f) => f.id).sort()).toEqual([adaSig.id, adaTxt.id, bobSig.id].sort());
    expect(state.fields.find((f) => f.id === adaTxt.id)!.value).toBe("Ada Lovelace");

    await recordViewed(db, bob.signingToken!, meta);
    await acceptConsent(db, bob.signingToken!, meta);
    const pngB = PNG_1PX;
    await insertField(db, bob.signingToken!, { fieldId: bobSig.id, signaturePng: pngB, signatureMode: "type" }, meta);
    // The last signature completes the document, and the answer says so.
    expect(await completeCeremony(db, bob.signingToken!, meta)).toEqual({ already: false, complete: true });

    expect((await docRow(docId)).completedAt).not.toBeNull();
    expect((await loadCeremony(db, bob.signingToken!)).kind).toBe("completed_doc");

    // Completion hands off to the seal pipeline (notices ship from there,
    // with the sealed artifact) — the transition enqueues seal.terminal.
    expect(await sealTerminalJobs(docId)).toHaveLength(1);
    expect((await emailJobs(docId)).filter((j) => j.payload.emailType === "completion")).toHaveLength(0);

    const events = await listEvents(db, docId);
    expect(events.map((e) => e.type)).toEqual([
      "created", "sent", "sent",
      "link_opened", "viewed", "consent_accepted", "signature_adopted",
      "field_completed", "field_completed", "recipient_completed",
      "link_opened", "viewed", "consent_accepted", "signature_adopted",
      "field_completed", "recipient_completed",
      "completed",
    ]);
    await expectHashesRecompute(docId);
    const [consentA, consentB] = events.filter((e) => e.type === "consent_accepted");
    expect(consentA.payload).toEqual({ recipientId: ada.id, consentTextVersion: 1 });
    expect(consentA.actorEmail).toBe("ada@x.com");
    expect(consentA.ip).toBe(meta.ip);
    expect(consentA.userAgent).toBe(meta.userAgent);
    expect(consentB.presentedStateHash).not.toBe(consentA.presentedStateHash); // Bob saw Ada's values

    const bobSigEvent = events.find(
      (e) => e.type === "field_completed" && (e.payload as { fieldId?: string }).fieldId === bobSig.id,
    )!;
    expect((bobSigEvent.payload as { value?: string }).value).toBe(`signatures/${bobSig.id}-1.png`);
    const completions = events.filter((e) => e.type === "recipient_completed");
    expect(completions.map((e) => e.authMethod)).toEqual(["email_link", "email_link"]);

    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("2. sequential: B waits until A completes, then gets sent + your-turn email", async () => {
    const docId = await makeDoc({ ordering: "sequential" });
    const ada = await addSigner(docId, "Ada", "ada@x.com", 1);
    const bob = await addSigner(docId, "Bob", "bob@x.com", 2);
    const adaSig = await makeField(docId, ada.id, "signature", { required: true });
    await makeField(docId, bob.id, "signature", { required: true });
    await sendDocument(db, docId);

    expect((await loadCeremony(db, bob.signingToken!)).kind).toBe("waiting");
    expect((await loadCeremony(db, bob.signingToken!)).kind).toBe("waiting"); // repeat visit
    const bobRow = (await getRecipient(db, bob.id))!;
    expect(bobRow.sentAt).toBeNull();
    expect(bobRow.openedAt).not.toBeNull(); // first-touch metadata, never arms anything
    let events = await listEvents(db, docId);
    expect(events.filter((e) => e.type === "link_opened")).toHaveLength(1); // idempotent

    await loadCeremony(db, ada.signingToken!);
    await recordViewed(db, ada.signingToken!, meta);
    await acceptConsent(db, ada.signingToken!, meta);
    await adoptSignature(db, ada.signingToken!, { mode: "draw", png: PNG_1PX }, meta);
    await insertField(db, ada.signingToken!, { fieldId: adaSig.id }, meta);
    await completeCeremony(db, ada.signingToken!, meta);

    expect((await getRecipient(db, bob.id))!.sentAt).not.toBeNull();
    events = await listEvents(db, docId);
    const sentTo = events.filter((e) => e.type === "sent").map((e) => (e.payload as { recipientId: string }).recipientId);
    expect(sentTo).toEqual([ada.id, bob.id]); // A at send, B on advance
    const yourTurn = (await emailJobs(docId)).filter((j) => j.payload.emailType === "your_turn");
    expect(yourTurn).toHaveLength(1);
    expect(yourTurn[0].payload.to).toBe("bob@x.com");
    expect(String(yourTurn[0].payload.html)).toContain(`/sign/${bob.signingToken}`);

    expect((await loadCeremony(db, bob.signingToken!)).kind).toBe("active");
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  /**
   * The field report's first item, on the stage where it bites hardest: the
   * sender is signer #2, so they wait even longer before noticing that
   * nothing ever arrived. The hand-off used to skip the owner's address
   * entirely; it is now an ordinary invitee here.
   */
  it("2b. sequential: the owner signing at stage 2 gets the your-turn email like anyone else", async () => {
    const owner = await makeOwner();
    const docId = await makeDoc({ ordering: "sequential", ownerId: owner.id });
    const ada = await addSigner(docId, "Ada", "ada@x.com", 1);
    const boss = await addSigner(docId, "Olive Owner", owner.email, 2);
    const adaSig = await makeField(docId, ada.id, "signature", { required: true });
    await makeField(docId, boss.id, "signature", { required: true });
    await sendDocument(db, docId);

    // At send the owner is not yet due — sequential invites one stage at a time.
    expect((await getRecipient(db, boss.id))!.sentAt).toBeNull();

    await loadCeremony(db, ada.signingToken!);
    await recordViewed(db, ada.signingToken!, meta);
    await acceptConsent(db, ada.signingToken!, meta);
    await adoptSignature(db, ada.signingToken!, { mode: "draw", png: PNG_1PX }, meta);
    await insertField(db, ada.signingToken!, { fieldId: adaSig.id }, meta);
    await completeCeremony(db, ada.signingToken!, meta);

    expect((await getRecipient(db, boss.id))!.sentAt).not.toBeNull();
    const yourTurn = (await emailJobs(docId)).filter((j) => j.payload.emailType === "your_turn");
    expect(yourTurn).toHaveLength(1);
    expect(yourTurn[0].payload.to).toBe(owner.email);
    expect(String(yourTurn[0].payload.html)).toContain(`/sign/${boss.signingToken}`);
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("3b. OTP lockout: the fifth wrong code says the signer is locked out, and so does the right one after it", async () => {
    const docId = await makeDoc({ otpRequired: true });
    const ada = await addSigner(docId, "Ada", "ada-locked@x.com");
    await makeField(docId, ada.id, "text", { required: true });
    await sendDocument(db, docId);
    const token = ada.signingToken!;
    await requestOtp(db, token);
    const mail = (await emailJobs(docId)).filter((j) => j.payload.emailType === "otp_code");
    const code = /\b(\d{6})\b/.exec(String(mail[0].payload.text))![1];
    const wrong = code === "000000" ? "000001" : "000000";
    for (let i = 0; i < 4; i++) expect((await submitOtp(db, token, wrong)).verified).toBe(false);
    await expect(submitOtp(db, token, wrong)).rejects.toBeInstanceOf(OtpLockedError);
    await expect(submitOtp(db, token, code)).rejects.toBeInstanceOf(OtpLockedError);
    // The failure that locked it was committed with its evidence, not rolled back by the refusal.
    expect((await listEvents(db, docId)).filter((e) => e.type === "otp_failed")).toHaveLength(1);
  });

  it("3. OTP-required: consent refused before verify; verify then flows through completion", async () => {
    const docId = await makeDoc({ otpRequired: true });
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    const txt = await makeField(docId, ada.id, "text", { required: true });
    await sendDocument(db, docId);
    const token = ada.signingToken!;

    let state = await loadCeremony(db, token);
    if (state.kind !== "active") throw new Error("expected active");
    expect(state.otpRequired).toBe(true);
    expect(state.otpVerified).toBe(false);

    await expect(acceptConsent(db, token, meta)).rejects.toBeInstanceOf(OtpRequiredError);
    await expect(insertField(db, token, { fieldId: txt.id, value: "x" }, meta)).rejects.toBeInstanceOf(OtpRequiredError);
    await expect(completeCeremony(db, token, meta)).rejects.toBeInstanceOf(OtpRequiredError);

    await requestOtp(db, token);
    const otpMail = (await emailJobs(docId)).filter((j) => j.payload.emailType === "otp_code");
    expect(otpMail).toHaveLength(1);
    expect(otpMail[0].payload.to).toBe("ada@x.com");
    expect(otpMail[0].payload.subject).toBe("Your Corsac Sign code");
    const code = /\b(\d{6})\b/.exec(String(otpMail[0].payload.text))![1];

    const wrong = code === "000000" ? "000001" : "000000";
    expect((await submitOtp(db, token, wrong)).verified).toBe(false);
    expect((await submitOtp(db, token, code)).verified).toBe(true); // one failure never burns the live code

    state = await loadCeremony(db, token);
    if (state.kind !== "active") throw new Error("expected active");
    expect(state.otpVerified).toBe(true);

    await acceptConsent(db, token, meta); // consent click = human-verified render
    expect((await getRecipient(db, ada.id))!.viewedAt).not.toBeNull();
    await insertField(db, token, { fieldId: txt.id, value: "Ada" }, meta);
    await completeCeremony(db, token, meta);

    const events = await listEvents(db, docId);
    expect(events.map((e) => e.type)).toContain("otp_requested");
    expect(events.map((e) => e.type)).toContain("otp_verified");
    expect(events.map((e) => e.type)).toContain("viewed");
    const done = events.find((e) => e.type === "recipient_completed")!;
    expect(done.authMethod).toBe("email_link_otp"); // the exercised method, cited by the certificate
    expect(done.payload.finishTextVersion).toBe(1); // finish wording pinned into evidence
    await expectHashesRecompute(docId);
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("4. duplicate complete is an idempotent no-op: { already: true }, no duplicate events", async () => {
    const owner = await makeOwner();
    const docId = await makeDoc({ ownerId: owner.id });
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    const bob = await addSigner(docId, "Bob", "bob@x.com");
    const adaTxt = await makeField(docId, ada.id, "text", { required: true });
    const bobTxt = await makeField(docId, bob.id, "text", { required: true });
    await sendDocument(db, docId);

    await loadCeremony(db, ada.signingToken!);
    await recordViewed(db, ada.signingToken!, meta);
    await acceptConsent(db, ada.signingToken!, meta);
    await insertField(db, ada.signingToken!, { fieldId: adaTxt.id, value: "Ada" }, meta);
    expect((await completeCeremony(db, ada.signingToken!, meta)).already).toBe(false);

    const eventsBefore = await listEvents(db, docId);
    const jobsBefore = await emailJobs(docId);
    expect(await completeCeremony(db, ada.signingToken!, meta)).toEqual({ already: true, complete: false });
    expect(await listEvents(db, docId)).toHaveLength(eventsBefore.length);
    expect(await emailJobs(docId)).toHaveLength(jobsBefore.length);
    expect(
      eventsBefore.filter((e) => e.type === "recipient_completed"),
    ).toHaveLength(1);

    // Post-completion re-submits stay idempotent too — the recipient's own
    // completedAt answers before the document-status guard can throw.
    await loadCeremony(db, bob.signingToken!);
    await acceptConsent(db, bob.signingToken!, meta);
    await insertField(db, bob.signingToken!, { fieldId: bobTxt.id, value: "Bob" }, meta);
    expect((await completeCeremony(db, bob.signingToken!, meta)).already).toBe(false);
    expect((await docRow(docId)).completedAt).not.toBeNull();
    const eventsDone = await listEvents(db, docId);
    const jobsDone = await emailJobs(docId);
    expect((await completeCeremony(db, ada.signingToken!, meta)).already).toBe(true);
    // A replay reports the document as it stands: a last signer whose first
    // answer was lost still hears that everyone has signed.
    expect(await completeCeremony(db, bob.signingToken!, meta)).toEqual({ already: true, complete: true });
    expect(await listEvents(db, docId)).toHaveLength(eventsDone.length);
    expect(await emailJobs(docId)).toHaveLength(jobsDone.length);
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("9. concurrent last-two completions serialize: the document closes exactly once", async () => {
    const owner = await makeOwner();
    const docId = await makeDoc({ ownerId: owner.id });
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    const bob = await addSigner(docId, "Bob", "bob@x.com");
    const adaTxt = await makeField(docId, ada.id, "text", { required: true });
    const bobTxt = await makeField(docId, bob.id, "text", { required: true });
    await sendDocument(db, docId);

    for (const [r, f] of [[ada, adaTxt], [bob, bobTxt]] as const) {
      await loadCeremony(db, r.signingToken!);
      await recordViewed(db, r.signingToken!, meta);
      await acceptConsent(db, r.signingToken!, meta);
      await insertField(db, r.signingToken!, { fieldId: f.id, value: r.name }, meta);
    }

    // The race the per-document lock exists for: without it, each completer
    // still sees the other open and neither ever closes the document.
    const [ra, rb] = await Promise.all([
      completeCeremony(db, ada.signingToken!, meta),
      completeCeremony(db, bob.signingToken!, meta),
    ]);
    expect(ra.already).toBe(false);
    expect(rb.already).toBe(false);

    expect((await docRow(docId)).completedAt).not.toBeNull();
    const events = await listEvents(db, docId);
    expect(events.filter((e) => e.type === "completed")).toHaveLength(1);
    expect(events.filter((e) => e.type === "recipient_completed")).toHaveLength(2);
    // Exactly one seal.terminal despite the race — the idempotency key holds.
    expect(await sealTerminalJobs(docId)).toHaveLength(1);
    expect(
      (await emailJobs(docId)).filter((j) => j.payload.emailType === "owner_signed"),
    ).toHaveLength(2);
    await expectHashesRecompute(docId);
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("5. decline is terminal: both timestamps set, reason in evidence, notices out, others locked out", async () => {
    const owner = await makeOwner();
    const docId = await makeDoc({ ownerId: owner.id });
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    const bob = await addSigner(docId, "Bob", "bob@x.com");
    const adaTxt = await makeField(docId, ada.id, "text", { required: true });
    await makeField(docId, bob.id, "signature", { required: true });
    await sendDocument(db, docId);
    await loadCeremony(db, ada.signingToken!);

    await expect(declineCeremony(db, bob.signingToken!, { reason: "  " }, meta)).rejects.toBeInstanceOf(ValidationError);
    await declineCeremony(db, bob.signingToken!, { reason: "Terms unacceptable" }, meta);

    const doc = await docRow(docId);
    expect(doc.declinedAt).not.toBeNull(); // document-level terminal (spec §4 precedence)
    const bobRow = (await getRecipient(db, bob.id))!;
    expect(bobRow.declinedAt).not.toBeNull();
    expect(bobRow.declineReason).toBe("Terms unacceptable");

    const declined = (await listEvents(db, docId)).find((e) => e.type === "declined")!;
    expect(declined.payload).toEqual({ recipientId: bob.id, reason: "Terms unacceptable" });
    expect(declined.actorEmail).toBe("bob@x.com");

    // Notices: owner + previously-sent recipients, never the decliner.
    const notices = (await emailJobs(docId)).filter((j) => j.payload.emailType === "decline_notice");
    expect(notices.map((j) => j.payload.to).sort()).toEqual(["ada@x.com", owner.email].sort());

    // Ada's later actions land on the terminal state.
    expect((await loadCeremony(db, ada.signingToken!)).kind).toBe("declined");
    await expect(
      insertField(db, ada.signingToken!, { fieldId: adaTxt.id, value: "x" }, meta),
    ).rejects.toBeInstanceOf(InvalidStateError);
    await expect(declineCeremony(db, bob.signingToken!, { reason: "again" }, meta)).rejects.toBeInstanceOf(InvalidStateError);
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("6. turn enforcement: an out-of-turn sequential signer gets TurnError on every mutation", async () => {
    const docId = await makeDoc({ ordering: "sequential" });
    const ada = await addSigner(docId, "Ada", "ada@x.com", 1);
    const bob = await addSigner(docId, "Bob", "bob@x.com", 2);
    await makeField(docId, ada.id, "signature", { required: true });
    const bobSig = await makeField(docId, bob.id, "signature", { required: true });
    await sendDocument(db, docId);

    const png = PNG_1PX;
    await expect(
      insertField(db, bob.signingToken!, { fieldId: bobSig.id, signaturePng: png }, meta),
    ).rejects.toBeInstanceOf(TurnError);
    await expect(acceptConsent(db, bob.signingToken!, meta)).rejects.toBeInstanceOf(TurnError);
    await expect(completeCeremony(db, bob.signingToken!, meta)).rejects.toBeInstanceOf(TurnError);
    await expect(declineCeremony(db, bob.signingToken!, { reason: "no" }, meta)).rejects.toBeInstanceOf(TurnError);

    expect((await fieldRow(bobSig.id)).insertedAt).toBeNull();
    expect((await loadCeremony(db, ada.signingToken!)).kind).toBe("active");
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("7. token scope (den floor): a token reaches exactly its own ceremony, nothing else", async () => {
    // Unknown token → NotFound, indistinguishable from nonexistence.
    await expect(loadCeremony(db, `sgn_${"x".repeat(32)}`)).rejects.toBeInstanceOf(NotFoundError);

    // A draft's minted token is not live yet.
    const draftId = await makeDoc();
    const draftSigner = await addSigner(draftId, "Dee", "dee@x.com");
    await expect(loadCeremony(db, draftSigner.signingToken!)).rejects.toBeInstanceOf(NotFoundError);

    // Token A cannot touch doc B's fields.
    const docA = await makeDoc();
    const adaA = await addSigner(docA, "Ada", "ada@x.com");
    await makeField(docA, adaA.id, "text", { required: true });
    await sendDocument(db, docA);
    const docB = await makeDoc();
    const bea = await addSigner(docB, "Bea", "bea@x.com");
    const beaTxt = await makeField(docB, bea.id, "text", { required: true });
    await sendDocument(db, docB);

    await loadCeremony(db, adaA.signingToken!);
    await acceptConsent(db, adaA.signingToken!, meta);
    await expect(
      insertField(db, adaA.signingToken!, { fieldId: beaTxt.id, value: "stolen" }, meta),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(clearField(db, adaA.signingToken!, { fieldId: beaTxt.id }, meta)).rejects.toBeInstanceOf(NotFoundError);
    expect((await fieldRow(beaTxt.id)).insertedAt).toBeNull();
    expect(await listEvents(db, docB)).toHaveLength(2); // created + sent — nothing leaked in
    expect(await verifyChain(db, docA)).toEqual({ ok: true });
  });

  it("8. completion auto-inserts date/name/email with evidence; checkbox clears back out", async () => {
    const docId = await makeDoc();
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    const sig = await makeField(docId, ada.id, "signature", { required: true });
    const date = await makeField(docId, ada.id, "date", { required: true });
    const name = await makeField(docId, ada.id, "name", { required: true });
    const email = await makeField(docId, ada.id, "email", { required: true });
    const box = await makeField(docId, ada.id, "checkbox");
    await sendDocument(db, docId);
    const token = ada.signingToken!;

    await loadCeremony(db, token);
    await recordViewed(db, token, meta);
    await acceptConsent(db, token, meta);

    // Required signature missing → complete refuses (auto-insertable types don't count as missing).
    await expect(completeCeremony(db, token, meta)).rejects.toBeInstanceOf(ValidationError);

    // Checkbox: only the literal "checked"; unchecked = cleared, not "false".
    await expect(insertField(db, token, { fieldId: box.id, value: "yes" }, meta)).rejects.toBeInstanceOf(ValidationError);
    await insertField(db, token, { fieldId: box.id, value: "checked" }, meta);
    await clearField(db, token, { fieldId: box.id }, meta);
    await clearField(db, token, { fieldId: box.id }, meta); // idempotent — no second event
    expect((await fieldRow(box.id)).insertedAt).toBeNull();

    // Signature PNG cap is enforced at the service.
    await expect(
      insertField(db, token, { fieldId: sig.id, signaturePng: Buffer.alloc(200 * 1024 + 1) }, meta),
    ).rejects.toBeInstanceOf(ValidationError);
    await insertField(db, token, { fieldId: sig.id, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
    await completeCeremony(db, token, meta);

    const today = new Date().toISOString().slice(0, 10);
    expect((await fieldRow(date.id)).value).toBe(today);
    expect((await fieldRow(name.id)).value).toBe("Ada");
    expect((await fieldRow(email.id)).value).toBe("ada@x.com");
    expect((await fieldRow(date.id)).insertedAt).not.toBeNull();
    expect((await fieldRow(box.id)).insertedAt).toBeNull(); // never auto-inserted

    const events = await listEvents(db, docId);
    const cleared = events.filter((e) => e.type === "field_cleared");
    expect(cleared).toHaveLength(1);
    expect(cleared[0].payload).toEqual({ recipientId: ada.id, fieldId: box.id });
    const autoEvents = events.filter(
      (e) =>
        e.type === "field_completed" &&
        [date.id, name.id, email.id].includes((e.payload as { fieldId: string }).fieldId),
    );
    expect(autoEvents).toHaveLength(3);
    const byField = Object.fromEntries(
      autoEvents.map((e) => [(e.payload as { fieldId: string }).fieldId, e.payload as { value?: string }]),
    );
    expect(byField[date.id].value).toBe(today);
    expect(byField[name.id].value).toBe("Ada");
    expect(byField[email.id].value).toBe("ada@x.com");
    // Auto-inserts precede the recipient_completed that banks on them.
    const doneSeq = events.find((e) => e.type === "recipient_completed")!.seq;
    for (const e of autoEvents) expect(e.seq).toBeLessThan(doneSeq);

    expect((await docRow(docId)).completedAt).not.toBeNull();
    await expectHashesRecompute(docId);
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("8b. length and email shape are refused BEFORE any event is written", async () => {
    const docId = await makeDoc();
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    // Required: send refuses a signer with nothing they must fill.
    const text = await makeField(docId, ada.id, "text", { required: true });
    const email = await makeField(docId, ada.id, "email");
    await sendDocument(db, docId);
    const token = ada.signingToken!;
    await loadCeremony(db, token);
    await acceptConsent(db, token, meta);
    const before = (await listEvents(db, docId)).length;

    await expect(
      insertField(db, token, { fieldId: text.id, value: "x".repeat(MAX_FIELD_VALUE_CHARS + 1) }, meta),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      insertField(db, token, { fieldId: email.id, value: "ada at x dot com" }, meta),
    ).rejects.toBeInstanceOf(ValidationError);

    // The point of the whole item: a refused value leaves no field_completed
    // behind, so recomputeFromLog never meets a half-written one.
    expect((await listEvents(db, docId)).length).toBe(before);
    expect((await fieldRow(text.id)).insertedAt).toBeNull();

    // The boundary and a plain address both pass.
    await insertField(db, token, { fieldId: text.id, value: "x".repeat(MAX_FIELD_VALUE_CHARS) }, meta);
    await insertField(db, token, { fieldId: email.id, value: "ada@x.com" }, meta);
    await expectHashesRecompute(docId);
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });

  it("10. requestOtp is throttled per token: 3 per 10 min, then RateLimitedError → 429", async () => {
    const docId = await makeDoc({ otpRequired: true });
    const ada = await addSigner(docId, "Ada", "ada-throttle@x.com");
    await makeField(docId, ada.id, "text", { required: true });
    await sendDocument(db, docId);
    const token = ada.signingToken!;

    for (let i = 0; i < 3; i++) await requestOtp(db, token);
    await expect(requestOtp(db, token)).rejects.toBeInstanceOf(RateLimitedError);

    // Only the three allowed requests actually issued (and enqueued) a code.
    const otpMail = (await emailJobs(docId)).filter((j) => j.payload.emailType === "otp_code");
    expect(otpMail).toHaveLength(3);

    // The route surfaces the throttle as a 429.
    const res = await otpRequestRoute(new Request("http://test.local/otp/request", { method: "POST" }), {
      params: Promise.resolve({ token }),
    });
    expect(res.status).toBe(429);
    expect((await res.json()).error).toMatch(/too many/i);
  });

  it("11. the snapshot ships picks only: no vtoken, no source key, no other signer's token", async () => {
    const docId = await makeDoc();
    const ada = await addSigner(docId, "Ada", "ada-trim@x.com");
    const bob = await addSigner(docId, "Bob", "bob-trim@x.com");
    await makeField(docId, ada.id, "text", { required: true });
    await makeField(docId, bob.id, "text", { required: true });
    await sendDocument(db, docId);
    // The vtoken is minted at seal time; plant one so the leak assertion has
    // a real capability to catch.
    const vtoken = `vt_trim_${docId}`;
    await db.update(documents).set({ verificationToken: vtoken }).where(eq(documents.id, docId));

    const state = await loadCeremony(db, ada.signingToken!);
    expect(state.kind).toBe("active");
    if (state.kind !== "active") throw new Error("unreachable");

    const json = JSON.stringify(state);
    expect(json).not.toContain(vtoken); // a plaintext capability
    expect(json).not.toContain((await docRow(docId)).sourceFileKey!);
    expect(json).not.toContain(bob.signingToken!); // another recipient's ceremony
    expect(json).not.toContain(ada.signingToken!); // not even the holder's own

    // Exactly the picked columns — a future column never joins the payload
    // by accident.
    expect(Object.keys(state.doc).sort()).toEqual([
      "consentTextVersion",
      "finishTextVersion",
      "id",
      "ordering",
      "status",
      "testMode",
      "title",
    ]);
    expect(Object.keys(state.recipient).sort()).toEqual([
      "email",
      "id",
      "name",
      "orderIndex",
      "role",
    ]);

    // §8's watermark rides EVERY state, terminal ones included.
    expect(state.testMode).toBe(false);
    await db.update(documents).set({ testMode: true }).where(eq(documents.id, docId));
    expect((await loadCeremony(db, ada.signingToken!)).testMode).toBe(true);
    await db.update(documents).set({ voidedAt: new Date() }).where(eq(documents.id, docId));
    expect(await loadCeremony(db, ada.signingToken!)).toEqual({ kind: "voided", testMode: true });
  });
});

describe("choice fields in the ceremony", () => {
  async function choiceDoc() {
    const docId = await makeDoc();
    const ada = await addSigner(docId, "Ada", "ada@x.com");
    const dd = await addField(db, docId, {
      recipientId: ada.id, type: "dropdown", page: 1, x: 0.1, y: 0.1, w: 0.25, h: 0.05,
      required: true, options: ["Basic", "Pro"],
    });
    const rg = await addField(db, docId, {
      recipientId: ada.id, type: "radio", page: 1, x: 0.1, y: 0.3, w: 0.25, h: 0.09,
      required: false, options: ["Monthly", "Annual"],
    });
    await sendDocument(db, docId);
    const token = ada.signingToken!;
    await loadCeremony(db, token);
    await recordViewed(db, token, meta);
    await acceptConsent(db, token, meta);
    return { docId, ada, token, dd, rg };
  }

  it("accepts an option, refuses anything else before any event is written", async () => {
    const { docId, token, dd, rg } = await choiceDoc();
    const before = (await listEvents(db, docId)).length;

    for (const bad of ["Enterprise", "basic", "Basic ", "checked"]) {
      await expect(insertField(db, token, { fieldId: dd.id, value: bad }, meta)).rejects.toBeInstanceOf(
        ValidationError,
      );
    }
    await expect(insertField(db, token, { fieldId: rg.id, value: "Weekly" }, meta)).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(insertField(db, token, { fieldId: dd.id }, meta)).rejects.toBeInstanceOf(ValidationError);
    expect((await listEvents(db, docId)).length).toBe(before);
    expect((await fieldRow(dd.id)).insertedAt).toBeNull();

    await insertField(db, token, { fieldId: dd.id, value: "Pro" }, meta);
    await insertField(db, token, { fieldId: rg.id, value: "Annual" }, meta);
    expect((await fieldRow(dd.id)).value).toBe("Pro");
    expect((await fieldRow(rg.id)).value).toBe("Annual");
  });

  it("records the pick in the evidence chain, and a required choice blocks completion until made", async () => {
    const { docId, token, dd, rg } = await choiceDoc();
    await expect(completeCeremony(db, token, meta)).rejects.toBeInstanceOf(ValidationError);

    await insertField(db, token, { fieldId: dd.id, value: "Basic" }, meta);
    await insertField(db, token, { fieldId: dd.id, value: "Pro" }, meta); // change of mind
    await insertField(db, token, { fieldId: rg.id, value: "Monthly" }, meta);
    await clearField(db, token, { fieldId: rg.id }, meta); // optional: may be cleared
    await completeCeremony(db, token, meta);

    const events = await listEvents(db, docId);
    const completed = events.filter((e) => e.type === "field_completed");
    expect(completed.map((e) => e.payload)).toEqual([
      expect.objectContaining({ fieldId: dd.id, fieldType: "dropdown", value: "Basic" }),
      expect.objectContaining({ fieldId: dd.id, fieldType: "dropdown", value: "Pro" }),
      expect.objectContaining({ fieldId: rg.id, fieldType: "radio", value: "Monthly" }),
    ]);
    await expectHashesRecompute(docId);
    expect(await verifyChain(db, docId)).toEqual({ ok: true });
  });
});

/**
 * A signer's field edits checked "is it still my turn on a pending document" and wrote afterwards with nothing held in
 * between, while finishing and declining lock the document row. A second tab, or a scripted request, could land its
 * write after the signer had finished or the document had ended. Each of these fires the two together, several times.
 */
describe("a signer's field edit racing the document's end", () => {
  const ROUNDS = 8;

  async function readySigner() {
    const docId = await makeDoc();
    const ada = await addSigner(docId, "Ada", `ada-${docId}@x.com`);
    const txt = await makeField(docId, ada.id, "text", { required: true });
    await sendDocument(db, docId);
    const token = ada.signingToken!;
    await acceptConsent(db, token, meta);
    await insertField(db, token, { fieldId: txt.id, value: "Ada" }, meta);
    return { docId, ada, txt, token };
  }

  it("a clear racing the signer's finish never leaves a completed signer with a required field blanked", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const { docId, ada, txt, token } = await readySigner();

      await Promise.allSettled([completeCeremony(db, token, meta), clearField(db, token, { fieldId: txt.id }, meta)]);

      const events = await listEvents(db, docId);
      const finished = events.find((e) => e.type === "recipient_completed")?.seq;
      if ((await getRecipient(db, ada.id))!.completedAt)
        expect((await fieldRow(txt.id))!.insertedAt, "completed with a required field blanked").not.toBeNull();
      for (const e of events.filter((e) => e.type === "field_cleared"))
        if (finished !== undefined) expect(e.seq, "a field was cleared after the signer finished").toBeLessThan(finished);
    }
  });

  it("a field filled racing a decline never lands after the document ended", async () => {
    for (let i = 0; i < ROUNDS; i++) {
      const { docId, txt, token } = await readySigner();
      await clearField(db, token, { fieldId: txt.id }, meta);

      await Promise.allSettled([
        declineCeremony(db, token, { reason: "race" }, meta),
        insertField(db, token, { fieldId: txt.id, value: "late" }, meta),
      ]);

      const events = await listEvents(db, docId);
      const ended = events.find((e) => e.type === "declined")?.seq;
      expect(ended).toBeDefined();
      for (const e of events.filter((e) => e.type === "field_completed"))
        expect(e.seq, "a field was filled after the document was declined").toBeLessThan(ended!);
    }
  });
});
