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
 * Ceremony actions — every mutation of a signing ceremony. Each action is
 * one transaction: the domain write, its audit event (actor = the
 * recipient + request meta, presented-state hash computed AFTER the
 * mutation), and any outbound email all commit or roll back together.
 */

export { type ActionMeta, MAX_SIGNATURE_BYTES } from "./guards";

/**
 * `requireActiveCeremony` under the document row lock, the order finishing, declining and delegating take it. The turn
 * is checked and the write made while nothing else can finish the signer or end the document, so a second tab or a
 * scripted request cannot land its write after the signer finished or the document was declined or voided.
 */
async function requireActiveCeremonyLocked(tx: DbOrTx, token: string) {
  const { doc: { id: docId } } = await resolveCeremony(tx, token);
  await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, docId)).for("update");
  return requireActiveCeremony(tx, token);
}

/**
 * Resolve a signing token to its ceremony state. First-GET side effect:
 * set openedAt + append `link_opened` exactly once — first-touch metadata
 * that never arms anything (mail scanners fire it too, spec §5).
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

/** The JS beacon after the PDF paints — human-verified render. Idempotent. */
export async function recordViewed(db: Db, token: string, meta: ActionMeta): Promise<void> {
  await db.transaction(async (tx) => {
    const ctx = await resolveCeremony(tx, token);
    // The document is not shown before the code, so nothing was viewed.
    await requireAccessCode(tx, ctx, meta);
    await markViewed(tx, ctx, meta);
  });
}

/** Consent click. Counts as a human-verified render too (spec §5). Idempotent. */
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

/**
 * Check the sender-shared access code. Verified state is bound to this
 * browser's ceremony cookie, like the emailed code's (0009).
 */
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
  // Each call emails a real code — throttle per token BEFORE any DB work,
  // or a leaked signing link becomes a spam cannon at the recipient.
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
    // sessionToken binds the verified state to the browser cookie, not the
    // shareable link, so a forwarded link cannot inherit the proof (0009).
    const verified = await verifyOtp(tx, { subject: token, code, documentId: ctx.doc.id, sessionToken });
    return {
      verified,
      // The page was rendered before the code was entered, when it could be
      // told nothing about a saved mark; the proof exists now, so say it now.
      saved: verified ? await savedMarks(tx, ctx.recipient.email) : NOTHING_SAVED,
      lockedUntil: verified ? null : await otpLockedUntil(tx, token),
    };
  });
  // A locked subject refuses every code, the right one included: say so (429, with when), instead of "that code
  // isn't right", which sends the signer back to an inbox that cannot help. Thrown after the commit, so the failure
  // count and its evidence stand.
  if (result.lockedUntil) throw new OtpLockedError(result.lockedUntil);
  return { verified: result.verified, saved: result.saved };
}

const savedMark = (kind: MarkKind): string => (kind === "initials" ? "saved initials" : "a saved signature");

/**
 * The proof that saving, reusing and deleting a kept mark all need (0011).
 * Possession of a forwarded link is not proof of a mailbox. Without proof,
 * anyone holding the URL could seed their own handwriting under the real
 * counterparty's digest, and it would then be offered to that person on every
 * future document on this instance; or be handed the real one.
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

/** Keep a mark for this mailbox's later documents: the proof, the row, and the signer's consent in the chain. */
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

/** The bytes of the mark this mailbox asked us to remember, with the reuse written to the chain. */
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
  // Throws on mismatch rather than repairing: applying ink that nobody's
  // consent covers to a legal document is not a recoverable condition.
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
 * Adopt a signature for one-click reuse. The client always sends the
 * rendered PNG (typed adoptions rasterize client-side with the OFL fonts);
 * `mode` is the evidence of how it was made. Re-adoption writes the next
 * versioned key — write-once storage, nothing is overwritten.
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
 * Adopt the signature this mailbox asked us to remember, as this document's
 * master: every signature field after it is one click, as after a fresh
 * adoption. Initials have no master, so a saved set is applied field by field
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
 * The signer deletes a mark they saved: the row and its bytes, and their act
 * in the chain. Needs the proof and nothing else of the ceremony, because
 * withdrawing consent must not wait on agreeing to sign this document.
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
 * An inline PNG must say how it was made. This used to default to "draw",
 * which was harmless while draw was the only raster mode and became a lie the
 * moment uploads existed — it would stamp a photograph of paper into the
 * hash chain as a mark drawn in the browser. An unlabelled raster is a bug in
 * the caller, not a signature to record under a guess.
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
    /** Keep the inline mark for this mailbox's later documents (a proved mailbox only). */
    remember?: boolean;
    /** Apply the mark of this field's kind that the mailbox saved, instead of a PNG or the master. */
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
        // An inline PNG is an adoption exercised directly on the field.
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
      // Checked against the options stored on the field, never against what
      // the client rendered: a picked value is evidence, so a value the sender
      // never offered must not reach the audit chain.
      if (isChoiceType(field.type) && !(field.options ?? []).includes(value))
        throw new ValidationError("That is not one of the choices for this field");
      if (field.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(value))
        throw new ValidationError("Dates use the YYYY-MM-DD format");
      // Deliberately the loosest shape that is still a shape: one @, something
      // either side, a dot in the domain. No format library and no per-type
      // presets — every preset is a locale bug waiting ("that IS a valid Irish
      // postcode"), and this runs upstream of appendEvent on a legally binding
      // surface, where a false refusal costs a signature.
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

/** Mirror of insertField. Unchecking a checkbox is a clear. Idempotent on empty fields. */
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
 * date/name/email fields left empty fill themselves at completion (spec §5).
 *
 * These values are NOT put through insertField's checks, on purpose. None of
 * them is signer input: the date is generated here, and name/email are the
 * recipient row, already `z.string().email()`-checked at every path that
 * creates a recipient. Re-checking would only add a way for completion to
 * throw at the last step of a ceremony with nothing the signer could fix —
 * an unfinishable document to prevent a value the sender already typed.
 */
const AUTO_VALUES: Record<string, (r: RecipientRow, now: Date) => string> = {
  date: (_r, now) => now.toISOString().slice(0, 10), // YYYY-MM-DD, UTC
  name: (r) => r.name,
  email: (r) => r.email,
};

/**
 * How each role finishes its turn. A signer completes (and owns fields); an
 * approver approves; a viewer acknowledges. Each is its own audit event so the
 * certificate says what the person actually did.
 */
const FINISH_EVENT = {
  signer: "recipient_completed",
  approver: "recipient_approved",
  viewer: "recipient_acknowledged",
} as const;

/**
 * What a finished turn answers. `complete` says the whole document is now
 * done, so the last person to act is told everyone has finished rather than
 * being promised an email "once every signer has finished". It is added
 * beside `already`, which keeps its meaning, so an older client reading only
 * `already` is unaffected.
 */
export type FinishResult = { already: boolean; complete: boolean };

export async function completeCeremony(
  db: Db,
  token: string,
  meta: ActionMeta,
): Promise<FinishResult> {
  return finishTurn(db, token, meta, "signer");
}

/** An approver's Approve. Same turn, consent, OTP and completion rules as a signer. */
export async function approveCeremony(
  db: Db,
  token: string,
  meta: ActionMeta,
): Promise<FinishResult> {
  return finishTurn(db, token, meta, "approver");
}

/** A viewer's "I have read this". Same rules; the next stage is invited only after it. */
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
    // Serialize completions per document: lock the documents row, then read
    // everything fresh under the lock. Without this, the last two signers
    // completing concurrently each still see the other open — neither takes
    // the all-done branch and the document stays pending forever.
    const { doc: { id: docId } } = await resolveCeremony(tx, token);
    await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, docId)).for("update");
    const ctx = await resolveCeremony(tx, token);
    const { doc, recipient } = ctx;
    // Own-completion fast-path FIRST: a final signer's duplicate submit gets
    // { already: true }, not "document is completed" — uniform idempotency.
    // A replay still reports the document's state: a last signer whose first
    // answer was lost should still hear that everyone has signed.
    if (recipient.completedAt) return { already: true, complete: doc.completedAt !== null };
    if (doc.status !== "pending")
      throw new InvalidStateError(`Document is ${doc.status}, so signing is closed`);
    // A link only does what its role does: an approver cannot "sign" and a
    // signer cannot skip their fields by calling the approval endpoint.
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

    // Completion mutex — the loser of a concurrent double-submit no-ops.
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
    // The webhook and the bell say "signed"; an approval or an acknowledgement
    // is not a signature, so they stay quiet (the owner's email and the audit
    // log carry it).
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
      // Everyone with a turn is done: the document completes and the seal pipeline
      // takes over — completion notices ship from there, with the sealed
      // artifact attached (spec §6/§7).
      const completed = await tx
        .update(documents)
        .set({ completedAt: now })
        .where(and(eq(documents.id, doc.id), isNull(documents.completedAt)))
        .returning({ id: documents.id });
      // The one place a document becomes complete. The documents row is locked
      // and the recipient mutex was won above, so this is once; the guard keeps
      // it once if that ever changes.
      if (completed.length > 0) {
        await emitSuiteEvent(tx, {
          type: "corsac.document.completed",
          subject: { documentId: doc.id },
          // Everyone with a turn (signers, approvers, viewers; not CC).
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
        maxAttempts: 11, // §6 TSA-outage parity with seal.timestamp: backoff spreads ≈ 24 h
      });
      // No artifact URLs here — the vtoken is minted at seal time, and the
      // document.sealed event carries them (never fabricated early).
      await emitWebhookEvent(tx, "document.completed", doc);
      await notifyDocumentEvent(tx, { event: "document.completed", doc });
    } else if (doc.ordering === "sequential") {
      // Advance: invite the next stage (ties go out together).
      const nextOrder = Math.min(...open.map(signerOrder));
      for (const s of open) {
        if (signerOrder(s) !== nextOrder || s.sentAt) continue;
        await tx.update(recipients).set({ sentAt: now }).where(eq(recipients.id, s.id));
        await appendEvent(tx, {
          documentId: doc.id,
          type: "sent",
          payload: { recipientId: s.id, email: s.email },
        });
        // Including the owner's own row: "it is your turn" is exactly the
        // mail a sender-signer sits waiting for (see isOwnerRecipient).
        await enqueueJob(tx, "email.send", {
          ...yourTurnEmail({ doc, recipient: s, branding: await getBranding(tx) }),
        });
      }
    }
    return { already: false, complete: open.length === 0 };
  });
}

/** One decline ends the document (spec §4): both timestamps in one transaction. */
export async function declineCeremony(
  db: Db,
  token: string,
  args: { reason: string },
  meta: ActionMeta,
): Promise<void> {
  await db.transaction(async (tx) => {
    if (!args.reason?.trim()) throw new ValidationError("A reason is required to decline");
    // Lock the document row and re-read under it, exactly as completeCeremony
    // does. Without the lock a sign-and-decline race sets both completedAt and
    // declinedAt, and deriveStatus then ranks declined over completed — sealing
    // an executed contract with a DECLINED banner (migration 0007 also makes
    // the torn state a constraint violation).
    const { doc: { id: docId } } = await resolveCeremony(tx, token);
    await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, docId)).for("update");
    const ctx = await requireActiveCeremony(tx, token);
    // Decline is destructive — it kills the document, seals a terminal
    // artifact, and mails every party, recording this signer as the actor. It
    // must prove mailbox control just like every other mutation, or a
    // forwarded link on an OTP-required document terminates the agreement.
    await requireOtpSatisfied(tx, ctx, meta);
    const { doc, recipient, signers } = ctx;
    // A viewer acknowledges; there is nothing for them to decline.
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
      maxAttempts: 11, // §6 TSA-outage parity with seal.timestamp: backoff spreads ≈ 24 h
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
    // Previously-invited signers hear about it; the decliner performed it.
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
 * "Ask someone else to sign" (0028). The signer's identity is replaced ON THE
 * SAME recipients row rather than a successor row being created: the fields,
 * the signing order and every "who is still to sign" count are keyed on that
 * row, so a successor would mean moving fields and teaching the completion
 * arithmetic, the certificate roster and the API to skip a dead row.
 *
 * What keeps one row honest is that the hand-over is only possible before the
 * signer has started: no consent (which is keyed on the row) and no field of
 * their own completed, so nothing in the chain under this recipientId is
 * evidence of the delegate yet. The chain's earlier events under it (opened,
 * viewed, a code requested) were the delegator's, and `recipient_delegated`
 * records where the identity changed; the certificate reads them that way.
 *
 * One transaction: the row, the rotated token (the old link dies with the old
 * identity, and with it any code verified on it), the events, and the mail.
 * Test-mode documents may delegate: the whole ceremony is exercisable there,
 * and the mail is held back by the same gate as every other message.
 */
export async function delegateCeremony(
  db: Db,
  token: string,
  args: { name: string; email: string; reason: string },
  meta: ActionMeta,
): Promise<{ recipientId: string }> {
  // A hand-over mails an address the sender never chose: off on the playground,
  // whatever the document's own setting says (updateSendSettings refuses it too).
  refuseOnPlayground("Passing a document to someone else");
  // Each call emails a real person: throttle per link before any DB work.
  if (!rateLimit("delegate", token, { max: 5, windowMs: 10 * 60_000 }))
    throw new RateLimitedError("Too many attempts. Try again shortly");
  return db.transaction(async (tx) => {
    // Lock and re-read under it, as decline does: a delegation must not race
    // the signer's own completion or a void.
    const { doc: { id: docId } } = await resolveCeremony(tx, token);
    await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, docId)).for("update");
    const ctx = await requireActiveCeremony(tx, token);
    // Passing the document on is as consequential as declining it, and the
    // actor on the event is this signer: prove mailbox control first.
    await requireOtpSatisfied(tx, ctx, meta);
    const { doc, recipient } = ctx;
    // A second line of defence behind the per-link limit, which a delegation
    // resets by rotating the token: a chain of hand-overs cannot be a mail cannon.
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
    // An access code is a secret the sender shared with THIS person. The
    // delegator knows it and may pass it on, which would make it no gate at
    // all, so it is deleted rather than inherited. authMethod stays
    // email_link_code, so the delegate is met by the gate and refused
    // everything until the sender sets a new code (fail closed, never open).
    const hadAccessCode = recipient.authMethod === "email_link_code";
    if (hadAccessCode)
      await tx.delete(recipientAccessCodes).where(eq(recipientAccessCodes.recipientId, recipient.id));
    const [updated] = await tx
      .update(recipients)
      .set({
        ...to,
        signingToken: newSigningToken(),
        // The new person starts from nothing: first-touch and render evidence
        // belonged to the old one, and the reminder cap is theirs to spend.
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
