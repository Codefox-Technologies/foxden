import { handoffAvailable } from "./handoff";
import { NOTHING_SAVED, savedMarks, type SavedMarks } from "./signature-identity";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { auditEvents, documents, fields, recipients } from "@/lib/db/schema";
import { deriveStatus, type DocumentStatus } from "@/lib/lifecycle";
import { accessCodeSubject } from "@/lib/access-code";
import { PARTICIPANT_ROLES } from "@/lib/documents/roles";
import { isOtpVerified } from "@/lib/otp";
import { InvalidStateError, NotFoundError, TurnError } from "./errors";
import { playgroundOn } from "@/lib/playground";

/**
 * Read-only ceremony state: token resolution, turn order, consent/OTP
 * derivation, and the presented snapshot. Every mutation lives in
 * actions.ts — this module never writes.
 */

export type DocumentRow = typeof documents.$inferSelect;
export type RecipientRow = typeof recipients.$inferSelect;
export type FieldRow = typeof fields.$inferSelect;

export interface CeremonyContext {
  doc: DocumentRow & { status: DocumentStatus };
  recipient: RecipientRow;
}

/**
 * What the ceremony is allowed to know about its document. The snapshot
 * crosses to the browser (RSC props and GET /api/sign/[token]), so it is a
 * pick, never the row: verificationToken is a plaintext capability and
 * sourceFileKey is a storage handle — neither belongs on that side.
 */
export type CeremonyDoc = Pick<
  DocumentRow,
  "id" | "title" | "testMode" | "ordering" | "consentTextVersion" | "finishTextVersion"
> & { status: DocumentStatus };

/** Same rule for the signer: identity only — never another (or this) signing token. */
export type CeremonySigner = Pick<RecipientRow, "id" | "name" | "email" | "role" | "orderIndex">;

/** Every state carries testMode: the §8 watermark renders on all of them. */
export type CeremonyState = { testMode: boolean } & (
  | { kind: "waiting" }
  | { kind: "declined" }
  | { kind: "voided" }
  | { kind: "expired" }
  | { kind: "completed_doc" }
  | { kind: "already_signed"; role: CeremonySigner["role"] }
  | {
      kind: "active";
      doc: CeremonyDoc;
      recipient: CeremonySigner;
      /** Own fields plus every other recipient's inserted values (overlay). */
      fields: FieldRow[];
      otpRequired: boolean;
      otpVerified: boolean;
      /** The sender gave this signer a code out of band; nothing of the document is served until it is entered. */
      accessCodeRequired: boolean;
      accessCodeVerified: boolean;
      consented: boolean;
      /**
       * This browser proved the signer's mailbox (`mailboxProof`), so a
       * signature may be saved for later documents and a saved one offered.
       */
      mailboxProven: boolean;
      /**
       * Which marks this mailbox has saved, to offer. Computed only once the
       * mailbox is proved: the answer itself leaks "this address has signed
       * here before" to whoever holds a forwarded link, so an unproved
       * session is told nothing.
       */
      saved: SavedMarks;
      /** Phone handoff is offered only over TLS — see handoffAvailable(). */
      handoffAvailable: boolean;
      /**
       * Whether the sign page offers "Ask someone else to sign": the sender
       * allowed it and this signer has not started (no consent, no field of
       * their own completed). The action re-checks every rule; this only
       * decides whether the door is drawn.
       */
      canDelegate: boolean;
    }
);

/** Token → live ceremony context. Unknown token, deleted doc, or draft → NotFound (spec §5). */
export async function resolveCeremony(dbx: DbOrTx, token: string): Promise<CeremonyContext> {
  const [rcp] = token
    ? await dbx.select().from(recipients).where(eq(recipients.signingToken, token)).limit(1)
    : [];
  if (!rcp) throw new NotFoundError("Unknown signing link");
  const [doc] = await dbx.select().from(documents).where(eq(documents.id, rcp.documentId)).limit(1);
  const status = doc && !doc.deletedAt ? deriveStatus(doc) : "draft";
  if (!doc || doc.deletedAt || status === "draft") throw new NotFoundError("Unknown signing link");
  return { doc: { ...doc, status }, recipient: rcp };
}

/**
 * Every recipient with a ceremony and a turn: signers, approvers and viewers
 * (CC has neither). The name predates approvers and viewers; they take their
 * turn and count toward completion exactly like a signer.
 */
export async function listSigners(dbx: DbOrTx, documentId: string): Promise<RecipientRow[]> {
  return dbx
    .select()
    .from(recipients)
    .where(
      and(eq(recipients.documentId, documentId), inArray(recipients.role, [...PARTICIPANT_ROLES])),
    );
}

/** Unordered signers sort last — matches sendDocument's stage rule. */
export const signerOrder = (r: { orderIndex: number | null }): number =>
  r.orderIndex ?? Number.MAX_SAFE_INTEGER;

/**
 * Turn rule: parallel — everyone still pending is actionable. Sequential —
 * the actionable stage is the lowest orderIndex among signers with neither
 * completedAt nor declinedAt.
 */
export function isActionableTurn(
  doc: Pick<DocumentRow, "ordering">,
  signers: RecipientRow[],
  recipient: RecipientRow,
): boolean {
  if (doc.ordering !== "sequential") return true;
  const open = signers.filter((s) => !s.completedAt && !s.declinedAt);
  if (open.length === 0) return false;
  return signerOrder(recipient) === Math.min(...open.map(signerOrder));
}

/** OTP step-up: toggleable per document, overridable per recipient (spec §5). */
export function otpRequiredFor(
  doc: Pick<DocumentRow, "otpRequired">,
  recipient: Pick<RecipientRow, "authMethod">,
): boolean {
  return doc.otpRequired || recipient.authMethod === "email_link_otp";
}

/** Access-code step-up (0029): the sender-shared secret, per recipient. */
export function accessCodeRequiredFor(recipient: Pick<RecipientRow, "authMethod">): boolean {
  return recipient.authMethod === "email_link_code";
}

/** What a browser can show for itself: the ceremony cookie, and the account signed in to this instance. */
export interface ProofInputs {
  /** Raw ceremony-cookie value; binds a verified OTP to this browser (0009). */
  otpSession?: string;
  /** The address of the person signed in to Corsac in this browser (lib/ceremony/account.ts). */
  accountEmail?: string;
}

export type MailboxProof = "code" | "account";

/**
 * How this browser proved the signer's mailbox, or null. Saving a signature
 * for later documents, and offering a saved one, need it (migration 0011).
 *
 *   code     a code emailed to the address was verified here.
 *   account  a person is signed in to this instance and their account is at
 *            the signer's address: they are the signer. The address has to
 *            match, because a sender can open anybody's ceremony from the
 *            dashboard (Sign now), and their own saved mark must never be
 *            one click away on somebody else's signature line.
 *
 * Possession of the signing link is neither.
 */
export async function mailboxProof(
  dbx: DbOrTx,
  recipient: Pick<RecipientRow, "email" | "signingToken">,
  inputs: ProofInputs,
): Promise<MailboxProof | null> {
  if (await isOtpVerified(dbx, recipient.signingToken!, inputs.otpSession)) return "code";
  const account = inputs.accountEmail?.trim().toLowerCase();
  return account && account === recipient.email.trim().toLowerCase() ? "account" : null;
}

/** The method this signer exercises, as the certificate cites it. */
export function exercisedAuthMethod(
  doc: Pick<DocumentRow, "otpRequired">,
  recipient: Pick<RecipientRow, "authMethod">,
): string {
  const otp = otpRequiredFor(doc, recipient);
  if (accessCodeRequiredFor(recipient)) return otp ? "email_link_otp_code" : "email_link_code";
  return otp ? "email_link_otp" : "email_link";
}

/**
 * Consent derives from the evidence log — a consent_accepted event for this
 * recipient exists. No column, no cache invalidation; fine at v1 volumes.
 */
export async function hasConsented(
  dbx: DbOrTx,
  documentId: string,
  recipientId: string,
): Promise<boolean> {
  const [row] = await dbx
    .select({ id: auditEvents.id })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.documentId, documentId),
        eq(auditEvents.type, "consent_accepted"),
        sql`${auditEvents.payload}->>'recipientId' = ${recipientId}`,
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * True once this signer has completed a field themselves. A sender's prefill is
 * logged at send with no actor, so the actor is what tells the two apart (a
 * prefilled field also carries insertedAt, so the column cannot).
 */
export async function hasCompletedAField(
  dbx: DbOrTx,
  documentId: string,
  recipientId: string,
): Promise<boolean> {
  const [row] = await dbx
    .select({ id: auditEvents.id })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.documentId, documentId),
        eq(auditEvents.type, "field_completed"),
        isNotNull(auditEvents.actorEmail),
        sql`${auditEvents.payload}->>'recipientId' = ${recipientId}`,
      ),
    )
    .limit(1);
  return !!row;
}

/** Own fields plus every inserted field from other recipients (render overlay). */
export async function ceremonyFields(
  dbx: DbOrTx,
  documentId: string,
  recipientId: string,
): Promise<FieldRow[]> {
  const rows = await dbx
    .select()
    .from(fields)
    .where(eq(fields.documentId, documentId))
    .orderBy(asc(fields.page), asc(fields.y), asc(fields.x));
  return rows.filter((f) => f.recipientId === recipientId || f.insertedAt !== null);
}

/** The discriminated union the /sign/[token] page renders from. Pure read. */
export async function ceremonySnapshot(
  dbx: DbOrTx,
  ctx: CeremonyContext,
  otpSession?: string,
  accountEmail?: string,
): Promise<CeremonyState> {
  const { doc, recipient } = ctx;
  const testMode = doc.testMode;
  if (doc.status === "voided") return { kind: "voided", testMode };
  if (doc.status === "declined") return { kind: "declined", testMode };
  if (doc.status === "completed") return { kind: "completed_doc", testMode };
  if (doc.status === "expired") return { kind: "expired", testMode };
  if (recipient.completedAt) return { kind: "already_signed", role: recipient.role, testMode };
  const signers = await listSigners(dbx, doc.id);
  if (!isActionableTurn(doc, signers, recipient)) return { kind: "waiting", testMode };
  const otpVerified = await isOtpVerified(dbx, recipient.signingToken!, otpSession);
  const accessCodeRequired = accessCodeRequiredFor(recipient);
  const accessCodeVerified =
    !accessCodeRequired ||
    (await isOtpVerified(dbx, accessCodeSubject(recipient.signingToken!), otpSession));
  const consented = await hasConsented(dbx, doc.id, recipient.id);
  const mailboxProven = (await mailboxProof(dbx, recipient, { otpSession, accountEmail })) !== null;
  return {
    kind: "active",
    testMode,
    doc: {
      id: doc.id,
      title: doc.title,
      testMode: doc.testMode,
      ordering: doc.ordering,
      consentTextVersion: doc.consentTextVersion,
      finishTextVersion: doc.finishTextVersion,
      status: doc.status,
    },
    recipient: {
      id: recipient.id,
      name: recipient.name,
      email: recipient.email,
      role: recipient.role,
      orderIndex: recipient.orderIndex,
    },
    // Field labels and other signers' values are the document's content, so
    // they wait behind the access code with the PDF itself.
    fields: accessCodeVerified ? await ceremonyFields(dbx, doc.id, recipient.id) : [],
    otpRequired: otpRequiredFor(doc, recipient),
    otpVerified,
    accessCodeRequired,
    accessCodeVerified,
    consented,
    mailboxProven,
    saved: mailboxProven ? await savedMarks(dbx, recipient.email) : NOTHING_SAVED,
    handoffAvailable: handoffAvailable(),
    canDelegate:
      doc.signersMayDelegate &&
      !playgroundOn() &&
      recipient.role === "signer" &&
      !consented &&
      !(await hasCompletedAField(dbx, doc.id, recipient.id)),
  };
}

/**
 * Shared mutation guard: resolves the token and requires a pending document,
 * an unfinished recipient, and (sequential) the actionable turn. Read-only —
 * it throws, never writes.
 */
export async function requireActiveCeremony(
  dbx: DbOrTx,
  token: string,
): Promise<CeremonyContext & { signers: RecipientRow[] }> {
  const ctx = await resolveCeremony(dbx, token);
  if (ctx.doc.status !== "pending")
    throw new InvalidStateError(`Document is ${ctx.doc.status}, so signing is closed`);
  if (ctx.recipient.completedAt)
    throw new InvalidStateError("You have already signed this document");
  const signers = await listSigners(dbx, ctx.doc.id);
  if (!isActionableTurn(ctx.doc, signers, ctx.recipient))
    throw new TurnError("It is not your turn to sign yet");
  return { ...ctx, signers };
}
