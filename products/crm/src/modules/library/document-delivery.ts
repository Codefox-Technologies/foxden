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
 * The outsider-delivery decision for a document a Library room shows by
 * reference (phase 4, purpose `view`): may this pinned version of a document
 * Fennec keeps be shown to a room's visitor, without being copied? Fennec
 * decides, not Library.
 *
 * Allowed only when every one of these holds: Fennec keeps its own client
 * documents (`client_documents_in` is `fennec`, with the documents module on);
 * the version exists, on that document; the document is for the client (not
 * `internal`), not confidential and not retired, and the version holds no
 * credential the arrival scan found; and the version still hashes to the pinned
 * SHA-256 (else `changed`). The URL handed over is the version's file route
 * (`fennecDocumentFilePath`), which Library fetches signed with the pair's
 * secret and checks against the same hash.
 */

/** How long Fennec vouches for the file's address: Library fetches it at once, inside the pair's 300 s window. */
export const DOCUMENT_VIEW_VOUCHED_MS = 5 * 60_000;

/** Fennec keeps its own client documents: the documents module is on and `client_documents_in` is `fennec`. */
export async function keepsOwnDocuments(db: DbOrTx): Promise<boolean> {
  return features.module("documents") && (await clientDocumentSettings(db)).clientDocumentsIn === "fennec";
}

/**
 * Whether a version may go to a room: its document is for the client, not confidential and not retired, and the
 * arrival scan found no credential in it. The suite graph's find pins only such a version (`suite-read/pin.ts`).
 */
export function mayLeave(row: { audience: string; confidential: boolean; status: string; credentialFindings: unknown[] | null }): boolean {
  return row.audience !== "internal" && !row.confidential && row.status !== "retired" && !row.credentialFindings?.length;
}

export async function decideDocumentView(db: DbOrTx, request: OutsiderDeliveryRequest, now = new Date()): Promise<OutsiderDeliveryAnswer> {
  const { item } = request;
  // A Corsac signed document is Corsac's to decide; Fennec holds none.
  if (item.type !== "document-version") return denyOutsider("not_found");
  if (!(await keepsOwnDocuments(db))) return denyOutsider("not_configured");
  const [row] = await db
    .select({
      documentId: documentVersions.documentId,
      sha256: documentVersions.sha256,
      credentialFindings: documentVersions.credentialFindings,
      audience: documents.audience,
      confidential: documents.confidential,
      status: documents.status,
    })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(eq(documentVersions.id, item.versionId))
    .limit(1);
  if (!row || row.documentId !== item.documentId) return denyOutsider("not_found");
  if (!mayLeave(row)) return denyOutsider("not_deliverable");
  if (row.sha256 !== item.sha256) return denyOutsider("changed");
  return allowOutsider({
    url: `${env().APP_ORIGIN.replace(/\/+$/, "")}${fennecDocumentFilePath(item.versionId)}`,
    expiresAt: new Date(now.getTime() + DOCUMENT_VIEW_VOUCHED_MS),
  });
}
