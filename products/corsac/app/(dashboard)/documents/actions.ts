"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod/v3";
import type { ActionState } from "@codefox/shared/http/action";
import { applyDetectedFields, redetectFields, type ApplyResult } from "@/lib/autofields/apply";
import type { User } from "@/lib/auth/bootstrap";
import { canAccessDocument, requireApiUser } from "@/lib/auth/require-api-user";
import { requireActionUser } from "@/lib/auth/require-page-user";
import { getBatchProgress } from "@/lib/bulk/service";
import { db } from "@/lib/db/client";
import { allowRecipientAddress } from "@/lib/email/blocked";
import { fields as fieldsTable } from "@/lib/db/schema";
import {
  addField,
  InvalidFieldError,
  removeField,
  updateField,
  type AddFieldInput,
  type FieldPatch,
  type FieldRow,
} from "@/lib/documents/fields";
import {
  addRecipient,
  editRecipient,
  getRecipient,
  removeRecipient,
  setRecipientAccessCode,
  type AddRecipientInput,
  type RecipientRow,
} from "@/lib/documents/recipients";
import {
  archiveDocument,
  createDocument,
  deleteDocument,
  getDocument,
  listDocuments,
  InvalidPdfError,
  InvalidStateError,
  resendInvite,
  restoreDocument,
  sendDocument,
  updateSendSettings,
  voidDocument,
  type SendSettings,
} from "@/lib/documents/service";
import { forgetContact } from "@/lib/documents/contacts";
import { shareDocument, unshareDocument } from "@/lib/documents/shares";
import {
  createDocumentLink,
  revokeDocumentLink,
  setDocumentLinkExpiry,
  type DocumentLink,
} from "@/lib/documents/links";
import { instantiate, templatize, type RoleBinding } from "@/lib/documents/templates";
import {
  canRemoveDocument,
  DocumentNotFoundError,
  REMOVE_REFUSAL,
  setDocumentVisibility,
  UnknownVisibilityError,
} from "@/lib/documents/visibility";
import { retryStuckWork, type StuckSubject } from "@/lib/jobs/stuck";
import { offOnPlayground, playgroundOn, PlaygroundRefusalError } from "@/lib/playground";
import { FILE_STORE_DOWN, fileStoreDown } from "@/lib/storage";

async function requireUser() {
  return requireActionUser();
}

// Every mutating action resolves its document (directly or through its recipient or field) and refuses one the
// viewer may not reach. The answer is "not found", never "forbidden", so another owner's document is not
// revealed.
type Guard = User | { error: string };
const denied: Guard = { error: "Document not found" };
// An archived document is put away: only Restore and Delete reach it.
const archived: Guard = { error: "This document is archived. Restore it to work on it again." };

async function docGuard(user: User, docId: string, opts: { archived?: boolean; remove?: boolean; owner?: boolean } = {}): Promise<Guard> {
  const doc = await getDocument(db, docId);
  if (!doc || doc.deletedAt || !canAccessDocument(user, doc)) return denied;
  // Who else reads it is its owner's alone, as its Sharing card and `setDocumentVisibility` have it.
  if (opts.owner && doc.ownerId !== user.id) return { error: "Only this document's owner can share it" };
  // Void and Delete: its owner or a manager only (`canRemoveDocument`), said plainly to a member who can see it.
  if (opts.remove && !canRemoveDocument(user, doc)) return { error: REMOVE_REFUSAL };
  if (doc.archivedAt && !opts.archived) return archived;
  return user;
}

async function requireDocAccess(docId: string, opts: { archived?: boolean; remove?: boolean; owner?: boolean } = {}): Promise<Guard> {
  return docGuard(await requireUser(), docId, opts);
}

async function requireRecipientAccess(recipientId: string): Promise<Guard> {
  const user = await requireUser();
  const rcp = await getRecipient(db, recipientId);
  return rcp ? docGuard(user, rcp.documentId) : denied;
}

async function requireFieldAccess(fieldId: string): Promise<Guard> {
  const user = await requireUser();
  const [f] = await db
    .select({ documentId: fieldsTable.documentId })
    .from(fieldsTable)
    .where(eq(fieldsTable.id, fieldId))
    .limit(1);
  return f ? docGuard(user, f.documentId) : denied;
}

/** Known service errors become inline messages, and so does the file store being down; anything else rethrows. */
function errorMessage(e: unknown): string {
  if (e instanceof InvalidStateError || e instanceof InvalidFieldError || e instanceof InvalidPdfError)
    return e.message;
  if (fileStoreDown(e)) return FILE_STORE_DOWN;
  throw e;
}

function revalidateDoc(docId: string) {
  revalidatePath("/documents");
  revalidatePath(`/documents/${docId}`);
  revalidatePath(`/documents/${docId}/builder`);
}

export type UploadState = ActionState<{ field?: "title" | "pdf" }>;

export async function createDocumentAction(
  _prev: UploadState,
  formData: FormData,
): Promise<UploadState> {
  const user = await requireUser();
  const title = String(formData.get("title") ?? "").trim();
  const file = formData.get("pdf");
  const kind = formData.get("kind") === "template" ? "template" : "document";
  if (!title) return { error: kind === "template" ? "Give the template a name" : "Give the document a title", field: "title" };
  if (!(file instanceof File) || file.size === 0) return { error: "Choose a PDF file", field: "pdf" };
  let id: string;
  try {
    ({ id } = await createDocument(db, {
      ownerId: user.id,
      title,
      kind,
      pdf: { bytes: Buffer.from(await file.arrayBuffer()), filename: file.name },
      actor: { name: user.name, email: user.email },
    }));
  } catch (e) {
    return e instanceof InvalidPdfError ? { error: e.message, field: "pdf" } : { error: errorMessage(e) };
  }
  revalidatePath("/documents");
  redirect(kind === "template" ? `/documents/${id}/builder?kind=template` : `/documents/${id}/builder`);
}

export async function addRecipientAction(
  docId: string,
  input: AddRecipientInput,
): Promise<{ recipient?: RecipientRow; error?: string }> {
  const g = await requireDocAccess(docId);
  if ("error" in g) return { error: g.error };
  try {
    const recipient = await addRecipient(db, docId, input);
    revalidateDoc(docId);
    return { recipient };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export async function editRecipientAction(
  docId: string,
  recipientId: string,
  patch: { name?: string; email?: string; roleName?: string },
): Promise<{ recipient?: RecipientRow; error?: string }> {
  const g = await requireRecipientAccess(recipientId);
  if ("error" in g) return { error: g.error };
  try {
    const recipient = await editRecipient(db, recipientId, patch, { name: g.name, email: g.email });
    revalidateDoc(docId);
    return { recipient };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

/** The code is never returned. */
export async function setAccessCodeAction(
  docId: string,
  recipientId: string,
  code: string,
): Promise<{ ok?: true; error?: string }> {
  const g = await requireRecipientAccess(recipientId);
  if ("error" in g) return { error: g.error };
  try {
    await setRecipientAccessCode(db, recipientId, code);
    revalidateDoc(docId);
    return { ok: true };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export async function removeRecipientAction(
  docId: string,
  recipientId: string,
): Promise<{ ok?: true; error?: string }> {
  const g = await requireRecipientAccess(recipientId);
  if ("error" in g) return { error: g.error };
  try {
    await removeRecipient(db, recipientId);
    revalidateDoc(docId);
    return { ok: true };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

/** Scoped to the owner in the query itself: one member cannot prune another's address book. */
export async function forgetContactAction(
  contactId: string,
): Promise<{ ok: true }> {
  const user = await requireUser();
  await forgetContact(db, user.id, contactId);
  return { ok: true };
}

export async function addFieldAction(
  docId: string,
  input: AddFieldInput,
): Promise<{ field?: FieldRow; error?: string }> {
  const g = await requireDocAccess(docId);
  if ("error" in g) return { error: g.error };
  try {
    const field = await addField(db, docId, input);
    revalidateDoc(docId);
    return { field };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export async function updateFieldAction(
  docId: string,
  fieldId: string,
  patch: FieldPatch,
): Promise<{ field?: FieldRow; error?: string }> {
  const g = await requireFieldAccess(fieldId);
  if ("error" in g) return { error: g.error };
  try {
    const field = await updateField(db, fieldId, patch);
    revalidateDoc(docId);
    return { field };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export async function removeFieldAction(
  docId: string,
  fieldId: string,
): Promise<{ ok?: true; error?: string }> {
  const g = await requireFieldAccess(fieldId);
  if ("error" in g) return { error: g.error };
  try {
    await removeField(db, fieldId);
    revalidateDoc(docId);
    return { ok: true };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

/** Detection only reads the PDF: the bytes behind `source_sha256` are never rewritten. */
export async function detectFieldsAction(
  docId: string,
): Promise<{ result?: ApplyResult; error?: string }> {
  const g = await requireDocAccess(docId);
  if ("error" in g) return { error: g.error };
  try {
    const result = await applyDetectedFields(db, docId);
    revalidateDoc(docId);
    return { result };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

/** Fields placed by hand are untouched: redetectFields only clears `detectedSource IS NOT NULL` rows. */
export async function redetectFieldsAction(
  docId: string,
): Promise<{ result?: ApplyResult; error?: string }> {
  const g = await requireDocAccess(docId);
  if ("error" in g) return { error: g.error };
  try {
    const result = await redetectFields(db, docId);
    revalidateDoc(docId);
    return { result };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export async function updateSendSettingsAction(
  docId: string,
  settings: SendSettings,
): Promise<{ ok?: true; error?: string }> {
  const g = await requireDocAccess(docId);
  if ("error" in g) return { error: g.error };
  try {
    await updateSendSettings(db, docId, settings);
    revalidateDoc(docId);
    return { ok: true };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export async function sendDocumentAction(docId: string): Promise<{ error?: string }> {
  const g = await requireDocAccess(docId);
  if ("error" in g) return { error: g.error };
  try {
    await sendDocument(db, docId, { name: g.name, email: g.email });
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidateDoc(docId);
  redirect(`/documents/${docId}`);
}

export async function voidDocumentAction(
  docId: string,
  reason?: string,
): Promise<{ ok?: true; error?: string }> {
  const g = await requireDocAccess(docId, { remove: true });
  if ("error" in g) return { error: g.error };
  try {
    await voidDocument(db, docId, { reason, actor: { name: g.name, email: g.email } });
    revalidateDoc(docId);
    return { ok: true };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

/**
 * A tombstone, not an erasure: the counterparty's verify link, sealed PDF and hash chain keep working (see
 * `deleteDocument`). Refused while pending.
 */
export async function deleteDocumentAction(docId: string): Promise<{ ok?: true; error?: string }> {
  const g = await requireDocAccess(docId, { archived: true, remove: true });
  if ("error" in g) return { error: g.error };
  try {
    await deleteDocument(db, docId, g.id);
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidatePath("/documents");
  return { ok: true };
}

/** The same people as delete, at the same times: the service refuses pending. */
export async function archiveDocumentAction(docId: string): Promise<{ ok?: true; error?: string }> {
  const g = await requireDocAccess(docId, { archived: true });
  if ("error" in g) return { error: g.error };
  try {
    await archiveDocument(db, docId, g.id);
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidateDoc(docId);
  return { ok: true };
}

export async function restoreDocumentAction(docId: string): Promise<{ ok?: true; error?: string }> {
  const g = await requireDocAccess(docId, { archived: true });
  if ("error" in g) return { error: g.error };
  try {
    await restoreDocument(db, docId, g.id);
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidateDoc(docId);
  return { ok: true };
}

export async function retryStuckWorkAction(subject: StuckSubject): Promise<{ ok?: true; error?: string }> {
  if ("documentId" in subject) {
    const g = await requireDocAccess(subject.documentId);
    if ("error" in g) return { error: g.error };
  } else {
    const user = await requireUser();
    const batch = await getBatchProgress(db, subject.batchId);
    if (!batch || (batch.createdBy !== user.id && user.role !== "admin")) return { error: "Bulk send not found" };
  }
  await retryStuckWork(db, subject);
  return { ok: true };
}

export async function resendInviteAction(
  docId: string,
  recipientId: string,
): Promise<{ ok?: true; error?: string }> {
  const g = await requireRecipientAccess(recipientId);
  if ("error" in g) return { error: g.error };
  try {
    await resendInvite(db, recipientId, { name: g.name, email: g.email });
    revalidateDoc(docId);
    return { ok: true };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

/** It sends nothing itself. */
export async function allowAddressAction(docId: string, recipientId: string): Promise<{ ok?: true; error?: string }> {
  const g = await requireRecipientAccess(recipientId);
  if ("error" in g) return { error: g.error };
  try {
    await allowRecipientAddress(db, recipientId, g.id);
    revalidateDoc(docId);
    return { ok: true };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

export async function templatizeAction(docId: string, title?: string): Promise<{ error?: string }> {
  const g = await requireDocAccess(docId);
  if ("error" in g) return { error: g.error };
  let templateId: string;
  try {
    // A blank name keeps the document's own title.
    ({ templateId } = await templatize(db, docId, {
      title: title?.trim() || undefined,
      actor: { name: g.name, email: g.email },
    }));
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidatePath("/documents");
  redirect(`/documents/${templateId}?kind=template`);
}

export async function instantiateAction(
  templateId: string,
  input: { title?: string; bindings: RoleBinding[] },
): Promise<{ error?: string; id?: string }> {
  const g = await requireDocAccess(templateId);
  if ("error" in g) return { error: g.error };
  const user = g;
  let id: string;
  try {
    ({ id } = await instantiate(db, templateId, {
      ownerId: user.id,
      title: input.title,
      bindings: input.bindings,
      actor: { name: user.name, email: user.email },
    }));
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidatePath("/documents");
  // The id, not a redirect, which would cut the form's toast short.
  return { id };
}

/**
 * Not through `requireDocAccess`: a manager reaches documents they do not own, but only the owner may change
 * the level. `setDocumentVisibility` enforces that in the UPDATE itself.
 */
export async function setDocumentVisibilityAction(
  documentId: string,
  level: string,
): Promise<{ error?: string }> {
  const user = await requireUser();
  try {
    await setDocumentVisibility(db, user, documentId, level);
  } catch (e) {
    if (e instanceof UnknownVisibilityError) return { error: e.message };
    // The owner mismatch and the missing row are the same answer on purpose, so nothing is disclosed.
    if (e instanceof DocumentNotFoundError) return { error: "Document not found" };
    if (e instanceof PlaygroundRefusalError) return { error: e.message };
    throw e;
  }
  revalidatePath(`/documents/${documentId}`);
  revalidatePath("/documents");
  return {};
}

/** Same address check the recipient paths use: trim, RFC-ish, bounded. */
const shareEmail = z.string().trim().email().max(320);

/** Owner only. A share is a reader, never a signer. Sharing with the same address again is a success. */
export async function shareDocumentAction(
  docId: string,
  email: string,
): Promise<{ error?: string }> {
  const g = await requireDocAccess(docId, { owner: true });
  if ("error" in g) return { error: g.error };
  const parsed = shareEmail.safeParse(email);
  if (!parsed.success) return { error: "Enter a valid email address" };
  if (playgroundOn()) return { error: offOnPlayground("Sharing a document with someone") };
  await shareDocument(db, docId, parsed.data, g.id);
  revalidateDoc(docId);
  return {};
}

/** Owner only. Revoking an address that was not shared is a success. */
export async function unshareDocumentAction(
  docId: string,
  email: string,
): Promise<{ error?: string }> {
  const g = await requireDocAccess(docId, { owner: true });
  if ("error" in g) return { error: g.error };
  const parsed = shareEmail.safeParse(email);
  if (!parsed.success) return { error: "Enter a valid email address" };
  await unshareDocument(db, docId, parsed.data);
  revalidateDoc(docId);
  return {};
}

/** Null means never. The action checks that it is in the future; the schema does not. */
const linkExpiry = z.string().datetime().nullable();

function parseExpiry(input: string | null): Date | null | { error: string } {
  const parsed = linkExpiry.safeParse(input);
  if (!parsed.success) return { error: "Enter a valid expiry date" };
  if (parsed.data === null) return null;
  const at = new Date(parsed.data);
  if (at.getTime() <= Date.now()) return { error: "The expiry must be in the future" };
  return at;
}

/**
 * A link is view only and never mints a signing token. Only the owner may make one, not even a
 * manager. Calling again rotates the token and kills the old URL.
 */
export async function createDocumentLinkAction(
  docId: string,
  expiresAtIso: string | null = null,
): Promise<{ link?: DocumentLink; error?: string }> {
  const g = await requireDocAccess(docId, { owner: true });
  if ("error" in g) return { error: g.error };
  const expiry = parseExpiry(expiresAtIso);
  if (expiry && "error" in expiry) return { error: expiry.error };
  if (playgroundOn()) return { error: offOnPlayground("Sharing a document by link") };
  const link = await createDocumentLink(db, docId, expiry);
  revalidateDoc(docId);
  return { link };
}

/** Keeps the same URL. */
export async function setDocumentLinkExpiryAction(
  docId: string,
  expiresAtIso: string | null,
): Promise<{ error?: string }> {
  const g = await requireDocAccess(docId, { owner: true });
  if ("error" in g) return { error: g.error };
  const expiry = parseExpiry(expiresAtIso);
  if (expiry && "error" in expiry) return { error: expiry.error };
  await setDocumentLinkExpiry(db, docId, expiry);
  revalidateDoc(docId);
  return {};
}

/** The URL answers 404 from now on. The owner only. */
export async function revokeDocumentLinkAction(docId: string): Promise<{ error?: string }> {
  const g = await requireDocAccess(docId, { owner: true });
  if ("error" in g) return { error: g.error };
  await revokeDocumentLink(db, docId);
  revalidateDoc(docId);
  return {};
}

/** A document or template the signed-in viewer may open. */
interface DocumentHit {
  id: string;
  title: string;
  kind: "document" | "template";
  status: string;
}

/**
 * Goes through the same sharing ladder as the documents list, so it never names a document the viewer cannot
 * open.
 */
export async function searchDocumentsAction(term: string): Promise<DocumentHit[]> {
  const user = await requireApiUser();
  const q = term.trim().slice(0, 100);
  if (user instanceof Response || !q) return [];
  const rows = await listDocuments(db, {
    matching: q,
    limit: 8,
    viewer: { id: user.id, role: user.role, email: user.email },
  });
  return rows.map((d) => ({ id: d.id, title: d.title, kind: d.kind as DocumentHit["kind"], status: d.status }));
}
