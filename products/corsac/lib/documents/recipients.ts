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

// Signing tokens are credentials, not ids: 32 chars (~190 bits), never through newId.
const signingNano = () => randomId(32, alphabet);
export function newSigningToken(): string {
  return `sgn_${signingNano()}`;
}

/** Structural edits after send are refused: void and reissue. */
export async function requireDraftDocument(dbx: DbOrTx, docId: string) {
  // Lock the document row first, as complete, decline and void do, so a send cannot slip in between the check
  // and the write. Callers run in a transaction.
  await dbx.select({ id: documents.id }).from(documents).where(eq(documents.id, docId)).for("update");
  const doc = await getDocument(dbx, docId);
  if (!doc || doc.deletedAt) throw new InvalidStateError(`document not found: ${docId}`);
  if (doc.status !== "draft")
    throw new InvalidStateError("Document is no longer editable: void and reissue");
  return doc;
}

/**
 * A queued bulk send binds each row by the role names frozen when the batch was made, so a changed role would
 * fail every waiting row. A batch is finished when every row has a document or a recorded failure.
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
  /** 4 to 32 characters; implies authMethod 'email_link_code'. Signers on documents only. Only its hash is kept. */
  accessCode?: string;
  /** Template placeholders only: the label instantiation binds on. Defaults to `name`. */
  roleName?: string;
}

export async function addRecipient(
  outer: DbOrTx,
  docId: string,
  input: AddRecipientInput,
): Promise<RecipientRow> {
  return outer.transaction(async (dbx) => {
    const doc = await requireDraftDocument(dbx, docId);
    // On the playground a real document's recipients are its sender, in every role. Template roles are
    // placeholders that receive nothing.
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
    // Role names are binding keys: stored trimmed, and unique, because instantiate refuses an ambiguous role.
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
        // CC rows carry no token and no order, so they have no ceremony.
        orderIndex: hasTurn ? (input.orderIndex ?? null) : null,
        // Template placeholders carry no live credentials: instantiation mints fresh tokens.
        signingToken: hasTurn && doc.kind !== "template" ? newSigningToken() : null,
        authMethod: accessCode ? "email_link_code" : (input.authMethod ?? "email_link"),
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
    // Template placeholders are role labels, not people, so they stay out of the address book.
    if (doc.kind !== "template") await rememberContact(dbx, doc.ownerId, input);
    return row;
  });
}

export async function getRecipient(dbx: DbOrTx, id: string): Promise<RecipientRow | null> {
  const [row] = await dbx.select().from(recipients).where(eq(recipients.id, id)).limit(1);
  return row ?? null;
}

/**
 * On a draft or pending document, for a signer who has not finished. A reset forgets failed attempts and any
 * lockout, and no browser keeps the proof of the old code. Appends `access_code_set`, never the code.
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
 * On an already sent signer a contact edit also rotates the signing token (the old link must die with the old
 * address), appends a fresh `sent` event with the new email and enqueues a fresh invite, in one transaction. A
 * recipient who has viewed is immutable: void and reissue.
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
    // A finished document must never rotate tokens or send a fresh invite.
    const doc = (await getDocument(tx, row.documentId))!; // FK guarantees the row
    if (doc.status !== "draft" && doc.status !== "pending")
      throw new InvalidStateError(`Document is ${doc.status}: recipients can no longer be edited`);
    if (row.viewedAt)
      throw new InvalidStateError("This recipient has viewed the document: void and reissue instead");
    if (patch.roleName !== undefined && doc.kind !== "template")
      throw new InvalidStateError("A role name is for template roles only: on a document, recipients are real people");
    const after = { name: patch.name ?? row.name, email: patch.email ?? row.email };
    const contactChanged = after.name !== row.name || after.email !== row.email;
    // In the same transaction as the contact. Not given, a role whose name mirrors the display name follows a
    // rename, or the binding key would drift from the only name shown; a distinct role name stays.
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
    // A rename alone is not ceremony evidence: no event (as updateTemplateRole).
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

/** Drafts only. Deleting the row cascades its fields. */
export async function removeRecipient(outer: DbOrTx, recipientId: string): Promise<void> {
  return outer.transaction(async (dbx) => {
    const row = await getRecipient(dbx, recipientId);
    if (!row) throw new InvalidStateError(`recipient not found: ${recipientId}`);
    const doc = await requireDraftDocument(dbx, row.documentId);
    if (doc.kind === "template") await assertNoQueuedBulk(dbx, row.documentId);
    await dbx.delete(recipients).where(eq(recipients.id, recipientId));
  });
}
