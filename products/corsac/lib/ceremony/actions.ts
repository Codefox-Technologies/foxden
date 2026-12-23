import { createHash } from "node:crypto";
import { verifyAccessCode } from "@/lib/access-code";
import type { AdoptionMode } from "@codefox/shared/signature/index.ts";
import {
  CONSENT_TEXT_VERSION,
  findSavedSignature,
  forgetSignature,
  type MarkKind,
  markSavedSignatureUsed,
  NOTHING_SAVED,
  readSavedSignature,
  type SavedMarks,
  savedMarks,
  saveSignature,
} from "./signature-identity";
import { and, eq, isNull } from "drizzle-orm";
import { appendEvent } from "@/lib/audit/log";
import type { Db, DbOrTx } from "@/lib/db/client";
import { documents, fields, recipientAccessCodes, recipients } from "@/lib/db/schema";
import { newSigningToken } from "@/lib/documents/recipients";
import { isChoiceType, MAX_FIELD_VALUE_CHARS } from "@/lib/documents/field-types";
import { currentPresentedState } from "@/lib/documents/presented-state";
import {
  codeEmail,
  declineNotice,
  delegatedInviteEmail,
  delegationNotice,
  ownerSignedNotice,
  yourTurnEmail,
} from "@/lib/email/templates";
import { enqueueJob } from "@/lib/jobs/service";
import { notifyDocumentEvent } from "@/lib/notifications/service";
import { issueOtp, OTP_TTL_MS, OtpLockedError, otpLockedUntil, verifyOtp } from "@/lib/otp";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { RateLimitedError } from "@/lib/rate-limit";
import { getObject } from "@/lib/storage";
import { emitSuiteEvent } from "@/lib/suite-events/emit";
import { emitWebhookEvent } from "@/lib/webhooks/emit";
import { assertDelegable } from "./delegation";
import { refuseOnPlayground } from "@/lib/playground";
import { getBranding } from "@/lib/branding";
import { InvalidStateError, TurnError, ValidationError } from "./errors";
import {
  type ActionMeta,
  actorOf,
  assertSignaturePng,
  latestAdoptionKey,
  markViewed,
  ownEditableField,
  ownerEmailOf,
  requireAccessCode,
  requireConsent,
  requireOtpSatisfied,
  storeVersionedPng,
} from "./guards";
import {
  accessCodeRequiredFor,
  type CeremonyContext,
  type CeremonyState,
  ceremonySnapshot,
  type FieldRow,
  hasCompletedAField,
  hasConsented,
  isActionableTurn,
  listSigners,
  exercisedAuthMethod,
  type MailboxProof,
  mailboxProof,
  otpRequiredFor,
  type RecipientRow,
  requireActiveCeremony,
  resolveCeremony,
  signerOrder,
} from "./state";

/**
 * Each action is one transaction: the domain write, its audit event (actor = the recipient and request meta,
 * presented-state hash computed after the mutation) and any email commit or roll back together.
 */

export { type ActionMeta, MAX_SIGNATURE_BYTES } from "./guards";

/**
 * Under the document row lock, so a second tab or a scripted request cannot land its write after the signer
 * finished or the document was declined or voided.
 */
async function requireActiveCeremonyLocked(tx: DbOrTx, token: string) {
  const { doc: { id: docId } } = await resolveCeremony(tx, token);
  await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, docId)).for("update");
  return requireActiveCeremony(tx, token);
}

/**
 * The first GET sets openedAt and appends `link_opened` exactly once. It never arms anything: mail scanners
 * fire it too.
 */
export async function loadCeremony(
  db: Db,
  token: string,
  otpSession?: string,
  accountEmail?: string,
): Promise<CeremonyState> {
  return db.transaction(async (tx) => {
    const ctx = await resolveCeremony(tx, token);
    if (!ctx.recipient.openedAt) {
      const openedAt = new Date();
      const rows = await tx
        .update(recipients)
        .set({ openedAt })
        .where(and(eq(recipients.id, ctx.recipient.id), isNull(recipients.openedAt)))
        .returning({ id: recipients.id });
      if (rows.length > 0) {
        await appendEvent(tx, {
          documentId: ctx.doc.id,
          type: "link_opened",
          payload: { recipientId: ctx.recipient.id },
          actor: { name: ctx.recipient.name, email: ctx.recipient.email },
        });
        ctx.recipient = { ...ctx.recipient, openedAt };
      }
    }
    return ceremonySnapshot(tx, ctx, otpSession, accountEmail);
  });
}

/** Sent after the PDF paints: proof that a person saw it. Idempotent. */
export async function recordViewed(db: Db, token: string, meta: ActionMeta): Promise<void> {
  await db.transaction(async (tx) => {
    const ctx = await resolveCeremony(tx, token);
    // The document is not shown before the code, so nothing was viewed.
    await requireAccessCode(tx, ctx, meta);
    await markViewed(tx, ctx, meta);
  });
}

/** Counts as a human-verified render too. Idempotent. */
export async function acceptConsent(db: Db, token: string, meta: ActionMeta): Promise<void> {
  await db.transaction(async (tx) => {
    const ctx = await requireActiveCeremonyLocked(tx, token);
    await requireOtpSatisfied(tx, ctx, meta);
    if (await hasConsented(tx, ctx.doc.id, ctx.recipient.id)) return;
    await markViewed(tx, ctx, meta);
    await appendEvent(tx, {
      documentId: ctx.doc.id,
      type: "consent_accepted",
      payload: { recipientId: ctx.recipient.id, consentTextVersion: ctx.doc.consentTextVersion },
      presentedStateHash: await currentPresentedState(tx, ctx.doc.id),
      actor: actorOf(ctx.recipient, meta),
    });
  });
}

/** The verified state is bound to this browser's ceremony cookie. */
export async function submitAccessCode(
  db: Db,
  token: string,
  code: string,
  sessionToken: string,
): Promise<{ verified: boolean }> {
  return db.transaction(async (tx) => {
    const ctx = await requireActiveCeremony(tx, token);
    if (!accessCodeRequiredFor(ctx.recipient))
      throw new ValidationError("This signer does not use an access code");
    return {
      verified: await verifyAccessCode(tx, {
        recipient: { id: ctx.recipient.id, signingToken: ctx.recipient.signingToken! },
        documentId: ctx.doc.id,
        code,
        sessionToken,
      }),
    };
  });
}

export async function requestOtp(db: Db, token: string): Promise<void> {
  // Each call emails a real code: throttle per token before any database work, or a leaked signing link becomes
  // a spam cannon.
  if (!rateLimit("otp-request", token, { max: 3, windowMs: 10 * 60_000 })) {
    throw new RateLimitedError("Too many code requests. Try again shortly");
  }
  await db.transaction(async (tx) => {
    const ctx = await requireActiveCeremony(tx, token);
    if (!otpRequiredFor(ctx.doc, ctx.recipient))
      throw new ValidationError("This signer does not require a code");
    const { code } = await issueOtp(tx, { subject: token, documentId: ctx.doc.id });
    const ttlMin = Math.round(OTP_TTL_MS / 60_000);
    const mail = codeEmail({ to: ctx.recipient.email, code, minutes: ttlMin, documentId: ctx.doc.id, recipientId: ctx.recipient.id });
    await enqueueJob(tx, "email.send", { ...mail });
  });
}

export async function submitOtp(
  db: Db,
  token: string,
  code: string,
  sessionToken?: string,
): Promise<{ verified: boolean; saved: SavedMarks }> {
  const result = await db.transaction(async (tx) => {
    const ctx = await requireActiveCeremony(tx, token);
    if (!otpRequiredFor(ctx.doc, ctx.recipient))
      throw new ValidationError("This signer does not require a code");
    // Binds the verified state to the browser cookie, so a forwarded link cannot inherit the proof.
    const verified = await verifyOtp(tx, { subject: token, code, documentId: ctx.doc.id, sessionToken });
    return {
      verified,
      // The page was rendered before the code was entered, so it could not be told about a saved mark then.
      saved: verified ? await savedMarks(tx, ctx.recipient.email) : NOTHING_SAVED,
      lockedUntil: verified ? null : await otpLockedUntil(tx, token),
    };
  });
  // A locked subject refuses the right code too, so say it is locked, not that the code is wrong. Thrown after
  // the commit, so the failure count and its evidence stand.
  if (result.lockedUntil) throw new OtpLockedError(result.lockedUntil);
  return { verified: result.verified, saved: result.saved };
}

const savedMark = (kind: MarkKind): string => (kind === "initials" ? "saved initials" : "a saved signature");

/**
 * Saving, reusing and deleting a kept mark all need proof of the mailbox. A forwarded link is not proof: its
 * holder could seed their own handwriting to be offered to the real person on every future document, or be
 * handed the real one.
 */
async function requireMailboxProof(
  tx: DbOrTx,
  ctx: CeremonyContext,
  meta: ActionMeta,
  what: string,
): Promise<MailboxProof> {
  const provedBy = await mailboxProof(tx, ctx.recipient, meta);
  if (!provedBy) throw new ValidationError(`Sign in, or verify a code emailed to you, before ${what}`);
  return provedBy;
}

/** The proof, the row, and the signer's consent in the chain. */
async function rememberMark(
  tx: DbOrTx,
  ctx: CeremonyContext,
  meta: ActionMeta,
  mark: { kind: MarkKind; png: Buffer; mode: AdoptionMode },
): Promise<void> {
  const provedBy = await requireMailboxProof(
    tx,
    ctx,
    meta,
    `saving ${mark.kind === "initials" ? "initials" : "a signature"} for future documents`,
  );
  await saveSignature(tx, {
    email: ctx.recipient.email,
    kind: mark.kind,
    png: mark.png,
    mode: mark.mode,
    verifiedAt: new Date(),
    originDocumentId: ctx.doc.id,
    originRecipientId: ctx.recipient.id,
  });
  await appendEvent(tx, {
    documentId: ctx.doc.id,
    type: "signature_remembered",
    payload: {
      recipientId: ctx.recipient.id,
      kind: mark.kind,
      consentTextVersion: CONSENT_TEXT_VERSION,
      pngSha256: createHash("sha256").update(mark.png).digest("hex"),
      provedBy,
    },
    actor: actorOf(ctx.recipient, meta),
  });
}

/** The reuse is written to the chain. */
async function applySavedMark(
  tx: DbOrTx,
  ctx: CeremonyContext,
  meta: ActionMeta,
  kind: MarkKind,
): Promise<Buffer> {
  const provedBy = await requireMailboxProof(tx, ctx, meta, `using ${savedMark(kind)}`);
  const saved = await findSavedSignature(tx, ctx.recipient.email, kind);
  if (!saved) {
    throw new ValidationError(
      `No saved ${kind === "initials" ? "initials" : "signature"} for this email address`,
    );
  }
  // Throws rather than repairing: ink that nobody's consent covers must never reach a legal document.
  const bytes = await readSavedSignature(saved);
  await appendEvent(tx, {
    documentId: ctx.doc.id,
    type: "signature_reused",
    payload: {
      recipientId: ctx.recipient.id,
      kind,
      mode: saved.adoptMode,
      pngSha256: saved.imageSha256,
      savedAt: saved.lastUsedAt.toISOString(),
      consentTextVersion: CONSENT_TEXT_VERSION,
      provedBy,
    },
    actor: actorOf(ctx.recipient, meta),
  });
  await markSavedSignatureUsed(tx, saved.id);
  return bytes;
}

/**
 * `mode` is the evidence of how the mark was made. Re-adoption writes the next versioned key: storage is
 * write-once.
 */
export async function adoptSignature(
  db: Db,
  token: string,
  args: { mode: AdoptionMode; typedName?: string; png?: Buffer; remember?: boolean },
  meta: ActionMeta,
): Promise<{ key: string }> {
  return db.transaction(async (tx) => {
    const ctx = await requireActiveCeremonyLocked(tx, token);
    await requireOtpSatisfied(tx, ctx, meta);
    await requireConsent(tx, ctx);
    if (!args.png) throw new ValidationError("A signature PNG is required");
    assertSignaturePng(args.png);
    const key = await storeVersionedPng(ctx.recipient.id, args.png);
    await appendEvent(tx, {
      documentId: ctx.doc.id,
      type: "signature_adopted",
      payload: { recipientId: ctx.recipient.id, mode: args.mode },
      actor: actorOf(ctx.recipient, meta),
    });

    if (args.remember) {
      await rememberMark(tx, ctx, meta, { kind: "signature", png: args.png, mode: args.mode });
    }

    return { key };
  });
}

/**
 * Becomes this document's master. Initials have no master, so a saved set is applied field by field
 * (`insertField` with `saved`).
 */
export async function adoptSavedSignature(
  db: Db,
  token: string,
  meta: ActionMeta,
): Promise<{ key: string }> {
  return db.transaction(async (tx) => {
    const ctx = await requireActiveCeremonyLocked(tx, token);
    await requireOtpSatisfied(tx, ctx, meta);
    await requireConsent(tx, ctx);
    const bytes = await applySavedMark(tx, ctx, meta, "signature");
    return { key: await storeVersionedPng(ctx.recipient.id, bytes) };
  });
}

/**
 * The row, its bytes, and the act in the chain. Needs the mailbox proof and nothing else: withdrawing consent
 * must not wait on agreeing to sign.
 */
export async function forgetSavedMark(
  db: Db,
  token: string,
  kind: MarkKind,
  meta: ActionMeta,
): Promise<{ deleted: boolean }> {
  return db.transaction(async (tx) => {
    const ctx = await requireActiveCeremonyLocked(tx, token);
    await requireMailboxProof(tx, ctx, meta, `deleting ${savedMark(kind)}`);
    if (!(await findSavedSignature(tx, ctx.recipient.email, kind))) return { deleted: false };
    await appendEvent(tx, {
      documentId: ctx.doc.id,
      type: "signature_forgotten",
      payload: { recipientId: ctx.recipient.id, kind },
      actor: actorOf(ctx.recipient, meta),
    });
    await forgetSignature(tx, ctx.recipient.email, kind);
    return { deleted: true };
  });
}

/**
 * Never default this: a guess would record a photograph of paper in the hash chain as a mark drawn in the
 * browser.
 */
function requireMode(mode: AdoptionMode | undefined): AdoptionMode {
  if (!mode) throw new ValidationError("An inline signature must carry its adoption mode");
  return mode;
}

export async function insertField(
  db: Db,
  token: string,
  args: {
    fieldId: string;
    value?: string;
    signaturePng?: Buffer;
    signatureMode?: AdoptionMode;
    /** A proved mailbox only. */
    remember?: boolean;
    /** Apply the mailbox's saved mark of this field's kind, instead of a PNG or the master. */
    saved?: boolean;
  },
  meta: ActionMeta,
): Promise<FieldRow> {
  return db.transaction(async (tx) => {
    const ctx = await requireActiveCeremonyLocked(tx, token);
    await requireOtpSatisfied(tx, ctx, meta);
    await requireConsent(tx, ctx);
    const field = await ownEditableField(tx, ctx, args.fieldId);
    const now = new Date();
    let updated: FieldRow;
    let eventValue: string;
    if (field.type === "signature" || field.type === "initials") {
      let bytes: Buffer;
      if (args.signaturePng) {
        assertSignaturePng(args.signaturePng);
        bytes = args.signaturePng;
        // An inline PNG is an adoption made directly on the field.
        const mode = requireMode(args.signatureMode);
        await appendEvent(tx, {
          documentId: ctx.doc.id,
          type: "signature_adopted",
          payload: { recipientId: ctx.recipient.id, mode },
          actor: actorOf(ctx.recipient, meta),
        });
        if (args.remember) await rememberMark(tx, ctx, meta, { kind: field.type, png: bytes, mode });
      } else if (args.saved) {
        bytes = await applySavedMark(tx, ctx, meta, field.type);
      } else {
        const masterKey = await latestAdoptionKey(ctx.recipient.id);
        if (!masterKey)
          throw new ValidationError("Adopt a signature first, or provide one with the request");
        bytes = await getObject(masterKey);
      }
      const key = await storeVersionedPng(field.id, bytes);
      [updated] = await tx
        .update(fields)
        .set({ signatureImageKey: key, value: null, insertedAt: now })
        .where(eq(fields.id, field.id))
        .returning();
      eventValue = key; // evidence rule: signatures carry the stored image key
    } else {
      const value = args.value;
      if (typeof value !== "string" || value.length === 0)
        throw new ValidationError("A value is required for this field");
      if (value.length > MAX_FIELD_VALUE_CHARS)
        throw new ValidationError(`A field value is at most ${MAX_FIELD_VALUE_CHARS} characters`);
      if (field.type === "checkbox" && value !== "checked")
        throw new ValidationError('A checkbox is either "checked" or cleared');
      // Checked against the options stored on the field, never against what the client rendered: a value the sender
      // never offered must not reach the audit chain.
      if (isChoiceType(field.type) && !(field.options ?? []).includes(value))
        throw new ValidationError("That is not one of the choices for this field");
      if (field.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(value))
        throw new ValidationError("Dates use the YYYY-MM-DD format");
      // Deliberately the loosest shape: a false refusal here costs a signature.
      if (field.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
        throw new ValidationError("That does not look like an email address");
      [updated] = await tx
        .update(fields)
        .set({ value, insertedAt: now })
        .where(eq(fields.id, field.id))
        .returning();
      eventValue = value;
    }
    await appendEvent(tx, {
      documentId: ctx.doc.id,
      type: "field_completed",
      payload: {
        recipientId: ctx.recipient.id,
        fieldId: field.id,
        fieldType: field.type,
        value: eventValue,
      },
      presentedStateHash: await currentPresentedState(tx, ctx.doc.id),
      actor: actorOf(ctx.recipient, meta),
    });
    return updated;
  });
}

/** Unchecking a checkbox is a clear. Idempotent on empty fields. */
export async function clearField(
  db: Db,
  token: string,
  args: { fieldId: string },
  meta: ActionMeta,
): Promise<void> {
  await db.transaction(async (tx) => {
    const ctx = await requireActiveCeremonyLocked(tx, token);
    await requireOtpSatisfied(tx, ctx, meta);
    await requireConsent(tx, ctx);
    const field = await ownEditableField(tx, ctx, args.fieldId);
    if (!field.insertedAt) return;
    await tx
      .update(fields)
      .set({ value: null, signatureImageKey: null, insertedAt: null })
      .where(eq(fields.id, field.id));
    await appendEvent(tx, {
      documentId: ctx.doc.id,
      type: "field_cleared",
      payload: { recipientId: ctx.recipient.id, fieldId: field.id },
      presentedStateHash: await currentPresentedState(tx, ctx.doc.id),
      actor: actorOf(ctx.recipient, meta),
    });
  });
}

/**
 * Not put through insertField's checks, on purpose: none of these is signer input, and a check that throws at
 * the last step would leave a document nobody can finish.
 */
const AUTO_VALUES: Record<string, (r: RecipientRow, now: Date) => string> = {
  date: (_r, now) => now.toISOString().slice(0, 10), // YYYY-MM-DD, UTC
  name: (r) => r.name,
  email: (r) => r.email,
};

/** Each is its own audit event, so the certificate says what the person actually did. */
const FINISH_EVENT = {
  signer: "recipient_completed",
  approver: "recipient_approved",
  viewer: "recipient_acknowledged",
} as const;

/** `complete`: the whole document is now done. `already` keeps its meaning for a client that reads only that. */
type FinishResult = { already: boolean; complete: boolean };

export async function completeCeremony(
  db: Db,
  token: string,
  meta: ActionMeta,
): Promise<FinishResult> {
  return finishTurn(db, token, meta, "signer");
}

/** The same turn, consent, OTP and completion rules as a signer. */
export async function approveCeremony(
  db: Db,
  token: string,
  meta: ActionMeta,
): Promise<FinishResult> {
  return finishTurn(db, token, meta, "approver");
}

/** The same rules; the next stage is invited only after it. */
export async function acknowledgeCeremony(
  db: Db,
  token: string,
  meta: ActionMeta,
): Promise<FinishResult> {
  return finishTurn(db, token, meta, "viewer");
}

async function finishTurn(
  db: Db,
  token: string,
  meta: ActionMeta,
  role: keyof typeof FINISH_EVENT,
): Promise<FinishResult> {
  return db.transaction(async (tx) => {
    // Lock the documents row, then read everything fresh under it. Otherwise the last two signers completing at
    // once each see the other open, and the document stays pending forever.
    const { doc: { id: docId } } = await resolveCeremony(tx, token);
    await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, docId)).for("update");
    const ctx = await resolveCeremony(tx, token);
    const { doc, recipient } = ctx;
    // First, so a duplicate submit gets { already: true }, not "document is completed". A replay still reports
    // whether everyone has signed.
    if (recipient.completedAt) return { already: true, complete: doc.completedAt !== null };
    if (doc.status !== "pending")
      throw new InvalidStateError(`Document is ${doc.status}, so signing is closed`);
    // An approver cannot sign, and a signer cannot skip their fields by calling the approval endpoint.
    if (recipient.role !== role)
      throw new ValidationError(`This link is for a ${recipient.role}, not a ${role}`);
    const signers = await listSigners(tx, doc.id);
    if (!isActionableTurn(doc, signers, recipient))
      throw new TurnError("It is not your turn to sign yet");
    await requireOtpSatisfied(tx, ctx, meta);
    await requireConsent(tx, ctx);

    const own = await tx
      .select()
      .from(fields)
      .where(and(eq(fields.documentId, doc.id), eq(fields.recipientId, recipient.id)));
    const missing = own.filter((f) => f.required && !f.insertedAt && !AUTO_VALUES[f.type]);
    if (missing.length > 0)
      throw new ValidationError(`Required fields are incomplete: ${missing.length} left to fill`);

    // Completion mutex: the loser of a concurrent double submit does nothing.
    const now = new Date();
    const won = await tx
      .update(recipients)
      .set({ completedAt: now })
      .where(and(eq(recipients.id, recipient.id), isNull(recipients.completedAt)))
      .returning({ id: recipients.id });
    if (won.length === 0) return { already: true, complete: doc.completedAt !== null };

    for (const f of own) {
      if (f.insertedAt || f.readOnly) continue;
      const auto = AUTO_VALUES[f.type];
      if (!auto) continue;
      const value = auto(recipient, now);
      await tx.update(fields).set({ value, insertedAt: now }).where(eq(fields.id, f.id));
      await appendEvent(tx, {
        documentId: doc.id,
        type: "field_completed",
        payload: { recipientId: recipient.id, fieldId: f.id, fieldType: f.type, value },
        presentedStateHash: await currentPresentedState(tx, doc.id),
        actor: actorOf(recipient, meta),
      });
    }

    const exercised = exercisedAuthMethod(doc, recipient);
    await appendEvent(tx, {
      documentId: doc.id,
      type: FINISH_EVENT[role],
      payload: { recipientId: recipient.id, finishTextVersion: doc.finishTextVersion },
      presentedStateHash: await currentPresentedState(tx, doc.id),
      actor: actorOf(recipient, meta, exercised),
    });
    // The webhook and the bell say "signed", so they stay quiet for an approval or an acknowledgement.
    if (role === "signer") {
      await emitWebhookEvent(tx, "recipient.signed", doc, {
        recipientId: recipient.id,
        name: recipient.name,
        email: recipient.email,
      });
      await notifyDocumentEvent(tx, {
        event: "recipient.signed",
        doc,
        actorName: recipient.name,
      });
    }

    const owner = await ownerEmailOf(tx, doc.ownerId);
    if (owner) {
      await enqueueJob(tx, "email.send", {
        ...ownerSignedNotice({ doc, owner: { email: owner }, recipient }),
      });
    }

    const open = signers.filter((s) => s.id !== recipient.id && !s.completedAt && !s.declinedAt);
    if (open.length === 0) {
      // The completion notices ship from the seal pipeline, with the sealed artifact attached.
      const completed = await tx
        .update(documents)
        .set({ completedAt: now })
        .where(and(eq(documents.id, doc.id), isNull(documents.completedAt)))
        .returning({ id: documents.id });
      // The one place a document becomes complete. The lock and the mutex above make it once; the guard keeps it
      // once if that ever changes.
      if (completed.length > 0) {
        await emitSuiteEvent(tx, {
          type: "corsac.document.completed",
          subject: { documentId: doc.id },
          // Signers, approvers and viewers, not CC.
          data: { recipientCount: signers.length },
        });
      }
      const { seq, eventHash } = await appendEvent(tx, {
        documentId: doc.id,
        type: "completed",
        payload: {},
      });
      await enqueueJob(tx, "seal.terminal", { documentId: doc.id }, {
        idempotencyKey: `seal:${doc.id}`,
      });
      await enqueueJob(tx, "chain.anchor", { documentId: doc.id, seq, headHash: eventHash }, {
        idempotencyKey: `anchor:${doc.id}:${seq}`,
        maxAttempts: 11, // the same as seal.timestamp: backoff spreads over about 24 h of TSA outage
      });
      // No artifact URLs: the vtoken is minted at seal time, and document.sealed carries them.
      await emitWebhookEvent(tx, "document.completed", doc);
      await notifyDocumentEvent(tx, { event: "document.completed", doc });
    } else if (doc.ordering === "sequential") {
      const nextOrder = Math.min(...open.map(signerOrder));
      for (const s of open) {
        if (signerOrder(s) !== nextOrder || s.sentAt) continue;
        await tx.update(recipients).set({ sentAt: now }).where(eq(recipients.id, s.id));
        await appendEvent(tx, {
          documentId: doc.id,
          type: "sent",
          payload: { recipientId: s.id, email: s.email },
        });
        // Including the owner's own row: a sender who signs waits for this mail too (see isOwnerRecipient).
        await enqueueJob(tx, "email.send", {
          ...yourTurnEmail({ doc, recipient: s, branding: await getBranding(tx) }),
        });
      }
    }
    return { already: false, complete: open.length === 0 };
  });
}

/** One decline ends the document: both timestamps in one transaction. */
export async function declineCeremony(
  db: Db,
  token: string,
  args: { reason: string },
  meta: ActionMeta,
): Promise<void> {
  await db.transaction(async (tx) => {
    if (!args.reason?.trim()) throw new ValidationError("A reason is required to decline");
    // Lock and re-read under it, as completeCeremony does: a sign-and-decline race would set both timestamps and
    // seal an executed contract with a DECLINED banner.
    const ctx = await requireActiveCeremonyLocked(tx, token);
    // Decline ends the document and records this signer as the actor, so it must prove mailbox control, or a
    // forwarded link could terminate the agreement.
    await requireOtpSatisfied(tx, ctx, meta);
    const { doc, recipient, signers } = ctx;
    // A viewer has nothing to decline.
    if (recipient.role === "viewer")
      throw new ValidationError("A viewer acknowledges the document and cannot decline it");
    const now = new Date();
    await tx
      .update(recipients)
      .set({ declinedAt: now, declineReason: args.reason })
      .where(eq(recipients.id, recipient.id));
    await tx.update(documents).set({ declinedAt: now }).where(eq(documents.id, doc.id));
    const { seq, eventHash } = await appendEvent(tx, {
      documentId: doc.id,
      type: "declined",
      payload: { recipientId: recipient.id, reason: args.reason },
      actor: actorOf(recipient, meta),
    });
    await enqueueJob(tx, "seal.terminal", { documentId: doc.id }, {
      idempotencyKey: `seal:${doc.id}`,
    });
    await enqueueJob(tx, "chain.anchor", { documentId: doc.id, seq, headHash: eventHash }, {
      idempotencyKey: `anchor:${doc.id}:${seq}`,
      maxAttempts: 11, // the same as seal.timestamp: backoff spreads over about 24 h of TSA outage
    });
    await emitWebhookEvent(tx, "recipient.declined", doc, {
      recipientId: recipient.id,
      name: recipient.name,
      email: recipient.email,
    });
    await emitWebhookEvent(tx, "document.declined", doc);
    await notifyDocumentEvent(tx, {
      event: "recipient.declined",
      doc,
      actorName: recipient.name,
    });
    const owner = await ownerEmailOf(tx, doc.ownerId);
    if (owner) {
      await enqueueJob(tx, "email.send", {
        ...declineNotice({
          doc, to: owner, recipientName: recipient.name, reason: args.reason, headHash: eventHash,
        }),
      });
    }
    // Previously invited signers hear about it, not the decliner.
    for (const r of signers) {
      if (!r.sentAt || r.id === recipient.id) continue;
      await enqueueJob(tx, "email.send", {
        ...declineNotice({
          doc, to: r.email, recipientName: recipient.name, reason: args.reason, headHash: eventHash,
        }),
      });
    }
  });
}

/**
 * The signer's identity is replaced on the same recipients row, because fields, signing order and every count
 * are keyed on it. That is honest only before the signer has started: no consent and no field of their own
 * completed, so nothing in the chain under this recipientId is the delegate's yet. `recipient_delegated`
 * records where the identity changed, and the certificate reads the earlier events as the delegator's.
 * One transaction: the row, the rotated token (the old link and any code verified on it die), the events and
 * the mail.
 */
export async function delegateCeremony(
  db: Db,
  token: string,
  args: { name: string; email: string; reason: string },
  meta: ActionMeta,
): Promise<{ recipientId: string }> {
  // A hand-over mails an address the sender never chose: off on the playground, whatever the document's setting
  // says.
  refuseOnPlayground("Passing a document to someone else");
  // Each call emails a real person: throttle per link before any database work.
  if (!rateLimit("delegate", token, { max: 5, windowMs: 10 * 60_000 }))
    throw new RateLimitedError("Too many attempts. Try again shortly");
  return db.transaction(async (tx) => {
    // Lock and re-read under it: a delegation must not race the signer's completion or a void.
    const ctx = await requireActiveCeremonyLocked(tx, token);
    // As consequential as declining, and the actor is this signer: prove mailbox control first.
    await requireOtpSatisfied(tx, ctx, meta);
    const { doc, recipient } = ctx;
    // A delegation rotates the token, which resets the per-link limit, so this one is per document: a chain of
    // hand-overs cannot be a mail cannon.
    if (!rateLimit("delegate-doc", doc.id, { max: 5, windowMs: 60 * 60_000 }))
      throw new RateLimitedError("Too many hand-overs on this document. Try again later");

    const to = { name: args.name.trim(), email: args.email.trim() };
    const reason = args.reason.trim();
    const everyone = await tx.select().from(recipients).where(eq(recipients.documentId, doc.id));
    assertDelegable({
      allowed: doc.signersMayDelegate,
      recipient,
      consented: await hasConsented(tx, doc.id, recipient.id),
      completedAField: await hasCompletedAField(tx, doc.id, recipient.id),
      onDocument: everyone,
      ownerEmail: await ownerEmailOf(tx, doc.ownerId),
      to,
      reason,
    });

    const from = { name: recipient.name, email: recipient.email };
    const now = new Date();
    // The delegator knows the access code, so it is deleted, never inherited. authMethod stays email_link_code, so
    // the delegate is refused everything until the sender sets a new code: fail closed, never open.
    const hadAccessCode = recipient.authMethod === "email_link_code";
    if (hadAccessCode)
      await tx.delete(recipientAccessCodes).where(eq(recipientAccessCodes.recipientId, recipient.id));
    const [updated] = await tx
      .update(recipients)
      .set({
        ...to,
        signingToken: newSigningToken(),
        // First-touch and render evidence belonged to the old person, and the reminder cap is the new one's to spend.
        sentAt: now,
        openedAt: null,
        viewedAt: null,
        reminderCount: 0,
        lastRemindedAt: null,
        delegatedAt: now,
        delegatedFrom: `${from.name} <${from.email}>`,
      })
      .where(eq(recipients.id, recipient.id))
      .returning();

    const exercised = otpRequiredFor(doc, recipient) ? "email_link_otp" : "email_link";
    const { eventHash } = await appendEvent(tx, {
      documentId: doc.id,
      type: "recipient_delegated",
      payload: {
        recipientId: recipient.id,
        from,
        to,
        reason,
        ...(hadAccessCode ? { accessCodeCleared: true } : {}),
      },
      actor: actorOf(recipient, meta, exercised),
    });
    await appendEvent(tx, {
      documentId: doc.id,
      type: "sent",
      payload: { recipientId: recipient.id, email: to.email },
    });
    // authMethod is untouched, so the delegate meets the same step-up.
    const branding = await getBranding(tx);
    await enqueueJob(tx, "email.send", {
      ...delegatedInviteEmail({
        doc,
        recipient: updated,
        fromName: from.name,
        reason,
        needsAccessCode: hadAccessCode,
        branding,
      }),
    });
    const owner = await ownerEmailOf(tx, doc.ownerId);
    if (owner && owner.toLowerCase() !== from.email.toLowerCase()) {
      await enqueueJob(tx, "email.send", {
        ...delegationNotice({
          doc,
          to: owner,
          from,
          delegate: to,
          reason,
          headHash: eventHash,
          accessCodeCleared: hadAccessCode,
          branding,
        }),
      });
    }
    return { recipientId: recipient.id };
  });
}
