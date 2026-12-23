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

/** This module never writes: every mutation lives in actions.ts. */

export type DocumentRow = typeof documents.$inferSelect;
export type RecipientRow = typeof recipients.$inferSelect;
export type FieldRow = typeof fields.$inferSelect;

export interface CeremonyContext {
  doc: DocumentRow & { status: DocumentStatus };
  recipient: RecipientRow;
}

/**
 * Crosses to the browser, so it is a pick, never the row: verificationToken is a plaintext capability and
 * sourceFileKey a storage handle.
 */
type CeremonyDoc = Pick<
  DocumentRow,
  "id" | "title" | "testMode" | "ordering" | "consentTextVersion" | "finishTextVersion"
> & { status: DocumentStatus };

/** Identity only, never a signing token. */
type CeremonySigner = Pick<RecipientRow, "id" | "name" | "email" | "role" | "orderIndex">;

/** On every state, because the test watermark renders on all of them. */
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
      /** And every other recipient's inserted values. */
      fields: FieldRow[];
      otpRequired: boolean;
      otpVerified: boolean;
      /** Nothing of the document is served until the code is entered. */
      accessCodeRequired: boolean;
      accessCodeVerified: boolean;
      consented: boolean;
      /** This browser proved the signer's mailbox (`mailboxProof`), so a mark may be saved and a saved one offered. */
      mailboxProven: boolean;
      /**
       * Computed only once the mailbox is proved: the answer itself tells the holder of a forwarded link that this
       * address has signed here before.
       */
      saved: SavedMarks;
      /** Only over TLS (`handoffAvailable()`). */
      handoffAvailable: boolean;
      /** Only decides whether the option is drawn; the action re-checks every rule. */
      canDelegate: boolean;
    }
);

/** An unknown token, a deleted document and a draft are all NotFound. */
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

/** Signers, approvers and viewers, despite the name: all take a turn and count toward completion. CC does not. */
export async function listSigners(dbx: DbOrTx, documentId: string): Promise<RecipientRow[]> {
  return dbx
    .select()
    .from(recipients)
    .where(
      and(eq(recipients.documentId, documentId), inArray(recipients.role, [...PARTICIPANT_ROLES])),
    );
}

/** Unordered signers sort last, as in sendDocument's stage rule. */
export const signerOrder = (r: { orderIndex: number | null }): number =>
  r.orderIndex ?? Number.MAX_SAFE_INTEGER;

/**
 * Parallel: everyone still pending. Sequential: the lowest orderIndex among those with neither completedAt nor
 * declinedAt.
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

/** Set per document, overridable per recipient. */
export function otpRequiredFor(
  doc: Pick<DocumentRow, "otpRequired">,
  recipient: Pick<RecipientRow, "authMethod">,
): boolean {
  return doc.otpRequired || recipient.authMethod === "email_link_otp";
}

export function accessCodeRequiredFor(recipient: Pick<RecipientRow, "authMethod">): boolean {
  return recipient.authMethod === "email_link_code";
}

export interface ProofInputs {
  /** Raw ceremony-cookie value; binds a verified OTP to this browser. */
  otpSession?: string;
  /** Of the person signed in to Corsac in this browser. */
  accountEmail?: string;
}

export type MailboxProof = "code" | "account";

/**
 * Null when nothing proves it; a signing link never does. `code`: a code emailed to the address was verified
 * here. `account`: the person signed in here has the signer's address. It has to match, because a sender can
 * open anybody's ceremony from the dashboard, and their own saved mark must never be one click away on
 * somebody else's signature line.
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

export function exercisedAuthMethod(
  doc: Pick<DocumentRow, "otpRequired">,
  recipient: Pick<RecipientRow, "authMethod">,
): string {
  const otp = otpRequiredFor(doc, recipient);
  if (accessCodeRequiredFor(recipient)) return otp ? "email_link_otp_code" : "email_link_code";
  return otp ? "email_link_otp" : "email_link";
}

/** From the evidence log: a consent_accepted event for this recipient. */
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
 * A sender's prefill is logged with no actor, so the actor tells the two apart. `insertedAt` cannot: a
 * prefilled field has it too.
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

async function ceremonyFields(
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

/** Never writes. */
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
    // Labels and other signers' values are the document's content, so they wait behind the access code with the
    // PDF.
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

/** Requires a pending document, an unfinished recipient and (sequential) their turn. Throws, never writes. */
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
