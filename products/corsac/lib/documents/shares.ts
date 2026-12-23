import { asc, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { documentShares } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { refuseOnPlayground } from "@/lib/playground";

/** A share is a reader: it never mints a signing token and never lets them sign. Signers are in `recipients`. */

interface DocumentShareRow {
  id: string;
  email: string;
  createdAt: Date;
}

/**
 * Idempotent: the unique index on `(document_id, lower(email))` folds a re-share onto the existing row. The
 * caller validates the address.
 */
export async function shareDocument(
  dbx: DbOrTx,
  documentId: string,
  email: string,
  createdBy: string,
): Promise<void> {
  // The playground keeps each member's work their own.
  refuseOnPlayground("Sharing a document with someone");
  await dbx
    .insert(documentShares)
    .values({ id: newId("shr"), documentId, email: email.trim(), createdBy })
    .onConflictDoNothing();
}

/** Nothing happens if the address was not shared. */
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

/** The read guards pass these to `canAccessDocument`. */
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
