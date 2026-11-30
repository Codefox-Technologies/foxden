"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod/v3";
import type { ActionState } from "@codefox/shared/http/action";
import { gatewayErrorCode } from "@/lib/ai/client";
import { applyDetectedFields, redetectFields, type ApplyResult } from "@/lib/autofields/apply";
import type { User } from "@/lib/auth/bootstrap";
import { canAccessDocument, requireApiUser } from "@/lib/auth/require-api-user";
import { requireActionUser } from "@/lib/auth/require-page-user";
import { db } from "@/lib/db/client";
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
import type { InviteSuggestion } from "@/lib/documents/invite-suggestion";
import { suggestInviteFor } from "@/lib/documents/suggest-invite";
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
import { offOnPlayground, playgroundOn, PlaygroundRefusalError } from "@/lib/playground";
import { AiDailyLimitError } from "@/lib/ai/usage";
import { FILE_STORE_DOWN, fileStoreDown } from "@/lib/storage";

/**
 * Dashboard mutations: thin server actions delegating 1:1 to lib services.
 * No business logic here — auth guard, service call, revalidate, and typed
 * error messages surfaced as `{ error }` for the client to render inline.
 */

async function requireUser() {
  return requireActionUser();
}

// Ownership guards: a member reaches only their own documents (admins reach
// all). Every mutating action resolves the target document — directly, or via
// its recipient/field — and refuses on a mismatch, so one member cannot send,
// void, or edit another owner's paper by passing its id. "Not found" rather
// than "forbidden": the existence of another owner's document is not revealed.
type Guard = User | { error: string };
const denied: Guard = { error: "Document not found" };
// An archived document (0039) is put away: only Restore and Delete reach it.
const archived: Guard = { error: "This document is archived. Restore it to work on it again." };

async function requireDocAccess(docId: string, opts: { archived?: boolean; remove?: boolean } = {}): Promise<Guard> {
  const user = await requireUser();
  const doc = await getDocument(db, docId);
  if (!doc || doc.deletedAt || !canAccessDocument(user, doc)) return denied;
  // Void and Delete: its owner or a manager only (`canRemoveDocument`), said plainly to a member who can see it.
  if (opts.remove && !canRemoveDocument(user, doc)) return { error: REMOVE_REFUSAL };
  if (doc.archivedAt && !opts.archived) return archived;
  return user;
}

async function requireRecipientAccess(recipientId: string): Promise<Guard> {
  const user = await requireUser();
  const rcp = await getRecipient(db, recipientId);
  if (!rcp) return denied;
  const doc = await getDocument(db, rcp.documentId);
  if (!doc || doc.deletedAt || !canAccessDocument(user, doc)) return denied;
  if (doc.archivedAt) return archived;
  return user;
}

async function requireFieldAccess(fieldId: string): Promise<Guard> {
  const user = await requireUser();
  const [f] = await db
    .select({ documentId: fieldsTable.documentId })
    .from(fieldsTable)
    .where(eq(fieldsTable.id, fieldId))
    .limit(1);
  if (!f) return denied;
  const doc = await getDocument(db, f.documentId);
  if (!doc || doc.deletedAt || !canAccessDocument(user, doc)) return denied;
  if (doc.archivedAt) return archived;
  return user;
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

/** Which field a refusal belongs to, so the upload form says it there; none is the form's own. */
export type UploadState = ActionState<{ field?: "title" | "pdf" }>;

export async function createDocumentAction(
  _prev: UploadState,
  formData: FormData,
): Promise<UploadState> {
  const user = await requireUser();
  const title = String(formData.get("title") ?? "").trim();
  const file = formData.get("pdf");
  // Templates' own upload (#1065) makes a template straight from the PDF and keeps the rail on Templates.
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
    // A template role's name rides along (#1049): one transaction with the contact.
    const recipient = await editRecipient(db, recipientId, patch, { name: g.name, email: g.email });
    revalidateDoc(docId);
    return { recipient };
  } catch (e) {
    return { error: errorMessage(e) };
  }
}

/** Set or reset the access code the sender shares with this signer (0029). The code is never returned. */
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

/** Drop one person from the signed-in user's address book (0014). Scoped to
 *  the owner in the query itself — one member cannot prune another's book. */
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

/**
 * Detect fields on the draft's source PDF and place them (lib/autofields).
 * Read-only against the PDF: the source bytes behind `source_sha256` are
 * never rewritten, so the custody chain is untouched by detection.
 */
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

/**
 * Undo every field a prior detection run placed and detect again from
 * zero — a signer added/removed, or a wrong assignment, both make
 * yesterday's guesses stale. Fields placed by hand are untouched
 * (redetectFields only clears `detectedSource IS NOT NULL` rows).
 */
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

/**
 * Suggest a subject and message for the signing invitation.
 *
 * `suggestion: null` is the ordinary answer on a self-hosted instance with no
 * gateway, and the panel simply does not offer the control — so this returns
 * a shape the caller can render either way rather than an error it has to
 * distinguish from a real failure.
 *
 * Nothing is written. The sender is shown a suggestion and decides; a model
 * never edits a field on somebody's behalf here.
 */
export async function suggestInviteAction(
  docId: string,
): Promise<{ suggestion?: InviteSuggestion | null; error?: string }> {
  const g = await requireDocAccess(docId);
  if ("error" in g) return { error: g.error };
  try {
    const suggestion = await suggestInviteFor(db, docId, g.id);
    if (suggestion === undefined) return { error: "Document not found." };
    return { suggestion };
  } catch (e) {
    // The playground's daily allowance is the sender's to know about, in its own words.
    if (e instanceof AiDailyLimitError) return { error: e.message };
    // The gateway being down, slow, or refusing is not the sender's problem
    // and must never block a send: one flat message, and the field they
    // already typed is untouched. It is the operator's problem, so the code
    // (never the message) goes to the log.
    console.warn(`[ai] invite suggestion failed: ${gatewayErrorCode(e)}`);
    return { error: "Could not reach the suggestion service." };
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
 * Remove a document or template from the estate. A tombstone, not an erasure:
 * see `deleteDocument` for why that keeps the counterparty's verify link,
 * sealed PDF and hash chain working. Refused while pending — the service
 * throws, and its message is what the reader sees.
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
  revalidatePath("/documents/archive");
  return { ok: true };
}

/**
 * Archive (0039): out of every list, back with Restore. The same people as
 * delete, at the same times — the service refuses pending in its own words.
 */
export async function archiveDocumentAction(docId: string): Promise<{ ok?: true; error?: string }> {
  const g = await requireDocAccess(docId, { archived: true });
  if ("error" in g) return { error: g.error };
  try {
    await archiveDocument(db, docId, g.id);
  } catch (e) {
    return { error: errorMessage(e) };
  }
  revalidateDoc(docId);
  revalidatePath("/documents/archive");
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
  revalidatePath("/documents/archive");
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
  // The id, not a redirect: the form says what it made (a toast) and then
  // navigates, which a server-side redirect would cut short.
  return { id };
}

/**
 * Change who can see a document.
 *
 * Not routed through `requireDocAccess`: that guard asks "may you *reach* this
 * document", and an admin reaches an `admins`-level document they do not own.
 * Changing the level is a narrower right than reading — only the owner has it,
 * so an admin cannot promote a document they were shared into and hand it to
 * the whole company. `setDocumentVisibility` enforces the ownership predicate
 * in the UPDATE itself; the guard here is only that somebody is signed in.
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
    // The owner mismatch and the missing row are the same answer, on purpose —
    // the same non-disclosure rule the read guards apply.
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

/**
 * Share a document with one person, by email (0018) — orthogonal to the
 * visibility ladder. The document then appears on that person's dashboard and
 * they can open it; a share is a READER, never a signer.
 *
 * Guarded by `requireDocAccess`, the same "may you manage this document" gate
 * the recipient/field actions use — the owner and (for reachable rungs) the
 * admins. Idempotent: re-sharing the same address is a success, folded by the
 * unique index. The email is validated exactly as recipient addresses are.
 */
export async function shareDocumentAction(
  docId: string,
  email: string,
): Promise<{ error?: string }> {
  const g = await requireDocAccess(docId);
  if ("error" in g) return { error: g.error };
  const parsed = shareEmail.safeParse(email);
  if (!parsed.success) return { error: "Enter a valid email address" };
  if (playgroundOn()) return { error: offOnPlayground("Sharing a document with someone") };
  await shareDocument(db, docId, parsed.data, g.id);
  revalidateDoc(docId);
  return {};
}

/** Revoke a share (0018). A no-op if the address was not shared — the caller
 *  only wants the end state. Same manage-the-document guard as sharing. */
export async function unshareDocumentAction(
  docId: string,
  email: string,
): Promise<{ error?: string }> {
  const g = await requireDocAccess(docId);
  if ("error" in g) return { error: g.error };
  const parsed = shareEmail.safeParse(email);
  if (!parsed.success) return { error: "Enter a valid email address" };
  await unshareDocument(db, docId, parsed.data);
  revalidateDoc(docId);
  return {};
}

/**
 * An expiry, as an ISO string, or null for "never". Bounded to the future by
 * the action, not here — the schema only proves it is a real instant.
 */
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
 * Create (or rotate) a document's "anyone with the link can view" link (0019),
 * with an optional future expiry. Returns the token so the client can build the
 * URL; a link is VIEW only and never mints a signing token.
 *
 * Owner/manager-gated by `requireDocAccess`, the same gate sharing uses — a
 * share-reader or a link holder cannot mint links, only the people who could
 * already widen the document. Calling again rotates the token, killing the old
 * URL, which is how "reset link" works with no extra action.
 */
export async function createDocumentLinkAction(
  docId: string,
  expiresAtIso: string | null = null,
): Promise<{ link?: DocumentLink; error?: string }> {
  const g = await requireDocAccess(docId);
  if ("error" in g) return { error: g.error };
  const expiry = parseExpiry(expiresAtIso);
  if (expiry && "error" in expiry) return { error: expiry.error };
  if (playgroundOn()) return { error: offOnPlayground("Sharing a document by link") };
  const link = await createDocumentLink(db, docId, expiry);
  revalidateDoc(docId);
  return { link };
}

/** Change (or clear) the expiry on the existing link, keeping the same URL. */
export async function setDocumentLinkExpiryAction(
  docId: string,
  expiresAtIso: string | null,
): Promise<{ error?: string }> {
  const g = await requireDocAccess(docId);
  if ("error" in g) return { error: g.error };
  const expiry = parseExpiry(expiresAtIso);
  if (expiry && "error" in expiry) return { error: expiry.error };
  await setDocumentLinkExpiry(db, docId, expiry);
  revalidateDoc(docId);
  return {};
}

/** Revoke the link — the URL 404s from now on. Same manage-the-document gate. */
export async function revokeDocumentLinkAction(docId: string): Promise<{ error?: string }> {
  const g = await requireDocAccess(docId);
  if ("error" in g) return { error: g.error };
  await revokeDocumentLink(db, docId);
  revalidateDoc(docId);
  return {};
}

/** One palette row: a document or template the signed-in viewer may open. */
export interface DocumentHit {
  id: string;
  title: string;
  kind: "document" | "template";
  status: string;
}

/**
 * The palette's document search (Ctrl K): titles, recipients' names and
 * recipients' addresses containing the term, newest first, through the same sharing ladder as the documents list, so it never
 * names a document the viewer cannot open. Test documents stay out, as on the list.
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
