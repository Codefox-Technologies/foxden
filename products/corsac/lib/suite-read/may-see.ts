import type { SuiteRecord, SuiteRecordRef } from "@codefox/shared/contracts/suite-graph.ts";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { User } from "@/lib/auth/bootstrap";
import { canAccessDocument } from "@/lib/auth/require-api-user";
import type { DbOrTx } from "@/lib/db/client";
import { documents, documentShares } from "@/lib/db/schema";
import { SUITE_DOCUMENT_COLUMNS, toSuiteRecord } from "./record";

/**
 * Which of these documents may this person see? The dashboard's own answer:
 * `canAccessDocument` (the ladder, and shares by address, as the detail page
 * and the byte routes pass `documentShareEmails`), for a document that is not
 * deleted. A template is not a document here. A recipient who is not a reader
 * sees nothing: a counterparty reaches their paper through its signing token,
 * never through the dashboard. Anything left out is a no.
 */
export async function maySeeDocuments(
  dbx: DbOrTx,
  reader: User,
  refs: readonly SuiteRecordRef[],
  origin: string,
): Promise<SuiteRecord[]> {
  const ids = [...new Set(refs.filter((r) => r.app === "corsac" && r.type === "document").map((r) => r.id))];
  if (ids.length === 0) return [];
  const rows = await dbx
    .select(SUITE_DOCUMENT_COLUMNS)
    .from(documents)
    .where(and(inArray(documents.id, ids), eq(documents.kind, "document"), isNull(documents.deletedAt)));
  if (rows.length === 0) return [];
  // documentShareEmails, for every document at once.
  const shares = await dbx
    .select({ documentId: documentShares.documentId, email: documentShares.email })
    .from(documentShares)
    .where(inArray(documentShares.documentId, rows.map((r) => r.id)));
  const sharedWith = new Map<string, string[]>();
  for (const s of shares) sharedWith.set(s.documentId, [...(sharedWith.get(s.documentId) ?? []), s.email]);
  return rows
    .filter((doc) => canAccessDocument(reader, doc, { sharedEmails: sharedWith.get(doc.id) ?? [] }))
    .map((doc) => toSuiteRecord(doc, origin));
}
