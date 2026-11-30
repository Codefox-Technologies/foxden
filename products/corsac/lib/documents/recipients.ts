import { and, eq, sql } from "drizzle-orm";
import { parseAccessCode, storeAccessCode } from "@/lib/access-code";
import { randomId } from "@codefox/shared/ids/index.ts";
import { appendEvent, type EventActor } from "@/lib/audit/log";
import type { Db, DbOrTx } from "@/lib/db/client";
import { bulkBatches, documents, recipients } from "@/lib/db/schema";
import { inviteEmail } from "@/lib/email/templates";
import { enqueueJob } from "@/lib/jobs/service";
import { alphabet, newId } from "@/lib/ids";
import { rememberContact } from "./contacts";
import { isParticipantRole, type RecipientRole } from "./roles";
import { assertCanEmail, assertSendToSelf, playgroundOn } from "@/lib/playground";
import { getDocument, InvalidStateError, lookupSenderName, ownerEmailOf } from "./service";
import { getBranding } from "@/lib/branding";

export type RecipientRow = typeof recipients.$inferSelect;

// Signing tokens are credentials, not ids: 32 chars (~190 bits) from the same
// alphabet, minted locally — never through newId.
const signingNano = () => randomId(32, alphabet);
export function newSigningToken(): string {
  return `sgn_${signingNano()}`;
}

/**
 * Drafts-only guard shared by recipient and field mutations (spec §5):
 * structural edits after send are refused — void and reissue. Returns the
 * document row (with derived status) for callers that need it.
 */
export async function requireDraftDocument(dbx: DbOrTx, docId: string) {
  // Lock the document row first, as complete, decline and void do, so "it is still a draft" holds until this
  // transaction commits: a send cannot slip in between the check and the write. Callers run in a transaction.
  await dbx.select({ id: documents.id }).from(documents).where(eq(documents.id, docId)).for("update");
  const doc = await getDocument(dbx, docId);
  if (!doc || doc.deletedAt) throw new InvalidStateError(`document not found: ${docId}`);
  if (doc.status !== "draft")
    throw new InvalidStateError("Document is no longer editable: void and reissue");
  return doc;
}

/**
 * A bulk send still going out binds each queued row by the template's role
 * names, frozen when the batch was made: a role added, removed or renamed
 * meanwhile fails every row still waiting ("no binding for role"). So a
 * template's roles hold still until its batches have finished. A batch is
 * finished when every row has a document or a recorded failure.
 */
export async function assertNoQueuedBulk(dbx: DbOrTx, templateId: string): Promise<void> {
  const [busy] = await dbx
    .select({ id: bulkBatches.id })
    .from(bulkBatches)
    .where(
      and(
        eq(bulkBatches.templateId, templateId),
        sql`${bulkBatches.totalCount} > ${bulkBatches.failedCount} + (select count(*) from ${documents} where ${documents.bulkBatchId} = ${bulkBatches.id})`,
      ),
    )
    .limit(1);
  if (busy)
    throw new InvalidStateError(
      "A bulk send from this template is still going out: change its roles once that batch has finished",
    );
}

export interface AddRecipientInput {
  name: string;
  email: string;
  role: RecipientRole;
  orderIndex?: number;
  authMethod?: "email_link" | "email_link_otp" | "email_link_code";
  /** The sender-shared access code (4 to 32 characters). Implies authMethod
   *  'email_link_code'; real signers on documents only. Only its hash is kept. */
  accessCode?: string;
  /** Template placeholders only: the role label instantiation binds on.
   *  Defaults to `name` on template-kind drafts; ignored on documents. */
  roleName?: string;
}

export async function addRecipient(
  outer: DbOrTx,
  docId: string,
  input: AddRecipientInput,
): Promise<RecipientRow> {
  return outer.transaction(async (dbx) => {
    const doc = await requireDraftDocument(dbx, docId);
    // The playground: a real document's recipients are its sender, every role.
    // Template roles are placeholders that receive nothing; the document made
    // from one comes back through here with the addresses it binds.
    if (doc.kind !== "template" && playgroundOn()) assertSendToSelf(await ownerEmailOf(dbx, doc.ownerId), input.email);
    if (input.authMethod === "email_link_otp" && doc.kind !== "template" && playgroundOn())
      assertCanEmail(await ownerEmailOf(dbx, doc.ownerId), "A one-time email code");
    const hasTurn = isParticipantRole(input.role);
    let accessCode: string | undefined;
    if (input.accessCode !== undefined || input.authMethod === "email_link_code") {
      if (!hasTurn || doc.kind === "template")
        throw new InvalidStateError("An access code is for signers, approvers and viewers on a document, not for CC recipients or template roles");
      const parsed = parseAccessCode(input.accessCode);
      if (!parsed.ok) throw new InvalidStateError(parsed.error);
      accessCode = parsed.code;
    }
    // Role names are binding keys: stored TRIMMED (an invisible trailing space
    // would make a role unmatchable by every consumer that trims its input) and
    // unique NOW: instantiate refuses an ambiguous role, so a duplicate
    // accepted here is a template that can never be used.
    const roleName =
      doc.kind === "template" ? input.roleName?.trim() || input.name.trim() : null;
    if (roleName !== null) {
      await assertNoQueuedBulk(dbx, docId);
      const existing = await dbx
        .select({ roleName: recipients.roleName })
        .from(recipients)
        .where(eq(recipients.documentId, docId));
      if (existing.some((r) => r.roleName === roleName))
        throw new InvalidStateError(
          `Template already has a role "${roleName}": role names are the binding keys and must be unique`,
        );
    }
    const [row] = await dbx
      .insert(recipients)
      .values({
        id: newId("rcp"),
        documentId: docId,
        name: input.name,
        email: input.email,
        role: input.role,
        // CC rows carry no token and no order, so no ceremony (spec §5).
        // Signers, approvers and viewers all have one.
        orderIndex: hasTurn ? (input.orderIndex ?? null) : null,
        // Template placeholders carry NO live credentials (spec §4):
        // instantiation mints fresh tokens on the instance's rows.
        signingToken: hasTurn && doc.kind !== "template" ? newSigningToken() : null,
        authMethod: accessCode ? "email_link_code" : (input.authMethod ?? "email_link"),
        // Every template placeholder carries a role label (templatize parity).
        roleName,
      })
      .returning();
    if (accessCode) {
      await storeAccessCode(dbx, row, accessCode);
      await appendEvent(dbx, {
        documentId: docId,
        type: "access_code_set",
        payload: { recipientId: row.id, reset: false },
      });
    }
    // Address book (0014): anyone put on a real document is worth remembering
    // for the next one. Template placeholders are role labels, not people.
    if (doc.kind !== "template") await rememberContact(dbx, doc.ownerId, input);
    return row;
  });
}

export async function getRecipient(dbx: DbOrTx, id: string): Promise<RecipientRow | null> {
  const [row] = await dbx.select().from(recipients).where(eq(recipients.id, id)).limit(1);
  return row ?? null;
}

/**
 * Set or reset the access code the sender shares with a signer out of band
 * (0029). Allowed on a draft or a pending document, for a signer who has not
 * finished. A reset starts clean: the old code stops working, its failed
 * attempts and any lockout are forgotten, and no browser keeps the proof of
 * the old one. Appends `access_code_set` (never the code).
 */
export async function setRecipientAccessCode(
  dbx: Db,
  recipientId: string,
  rawCode: unknown,
): Promise<RecipientRow> {
  const parsed = parseAccessCode(rawCode);
  if (!parsed.ok) throw new InvalidStateError(parsed.error);
  return dbx.transaction(async (tx) => {
    const row = await getRecipient(tx, recipientId);
    if (!row) throw new InvalidStateError(`recipient not found: ${recipientId}`);
    const doc = (await getDocument(tx, row.documentId))!; // FK guarantees the row
    if (doc.kind === "template" || !isParticipantRole(row.role))
      throw new InvalidStateError("An access code is for signers, approvers and viewers on a document, not for CC recipients or template roles");
    if (doc.status !== "draft" && doc.status !== "pending")
      throw new InvalidStateError(`Document is ${doc.status}, so the access code can no longer be changed`);
    if (row.completedAt || row.declinedAt)
      throw new InvalidStateError("This recipient has already finished, so the access code can no longer be changed");
    await storeAccessCode(tx, row, parsed.code);
    await appendEvent(tx, {
      documentId: row.documentId,
      type: "access_code_set",
      payload: { recipientId, reset: row.authMethod === "email_link_code" },
    });
    return (await getRecipient(tx, recipientId))!;
  });
}

/**
 * Spec §5 recipient-edit evidence rules. Draft-stage edits just update and
 * append `recipient_updated`. A contact edit on an already-sent signer
 * (sentAt set) additionally rotates the signing token — the old link must
 * die with the old address — appends a fresh `sent` event carrying the NEW
 * email, and enqueues a fresh invite in the same transaction. A recipient
 * who has already viewed is immutable: void and reissue instead.
 */
export async function editRecipient(
  dbx: Db,
  recipientId: string,
  patch: { name?: string; email?: string; roleName?: string },
  actor?: EventActor,
): Promise<RecipientRow> {
  return dbx.transaction(async (tx) => {
    const row = await getRecipient(tx, recipientId);
    if (!row) throw new InvalidStateError(`recipient not found: ${recipientId}`);
    // Contact edits are allowed only while the document is live (draft or
    // pending): a voided/declined/completed/expired document must never
    // rotate tokens or send a fresh invite.
    const doc = (await getDocument(tx, row.documentId))!; // FK guarantees the row
    if (doc.status !== "draft" && doc.status !== "pending")
      throw new InvalidStateError(`Document is ${doc.status}: recipients can no longer be edited`);
    if (row.viewedAt)
      throw new InvalidStateError("This recipient has viewed the document: void and reissue instead");
    if (patch.roleName !== undefined && doc.kind !== "template")
      throw new InvalidStateError("A role name is for template roles only: on a document, recipients are real people");
    const after = { name: patch.name ?? row.name, email: patch.email ?? row.email };
    const contactChanged = after.name !== row.name || after.email !== row.email;
    // A template role's name, in the same transaction as its contact (#1049): given, it is the name; not given,
    // a role whose name still mirrors the display name follows a rename, otherwise the binding key silently
    // detaches from the only name any surface shows. A deliberately distinct role name stays put.
    let roleName = row.roleName;
    if (patch.roleName !== undefined) {
      roleName = patch.roleName.trim();
      if (!roleName)
        throw new InvalidStateError("A role needs a name: it is what a draft made from this template asks to be filled");
    } else if (doc.kind === "template" && row.roleName === row.name && after.name !== row.name) {
      roleName = after.name.trim();
    }
    if (!contactChanged && roleName === row.roleName) return row;
    if (roleName !== row.roleName) {
      await assertNoQueuedBulk(tx, row.documentId);
      const siblings = await tx
        .select({ id: recipients.id, roleName: recipients.roleName })
        .from(recipients)
        .where(eq(recipients.documentId, row.documentId));
      if (siblings.some((s) => s.id !== row.id && s.roleName === roleName))
        throw new InvalidStateError(
          `Template already has a role "${roleName}": role names are the binding keys and must be unique`,
        );
    }
    const [renamedOnly] = contactChanged
      ? []
      : await tx.update(recipients).set({ roleName }).where(eq(recipients.id, recipientId)).returning();
    // A rename alone is authoring state, not ceremony evidence: no event (as updateTemplateRole).
    if (renamedOnly) return renamedOnly;
    if (doc.kind !== "template" && playgroundOn()) assertSendToSelf(await ownerEmailOf(tx, doc.ownerId), after.email);
    const resend = row.sentAt !== null && isParticipantRole(row.role);
    const signingToken = resend ? newSigningToken() : row.signingToken;
    const [updated] = await tx
      .update(recipients)
      .set({ ...after, signingToken, roleName })
      .where(eq(recipients.id, recipientId))
      .returning();
    await appendEvent(tx, {
      documentId: row.documentId,
      type: "recipient_updated",
      payload: { before: { name: row.name, email: row.email }, after },
      actor,
    });
    if (resend) {
      await appendEvent(tx, {
        documentId: row.documentId,
        type: "sent",
        payload: { recipientId, email: after.email },
        actor,
      });
      const senderName = await lookupSenderName(tx, doc.ownerId);
      await enqueueJob(tx, "email.send", {
        ...inviteEmail({ doc, recipient: updated, senderName, branding: await getBranding(tx) }),
      });
    }
    return updated;
  });
}

/** Drafts only. Deleting the row cascades its fields (FK ON DELETE CASCADE). */
export async function removeRecipient(outer: DbOrTx, recipientId: string): Promise<void> {
  return outer.transaction(async (dbx) => {
    const row = await getRecipient(dbx, recipientId);
    if (!row) throw new InvalidStateError(`recipient not found: ${recipientId}`);
    const doc = await requireDraftDocument(dbx, row.documentId);
    if (doc.kind === "template") await assertNoQueuedBulk(dbx, row.documentId);
    await dbx.delete(recipients).where(eq(recipients.id, recipientId));
  });
}
