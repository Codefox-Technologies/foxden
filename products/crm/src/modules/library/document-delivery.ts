import { fennecDocumentFilePath } from "@codefox/shared/contracts/library-fennec.ts";
import {
  allowOutsider,
  denyOutsider,
  type OutsiderDeliveryAnswer,
  type OutsiderDeliveryRequest,
} from "@codefox/shared/contracts/outsider-delivery.ts";
import { eq } from "drizzle-orm";
import { env, features } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { documentVersions, documents } from "@/db/schema";
import { clientDocumentSettings } from "@/modules/settings/registry";

/**
 * Fennec decides, not Library, whether a room may show a document version. Allowed only when every one of
 * these holds: the documents module is on; the version exists, on that document, and the document is still
 * kept here; the document is for the client (not `internal`), not confidential and not retired; the
 * arrival scan found no credential in the version; and it still hashes to the pinned SHA-256 (else
 * `changed`).
 */

/** Library fetches the file at once, inside the pair's 300 s window. */
export const DOCUMENT_VIEW_VOUCHED_MS = 5 * 60_000;

/** The documents module is on and Library is not connected. */
export async function keepsOwnDocuments(db: DbOrTx): Promise<boolean> {
  return features.module("documents") && (await clientDocumentSettings(db)).clientDocumentsIn === "fennec";
}

/**
 * Only for the client, not confidential, not retired, and with no credential found by the arrival scan.
 * `suite-read/pin.ts` pins only such a version.
 */
export function mayLeave(row: { audience: string; confidential: boolean; status: string; credentialFindings: unknown[] | null }): boolean {
  return row.audience !== "internal" && !row.confidential && row.status !== "retired" && !row.credentialFindings?.length;
}

export async function decideDocumentView(db: DbOrTx, request: OutsiderDeliveryRequest, now = new Date()): Promise<OutsiderDeliveryAnswer> {
  const { item } = request;
  // A Corsac signed document is Corsac's to decide.
  if (item.type !== "document-version") return denyOutsider("not_found");
  if (!features.module("documents")) return denyOutsider("not_configured");
  const [row] = await db
    .select({
      documentId: documentVersions.documentId,
      sha256: documentVersions.sha256,
      credentialFindings: documentVersions.credentialFindings,
      audience: documents.audience,
      confidential: documents.confidential,
      status: documents.status,
      libraryPageId: documents.libraryPageId,
    })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(eq(documentVersions.id, item.versionId))
    .limit(1);
  if (!row || row.documentId !== item.documentId) return denyOutsider("not_found");
  // A version pinned in a room while the document lived here keeps opening until the document moves.
  if (row.libraryPageId) return denyOutsider("not_configured");
  if (!mayLeave(row)) return denyOutsider("not_deliverable");
  if (row.sha256 !== item.sha256) return denyOutsider("changed");
  return allowOutsider({
    url: `${env().APP_ORIGIN.replace(/\/+$/, "")}${fennecDocumentFilePath(item.versionId)}`,
    expiresAt: new Date(now.getTime() + DOCUMENT_VIEW_VOUCHED_MS),
  });
}
