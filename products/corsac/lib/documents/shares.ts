import { asc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { documentShares } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { refuseOnPlayground } from "@/lib/playground";

/**
 * Share-by-email (migration 0018) — the write and read sides of a per-document
 * grant.
 *
 * A share is a READER, not a counterparty. It makes one document appear on one
 * person's dashboard and lets them open it; it never mints a signing token and
 * never lets them sign. Signers live in `recipients` and reach the ceremony
 * through a token — a different table and a different path, kept distinct on
 * purpose. This module is only ever about who may *view* a document, orthogonal
 * to the visibility ladder in `visibility.ts`.
 */

export interface DocumentShareRow {
  id: string;
  email: string;
  createdAt: Date;
}

/**
 * Grant one address view access to one document. Idempotent: the unique index
 * on `(document_id, lower(email))` folds a re-share onto the existing row, so
 * calling twice is a success, not an error. Emails are stored trimmed (the
 * caller validates); the index does the case-folding.
 */
export async function shareDocument(
  dbx: DbOrTx,
  documentId: string,
  email: string,
  createdBy: string,
): Promise<void> {
  // A share puts a member's document on another member's dashboard: the
  // playground keeps each member's work their own (lib/playground.ts).
  refuseOnPlayground("Sharing a document with someone");
  await dbx
    .insert(documentShares)
    .values({ id: newId("shr"), documentId, email: email.trim(), createdBy })
    .onConflictDoNothing();
}

/** Revoke a share. A no-op if the address was not shared — the caller only
 *  wants the end state (this address cannot reach the document by share). */
export async function unshareDocument(
  dbx: DbOrTx,
  documentId: string,
  email: string,
): Promise<void> {
  await dbx
    .delete(documentShares)
    .where(
      sql`${documentShares.documentId} = ${documentId} and lower(${documentShares.email}) = lower(${email})`,
    );
}

/** Current shares on a document, oldest first — for the detail page's panel. */
export async function listDocumentShares(
  dbx: DbOrTx,
  documentId: string,
): Promise<DocumentShareRow[]> {
  return dbx
    .select({
      id: documentShares.id,
      email: documentShares.email,
      createdAt: documentShares.createdAt,
    })
    .from(documentShares)
    .where(eq(documentShares.documentId, documentId))
    .orderBy(asc(documentShares.createdAt), asc(documentShares.id));
}

/** The addresses a document is shared with — the read guards pass these to
 *  `canAccessDocument` so a shared person may open the document + its bytes. */
export async function documentShareEmails(
  dbx: DbOrTx,
  documentId: string,
): Promise<string[]> {
  const rows = await dbx
    .select({ email: documentShares.email })
    .from(documentShares)
    .where(eq(documentShares.documentId, documentId));
  return rows.map((r) => r.email);
}
