import { desc, eq, inArray } from "drizzle-orm";
import type { SuitePin } from "@codefox/shared/contracts/suite-graph.ts";
import type { DbOrTx } from "@/db/client";
import { documentVersions, documents } from "@/db/schema";
import { keepsOwnDocuments, mayLeave } from "@/modules/library/document-delivery";

/**
 * The pin a Library room adds a Fennec document by (rooms by reference, phase
 * 4): its latest version that may go outside, and that version's SHA-256,
 * under exactly the rules a room's view is decided by
 * (`modules/library/document-delivery.ts`). None while Fennec does not keep
 * its own documents, and none for a document that is internal, confidential
 * or retired, or whose every version holds a credential: Library then does
 * not add it. Answered on find only; may-see never carries one.
 */
export async function documentPins(db: DbOrTx, ids: readonly string[]): Promise<Map<string, SuitePin>> {
  const pins = new Map<string, SuitePin>();
  if (ids.length === 0 || !(await keepsOwnDocuments(db))) return pins;
  const rows = await db
    .select({
      documentId: documentVersions.documentId,
      versionId: documentVersions.id,
      sha256: documentVersions.sha256,
      credentialFindings: documentVersions.credentialFindings,
      audience: documents.audience,
      confidential: documents.confidential,
      status: documents.status,
    })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(inArray(documentVersions.documentId, [...new Set(ids)]))
    .orderBy(desc(documentVersions.version));
  // Newest first: the first version of each document that may leave is its pin.
  for (const row of rows) if (!pins.has(row.documentId) && mayLeave(row)) pins.set(row.documentId, { version: row.versionId, sha256: row.sha256 });
  return pins;
}
