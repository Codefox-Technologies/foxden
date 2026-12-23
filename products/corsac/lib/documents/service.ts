import { getBranding } from "@/lib/branding";
import { getInstanceSettings } from "@/lib/settings";
import type { Role } from "@codefox/shared/access";
import { visibleToViewer } from "./visibility";
import { createHash } from "node:crypto";
import { PDFDocument } from "@cantoo/pdf-lib";
import { and, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { appendEvent, type EventActor } from "@/lib/audit/log";
import { recordAdminEvent } from "@/lib/auth/agents";
import { newToken } from "@codefox/shared/auth/tokens.ts";
import type { Db, DbOrTx } from "@/lib/db/client";
import { documents, fields, recipients, users } from "@/lib/db/schema";
import { currentPresentedState } from "@/lib/documents/presented-state";
import { blockedWords, emailBlockFor } from "@/lib/email/blocked";
import { inviteEmail, voidNotice } from "@/lib/email/templates";
import { newId } from "@/lib/ids";
import { isParticipantRole } from "./roles";
import { enqueueJob } from "@/lib/jobs/service";
import { deriveStatus } from "@/lib/lifecycle";
import { putObject } from "@/lib/storage";
import { emitWebhookEvent } from "@/lib/webhooks/emit";
import { InvalidPdfError, InvalidStateError } from "./errors";
import { assertCanEmail, assertSendToSelf, offOnPlayground, playgroundOn, PlaygroundRefusalError } from "@/lib/playground";
import { takePlaygroundAllowance } from "@/lib/playground-usage";
import { orgName } from "@/lib/config/org";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export { InvalidPdfError, InvalidStateError };

export async function ingestPdf(bytes: Buffer): Promise<{ pageCount: number; sha256: string }> {
  if (bytes.length > MAX_UPLOAD_BYTES) throw new InvalidPdfError("PDF is larger than 25 MB");
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(new Uint8Array(bytes), { ignoreEncryption: false });
  } catch (e) {
    if (String(e).includes("encrypted")) throw new InvalidPdfError("Encrypted PDFs are not supported");
    throw new InvalidPdfError("File is not a readable PDF");
  }
  if (doc.isEncrypted) throw new InvalidPdfError("Encrypted PDFs are not supported");
  return { pageCount: doc.getPageCount(), sha256: createHash("sha256").update(bytes).digest("hex") };
}

interface CreateDocumentInput {
  ownerId: string | null;
  title: string;
  kind?: "document" | "template";
  /** Spec §8 test-mode contract — set at create (API `test_mode` field). */
  testMode?: boolean;
  /** Signing order; omitted → the column default (parallel). Set here so it lands in the creating transaction. */
  ordering?: "parallel" | "sequential";
  pdf: { bytes: Buffer; filename: string };
  /** The record in another suite app it was made for: an "Open in Customers" link on its page, and nothing else. */
  source?: { app: string; kind: string; id: string };
  /** Who created it, in the `created` event's actor slot; omitted where nobody signed in did (seeds, tests). */
  actor?: EventActor;
}

export async function createDocument(dbx: Db, input: CreateDocumentInput): Promise<{ id: string }> {
  const { pageCount, sha256 } = await ingestPdf(input.pdf.bytes);
  const kind = input.kind ?? "document";
  const id = newId("doc");
  const key = `originals/${id}.pdf`;
  // Where this document starts on the sharing ladder. The org's default, not
  // the column's: the column default (`admins`) is the behaviour-preserving
  // floor migration 0015 chose for rows that already existed, and an admin who
  // has since set the org to something else means it for new work too.
  // On the playground it is always `private`: each member's own, nobody else's.
  const { defaultSharing } = await getInstanceSettings(dbx);
  const visibility = playgroundOn() ? "private" : defaultSharing;
  await dbx.transaction(async (tx) => {
    // The playground's daily upload cap; inside the transaction, so a failed upload gives its count back.
    await takePlaygroundAllowance(tx, "uploads", input.ownerId);
    await tx.insert(documents).values({
      id,
      kind,
      title: input.title,
      ownerId: input.ownerId,
      visibility,
      sourceFileKey: key,
      sourceFilename: input.pdf.filename,
      sourceSha256: sha256,
      pageCount,
      testMode: input.testMode ?? false,
      ...(input.ordering ? { ordering: input.ordering } : {}),
      sourceApp: input.source?.app ?? null,
      sourceKind: input.source?.kind ?? null,
      sourceId: input.source?.id ?? null,
      consentTextVersion: 1,
    });
    // putObject before commit: a storage failure aborts the insert. The id is
    // never reused, so an orphan object from a later tx failure is harmless.
    await putObject(key, input.pdf.bytes);
    await appendEvent(tx, { documentId: id, type: "created", payload: { kind }, actor: input.actor });
  });
  return { id };
}

export async function getDocument(dbx: DbOrTx, id: string) {
  const [row] = await dbx.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!row) return null;
  return { ...row, status: deriveStatus(row) };
}

/**
 * Idempotent mint of the public verification token (spec §6) — a plaintext
 * capability with the same posture as signing tokens. The guarded UPDATE
 * only fills a NULL slot, so concurrent calls all read back one winner.
 */
export async function ensureVerificationToken(dbx: DbOrTx, documentId: string): Promise<string> {
  await dbx.update(documents)
    .set({ verificationToken: newToken() })
    .where(and(eq(documents.id, documentId), isNull(documents.verificationToken)));
  const [row] = await dbx.select({ vtoken: documents.verificationToken })
    .from(documents).where(eq(documents.id, documentId));
  if (!row?.vtoken) throw new Error(`document not found: ${documentId}`);
  return row.vtoken;
}

interface ListDocumentsOptions {
  includeTest?: boolean;
  /** Restrict to one kind; undefined → all rows (documents and templates). */
  kind?: "document" | "template";
  /** Page size for keyset pagination; undefined → all rows. */
  limit?: number;
  /** Exclusive keyset cursor: only rows strictly older than this position. */
  before?: { createdAt: string; id: string };
  /** Restrict to one owner; undefined → all owners (admin dashboard, API). */
  ownerId?: string;
  /**
   * Apply the sharing ladder for this viewer.
   *
   * Distinct from `ownerId`, which is a *narrowing* filter the caller chooses
   * (an API key listing its creator's documents, an admin filtering the
   * dashboard to one person). `viewer` is the *access* clause, and omitting it
   * means no access filtering at all — right for the API and MCP paths, which
   * already scope to a single owner and would only be narrowed further, and
   * wrong for any surface that lists more than one person's work. The dashboard
   * passes it; nothing else needs to.
   *
   * `email` is OPTIONAL and only adds the share arm (0018): when present, a
   * document explicitly shared with this address is included too. Omitting it
   * leaves behaviour exactly as it was before shares existed, so every existing
   * caller keeps compiling and listing the same rows.
   */
  viewer?: { id: string; role: Role; email?: string | null };
  /** Only the documents a bulk send made (0030). A narrowing filter, ANDed with the rest. */
  bulkBatchId?: string;
  /** Only those that asked this address for something it has not yet done or declined. A narrowing filter, ANDed with the rest. */
  asked?: string;
  /** The palette's search (`documentMatches`): title or a recipient. A narrowing filter, ANDed with the rest. */
  matching?: string;
  /** The Archive (0039): true lists only archived rows. Every other caller gets none of them. */
  archived?: boolean;
}

/**
 * A document whose title, or one of whose recipients' names or addresses,
 * contains `q`, any case; `%` and `_` are text, not wildcards. It only
 * narrows: every caller ANDs it with the viewer's ladder, so a recipient's
 * address finds no document the viewer could not already open.
 */
const containing = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&")}%`;

export function documentMatches(q: string): SQL {
  const like = containing(q);
  return sql`(${documents.title} ilike ${like} or exists (select 1 from ${recipients} where ${recipients.documentId} = ${documents.id} and (${recipients.name} ilike ${like} or ${recipients.email} ilike ${like})))`;
}

/**
 * The recipients of these documents whose name or address contains `q`: why a search by a person found each one. The
 * caller has already decided the documents are the viewer's to read; nothing here widens that.
 */
export async function matchingRecipients(dbx: DbOrTx, documentIds: string[], q: string) {
  const found = new Map<string, { name: string; email: string; role: string; completedAt: string | undefined }[]>();
  if (!documentIds.length) return found;
  const like = containing(q);
  const rows = await dbx
    .select({ documentId: recipients.documentId, name: recipients.name, email: recipients.email, role: recipients.role, completedAt: recipients.completedAt })
    .from(recipients)
    .where(and(inArray(recipients.documentId, documentIds), or(ilike(recipients.name, like), ilike(recipients.email, like))))
    .orderBy(recipients.orderIndex);
  for (const { documentId, completedAt, ...who } of rows) {
    found.set(documentId, [...(found.get(documentId) ?? []), { ...who, completedAt: completedAt?.toISOString() }]);
  }
  return found;
}

export async function listDocuments(dbx: DbOrTx, opts: ListDocumentsOptions = {}) {
  // Keyset position at MILLISECOND precision: cursors round-trip through JS
  // Dates (ms) while Postgres stores microseconds, so both ORDER BY and the
  // cursor comparison use the truncated value — otherwise same-millisecond
  // rows could be skipped between pages. The id tiebreak totals the order.
  const createdMs = sql`date_trunc('milliseconds', ${documents.createdAt})`;
  const conds = [isNull(documents.deletedAt), opts.archived ? isNotNull(documents.archivedAt) : isNull(documents.archivedAt)];
  if (!opts.includeTest) conds.push(eq(documents.testMode, false));
  if (opts.kind) conds.push(eq(documents.kind, opts.kind));
  if (opts.ownerId) conds.push(eq(documents.ownerId, opts.ownerId));
  if (opts.bulkBatchId) conds.push(eq(documents.bulkBatchId, opts.bulkBatchId));
  if (opts.matching) conds.push(documentMatches(opts.matching));
  if (opts.asked)
    conds.push(
      sql`exists (select 1 from ${recipients} where ${recipients.documentId} = ${documents.id} and lower(${recipients.email}) = lower(${opts.asked}) and ${recipients.sentAt} is not null and ${recipients.completedAt} is null and ${recipients.declinedAt} is null)`,
    );
  // The ladder. ANDed with everything else, never instead of it, so an owner
  // filter can only ever narrow what the viewer was already allowed to see.
  if (opts.viewer) conds.push(visibleToViewer(opts.viewer));
  if (opts.before)
    conds.push(
      sql`(${createdMs}, ${documents.id}) < (${opts.before.createdAt}::timestamptz, ${opts.before.id})`,
    );
  const query = dbx
    .select()
    .from(documents)
    .where(and(...conds))
    .orderBy(desc(createdMs), desc(documents.id));
  const rows = await (opts.limit !== undefined ? query.limit(opts.limit) : query);
  return rows.map((row) => ({ ...row, status: deriveStatus(row) }));
}

/** Sender identity on outbound invites: the owner's name, or the org when ownerless. */
export async function lookupSenderName(dbx: DbOrTx, ownerId: string | null): Promise<string> {
  if (ownerId) {
    const [u] = await dbx
      .select({ name: users.name })
      .from(users)
      .where(and(eq(users.id, ownerId), eq(users.kind, "person")))
      .limit(1);
    if (u) return u.name;
  }
  // An ownerless document, or an agent's: a signer knows the organisation, not its service identity.
  return orgName();
}

/**
 * True when a recipient is the document's own owner (the "I sign too" case
 * from the builder).
 *
 * This used to suppress every outbound email to that address, on the reasoning
 * that the owner reaches the ceremony from their own document page. The first
 * live external envelope proved half of that wrong: the sender who is also a
 * signer waits in their inbox like everybody else, and nothing ever arrives.
 * So the two "it is your turn" mails — the invite at send, and the sequential
 * hand-off — now go to the owner too (worded for them; see `inviteEmail`).
 *
 * What this still suppresses is NAGGING yourself: the reminder sweep and the
 * manual resend. Those exist to chase somebody you cannot reach; the owner is
 * standing in the dashboard with a Sign now button, and a cadence of reminders
 * to your own address is noise charged against a per-recipient cap.
 */
async function isOwnerRecipient(
  dbx: DbOrTx,
  ownerId: string | null,
  recipientEmail: string,
): Promise<boolean> {
  if (!ownerId) return false;
  const [u] = await dbx.select({ email: users.email }).from(users).where(eq(users.id, ownerId)).limit(1);
  return !!u && u.email.toLowerCase() === recipientEmail.toLowerCase();
}

/** The owner's address, or null for an ownerless document, one whose owner is gone, or an agent's: it has no mailbox. */
export async function ownerEmailOf(dbx: DbOrTx, ownerId: string | null): Promise<string | null> {
  if (!ownerId) return null;
  const [u] = await dbx
    .select({ email: users.email })
    .from(users)
    .where(and(eq(users.id, ownerId), eq(users.kind, "person")))
    .limit(1);
  return u?.email ?? null;
}

/**
 * The playground's send-to-self rule over a whole document's recipients: each
 * one, whatever its role, must carry the owner's own address. A no-op on
 * every other install (one branch, no query).
 */
async function assertRecipientsAreOwner(
  dbx: DbOrTx,
  ownerId: string | null,
  rcps: readonly { email: string }[],
): Promise<void> {
  if (!playgroundOn()) return;
  const ownerEmail = await ownerEmailOf(dbx, ownerId);
  for (const r of rcps) assertSendToSelf(ownerEmail, r.email);
}

export interface SendSettings {
  ordering?: "parallel" | "sequential";
  emailSubject?: string | null;
  emailMessage?: string | null;
  /** Document-level OTP step-up: every signer must verify an emailed code. */
  otpRequired?: boolean;
  /** "Signers may delegate" (0028): a signer who has not started may pass their part to someone else. */
  signersMayDelegate?: boolean;
  /** §9 auto-reminders: days between nudges; 0 = off, null = instance default. */
  reminderCadenceDays?: number | null;
  /** §9: max reminders per recipient (manual nudges count); null = instance default. */
  reminderCap?: number | null;
  /** Optional signing deadline; null = never expires. */
  expiresAt?: Date | null;
  /** Signer recipient ids in send order; positions become orderIndex 1..n. */
  signerOrder?: string[];
}

/**
 * Draft-only send configuration (the builder's review panel): ordering,
 * subject/message overrides, reminder cadence/cap and expiry (§9), and
 * signer order indexes assigned by list position. Draft config carries no
 * audit event — like the values set at creation, what matters evidentially
 * is the `sent` events they shape.
 */
export async function updateSendSettings(dbx: Db, docId: string, s: SendSettings): Promise<void> {
  await dbx.transaction(async (tx) => {
    // Lock the document row before reading it (the order complete, decline and void take), so the draft check below
    // holds until commit: two sends, or a send and a void or an edit, cannot both pass it.
    await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, docId)).for("update");
    const doc = await getDocument(tx, docId);
    if (!doc || doc.deletedAt) throw new InvalidStateError(`document not found: ${docId}`);
    if (doc.status !== "draft")
      throw new InvalidStateError("Document is no longer editable: void and reissue");
    // Every setter surface shares this guard: a deadline already behind us
    // would make the doc derived-expired the moment it is sent — invites
    // would go out with every signing link dead on arrival.
    if (s.expiresAt && s.expiresAt.getTime() <= Date.now())
      throw new InvalidStateError("The expiry time is in the past: pick a future deadline");

    const patch: Partial<typeof documents.$inferInsert> = {};
    if (s.ordering !== undefined) patch.ordering = s.ordering;
    if (s.emailSubject !== undefined) patch.emailSubject = s.emailSubject;
    if (s.emailMessage !== undefined) patch.emailMessage = s.emailMessage;
    // An emailed one-time code has nowhere to go for a guest, who has no address.
    if (s.otpRequired && playgroundOn()) assertCanEmail(await ownerEmailOf(tx, doc.ownerId), "A one-time email code");
    if (s.otpRequired !== undefined) patch.otpRequired = s.otpRequired;
    // Delegating hands a signing link to an address the sender never chose,
    // which is mail to a third party: off on the playground.
    if (s.signersMayDelegate && playgroundOn())
      throw new PlaygroundRefusalError(offOnPlayground("Letting signers delegate"));
    if (s.signersMayDelegate !== undefined) patch.signersMayDelegate = s.signersMayDelegate;
    if (s.reminderCadenceDays !== undefined) patch.reminderCadenceDays = s.reminderCadenceDays;
    if (s.reminderCap !== undefined) patch.reminderCap = s.reminderCap;
    if (s.expiresAt !== undefined) patch.expiresAt = s.expiresAt;
    if (Object.keys(patch).length > 0)
      await tx.update(documents).set(patch).where(eq(documents.id, docId));

    if (s.signerOrder) {
      const rows = await tx.select().from(recipients).where(eq(recipients.documentId, docId));
      const signers = new Map(rows.filter((r) => isParticipantRole(r.role)).map((r) => [r.id, r]));
      for (const id of s.signerOrder)
        if (!signers.has(id))
          throw new InvalidStateError(`not a signer on this document: ${id}`);
      for (const [i, id] of s.signerOrder.entries())
        await tx.update(recipients).set({ orderIndex: i + 1 }).where(eq(recipients.id, id));
    }
  });
}

/**
 * Send a draft (spec §4 draft → pending): one transaction sets the document's
 * sentAt, then invites the recipients with a turn due NOW — all of them (parallel) or the
 * lowest-orderIndex stage (sequential; ties are one stage and go out
 * together). Each invitee gets recipient.sentAt, a `sent` event, and an
 * invite enqueued in the same transaction. CCs get nothing at send — they
 * hear about the document at completion (spec §5).
 */
export async function sendDocument(dbx: Db, docId: string, actor?: EventActor): Promise<void> {
  await dbx.transaction(async (tx) => {
    // Lock the document row before reading it (the order complete, decline and void take), so the draft check below
    // holds until commit: two sends, or a send and a void or an edit, cannot both pass it.
    await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, docId)).for("update");
    const doc = await getDocument(tx, docId);
    if (!doc || doc.deletedAt) throw new InvalidStateError(`document not found: ${docId}`);
    if (doc.status !== "draft")
      throw new InvalidStateError(`Document is ${doc.status}: only drafts can be sent`);
    // `updateSendSettings` refuses a past deadline when it is set; one that passed while the draft waited is refused
    // here, or every link would be dead on arrival.
    if (doc.expiresAt && doc.expiresAt.getTime() <= Date.now())
      throw new InvalidStateError("The signing deadline has passed: pick a future one, or remove it, then send");
    // Archive refuses a pending document, so a send must not make an archived one pending (out of every list).
    if (doc.archivedAt) throw new InvalidStateError("This document is archived. Restore it to work on it again.");

    const rcps = await tx.select().from(recipients).where(eq(recipients.documentId, docId));
    // The playground, again at send (it is checked where each recipient was
    // added or changed too): every recipient, CCs included, is the sender.
    await assertRecipientsAreOwner(tx, doc.ownerId, rcps);
    // Everyone with a turn: signers, approvers and viewers. Only signers own
    // fields, so only signers need any.
    const participants = rcps.filter((r) => isParticipantRole(r.role));
    if (!participants.some((r) => r.role === "signer"))
      throw new InvalidStateError("Add at least one signer before sending");
    const placed = await tx
      .select({ recipientId: fields.recipientId, required: fields.required, readOnly: fields.readOnly })
      .from(fields)
      .where(eq(fields.documentId, docId));
    const assigned = new Set(placed.map((f) => f.recipientId));
    // A signer with only optional fields can press Finish having filled none,
    // and the document seals with a certificate and no signature on it. So each
    // signer needs one field they must complete; a read-only one is the sender's.
    const mustFill = new Set(placed.filter((f) => f.required && !f.readOnly).map((f) => f.recipientId));
    for (const s of participants) {
      if (s.role !== "signer") continue;
      if (!assigned.has(s.id)) throw new InvalidStateError(`Recipient "${s.name}" has no fields`);
      if (!mustFill.has(s.id))
        throw new InvalidStateError(
          `Recipient "${s.name}" has no required field, so they could finish without signing: make at least one of their fields required`,
        );
    }

    // The playground's daily send cap, taken only once every refusal above has passed and inside this transaction,
    // so a send that fails gives its count back.
    await takePlaygroundAllowance(tx, "sends", doc.ownerId);
    const now = new Date();
    await tx.update(documents).set({ sentAt: now }).where(eq(documents.id, docId));

    // Freeze sender-set values (read-only locks and prefilled defaults) into the
    // evidence at send. Without this they are shown to the signer but keyed on a
    // null insertedAt, so the seal drops them and the presented-state hash never
    // covers them — a document could seal with a blank box where a material term
    // was displayed. Marking them inserted + logging a field_completed puts them
    // on the same footing as any signer entry: stamped, hashed, and replayable.
    const docFields = await tx.select().from(fields).where(eq(fields.documentId, docId));
    for (const f of docFields) {
      if (f.insertedAt) continue;
      const value = f.signatureImageKey ?? f.value;
      if (value == null) continue; // nothing prefilled — the signer fills it live
      await tx.update(fields).set({ insertedAt: now }).where(eq(fields.id, f.id));
      await appendEvent(tx, {
        documentId: docId,
        type: "field_completed",
        // No actor: this is a sender prefill, not a signer entry. The field's
        // readOnly flag and the null actor distinguish it in the evidence.
        payload: { recipientId: f.recipientId, fieldId: f.id, fieldType: f.type, value },
        presentedStateHash: await currentPresentedState(tx, docId),
      });
    }

    let invitees = participants;
    if (doc.ordering === "sequential") {
      // Unordered signers sort last, matching "lowest orderIndex first".
      const order = (r: { orderIndex: number | null }) => r.orderIndex ?? Number.MAX_SAFE_INTEGER;
      const first = Math.min(...participants.map(order));
      invitees = participants.filter((s) => order(s) === first);
    }

    const senderName = await lookupSenderName(tx, doc.ownerId);
    for (const r of invitees) {
      await tx.update(recipients).set({ sentAt: now }).where(eq(recipients.id, r.id));
      await appendEvent(tx, {
        documentId: docId,
        type: "sent",
        payload: { recipientId: r.id, email: r.email },
        actor,
      });
      // The owner signing their own document is still invited by email — it
      // is the only signal that their turn has started — just in their own
      // words rather than as a request from themselves.
      const selfSigner = await isOwnerRecipient(tx, doc.ownerId, r.email);
      await enqueueJob(tx, "email.send", {
        ...inviteEmail({ doc, recipient: r, senderName, selfSigner, branding: await getBranding(tx) }),
      });
    }
    await emitWebhookEvent(tx, "document.sent", doc);
  });
}

/**
 * Void a live document (spec §4: draft or pending only). Appends `voided`
 * and notifies every previously-sent recipient; the owner performed the
 * void and gets no notice. A voided draft therefore notifies nobody.
 */
export async function voidDocument(
  dbx: DbOrTx, // a Tx caller (the direct-link reap) nests as a savepoint
  docId: string,
  opts: { reason?: string; actor?: EventActor } = {},
): Promise<void> {
  await dbx.transaction(async (tx) => {
    // Lock the document row and re-read under it (parity with complete/decline):
    // a void racing a final signer's completion must not set both timestamps.
    await tx.select({ id: documents.id }).from(documents).where(eq(documents.id, docId)).for("update");
    const doc = await getDocument(tx, docId);
    if (!doc || doc.deletedAt) throw new InvalidStateError(`document not found: ${docId}`);
    if (doc.status !== "draft" && doc.status !== "pending")
      throw new InvalidStateError(`Document is ${doc.status}: it can no longer be voided`);

    await tx.update(documents).set({ voidedAt: new Date() }).where(eq(documents.id, docId));
    const { seq, eventHash } = await appendEvent(tx, {
      documentId: docId,
      type: "voided",
      payload: { reason: opts.reason },
      actor: opts.actor,
    });
    await enqueueJob(tx, "seal.terminal", { documentId: docId }, {
      idempotencyKey: `seal:${docId}`,
    });
    await enqueueJob(tx, "chain.anchor", { documentId: docId, seq, headHash: eventHash }, {
      idempotencyKey: `anchor:${docId}:${seq}`,
      maxAttempts: 11, // §6 TSA-outage parity with seal.timestamp: backoff spreads ≈ 24 h
    });

    const rcps = await tx.select().from(recipients).where(eq(recipients.documentId, docId));
    for (const r of rcps) {
      if (!r.sentAt) continue;
      await enqueueJob(tx, "email.send", {
        ...voidNotice({ doc, to: r.email, recipientId: r.id, headHash: eventHash }),
      });
    }
    await emitWebhookEvent(tx, "document.voided", doc);
  });
}

/**
 * Manual re-send of a signer's invite. Pending documents only, and only for
 * a signer who was invited and has neither completed nor declined. Shares
 * the reminder counter (and thus the §9 cap) with the automated sweep
 * (lib/sweeps/reminders.ts), and stamps lastRemindedAt so auto-cadence
 * doesn't double-fire right after a manual nudge. An address Corsac no
 * longer writes to is refused with the reason: nothing would leave.
 */
export async function resendInvite(dbx: Db, recipientId: string, actor?: EventActor): Promise<void> {
  await dbx.transaction(async (tx) => {
    const [rcp] = await tx
      .select()
      .from(recipients)
      .where(eq(recipients.id, recipientId))
      .limit(1);
    if (!rcp) throw new InvalidStateError(`recipient not found: ${recipientId}`);
    const doc = (await getDocument(tx, rcp.documentId))!; // FK guarantees the row
    if (doc.status !== "pending")
      throw new InvalidStateError(`Document is ${doc.status}: invites can only be resent while pending`);
    if (!rcp.sentAt) throw new InvalidStateError("This recipient has not been invited yet");
    if (rcp.completedAt) throw new InvalidStateError("This recipient has already signed");
    if (rcp.declinedAt) throw new InvalidStateError("This recipient has declined");
    if (await isOwnerRecipient(tx, doc.ownerId, rcp.email))
      throw new InvalidStateError("This is your own signing link: use Sign now instead");
    const block = await emailBlockFor(tx, rcp.email);
    if (block) throw new InvalidStateError(blockedWords(rcp.email, block));

    // Counted in the UPDATE itself, so two resends at once (a double click, or one against the reminder sweep) are
    // numbered one and two instead of both reading the same count.
    const [{ reminderNumber }] = await tx
      .update(recipients)
      .set({ reminderCount: sql`${recipients.reminderCount} + 1`, lastRemindedAt: new Date() })
      .where(eq(recipients.id, recipientId))
      .returning({ reminderNumber: recipients.reminderCount });
    await appendEvent(tx, {
      documentId: rcp.documentId,
      type: "reminder_sent",
      payload: { recipientId, reminderNumber },
      actor,
    });
    const senderName = await lookupSenderName(tx, doc.ownerId);
    await enqueueJob(tx, "email.send", {
      ...inviteEmail({ doc, recipient: rcp, senderName, branding: await getBranding(tx) }),
    });
  });
}

/**
 * Who put a document or template away, brought it back or deleted it, in
 * `admin_events` beside the change itself (one transaction). Not the signing
 * evidence: none of these is something a signer did. `by` is the person, or a
 * key's owner. Two templates an integration drew from were deleted
 * from the Templates list, and nothing said who. These are a person's acts
 * only: the two sweeps that retire documents themselves (the direct-link reap
 * and the test-document purge) record nothing here. A call that would change
 * nothing (a second Archive or Restore) changes and records nothing.
 */
async function changeDocument(
  dbx: DbOrTx,
  id: string,
  by: string,
  action: "document.deleted" | "document.archived" | "document.restored",
  rule: (row: typeof documents.$inferSelect) => void,
  set: Partial<typeof documents.$inferInsert>,
  already: (row: typeof documents.$inferSelect) => boolean = () => false,
): Promise<void> {
  await dbx.transaction(async (tx) => {
    // Locked, so a delete cannot pass its "is it still a draft" rule while a send is committing.
    const [row] = await tx.select().from(documents).where(eq(documents.id, id)).limit(1).for("update");
    if (!row || row.deletedAt) throw new InvalidStateError(`document not found: ${id}`);
    rule(row);
    if (already(row)) return;
    await tx.update(documents).set(set).where(eq(documents.id, id));
    await recordAdminEvent(tx, { actorUserId: by, action, subjectId: id, detail: { kind: row.kind, title: row.title } });
  });
}

export async function deleteDraft(dbx: DbOrTx, id: string, by: string): Promise<void> {
  await changeDocument(dbx, id, by, "document.deleted", (row) => {
    if (deriveStatus(row) !== "draft") throw new InvalidStateError("only draft documents can be deleted");
  }, { deletedAt: new Date() });
}

/**
 * Remove a document or template from the sender's estate — the dashboard's
 * delete, wider than the API's §8 `deleteDraft`, which stays drafts-only
 * because it is a published contract.
 *
 * It is the same tombstone, and that is what makes the wider rule safe: §10
 * holds `deleted_at` back from the dashboard read models only. The
 * counterparty's verify page, the sealed artifact, the certificate and the
 * hash chain all keep resolving by vtoken after this runs
 * (lib/seal/verify-page.int.test.ts §5), so deleting a completed document
 * retires it from a list without touching the evidence it produced.
 *
 * `pending` is the one refusal. Signers are holding live links, and cutting
 * them silently is not a deletion — it is a void with no audit event and no
 * VOIDED stamp on the paper. Void it first; a voided document deletes.
 */
export async function deleteDocument(dbx: DbOrTx, id: string, by: string): Promise<void> {
  await changeDocument(dbx, id, by, "document.deleted", (row) => {
    if (deriveStatus(row) === "pending")
      throw new InvalidStateError("Void this document before deleting it: signers still hold links.");
  }, { deletedAt: new Date() });
}

/**
 * Archive a document or template (0039): out of every list, back with
 * `restoreDocument`. Who may, and when, is exactly delete's rule — pending is
 * refused, because a document waiting on signers is work, not a finished
 * thing to put away. Nothing a signer or verifier holds changes.
 */
export async function archiveDocument(dbx: DbOrTx, id: string, by: string): Promise<void> {
  await changeDocument(dbx, id, by, "document.archived", (row) => {
    if (deriveStatus(row) === "pending")
      throw new InvalidStateError("Void this document before archiving it: signers still hold links.");
  }, { archivedAt: new Date(), archivedBy: by }, (row) => row.archivedAt !== null);
}

/** Put an archived document back in the lists, as it was. */
export async function restoreDocument(dbx: DbOrTx, id: string, by: string): Promise<void> {
  await changeDocument(dbx, id, by, "document.restored", () => {}, { archivedAt: null, archivedBy: null }, (row) => row.archivedAt === null);
}
