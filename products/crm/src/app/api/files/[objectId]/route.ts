import { eq } from "drizzle-orm";
import { verifyFileRequest, type FileFetchCode } from "@codefox/shared/contracts/files.ts";
import { env, features } from "@/config/env";
import { db } from "@/db/client";
import { documentVersions, documents } from "@/db/schema";
import { versionFileName } from "@/modules/client-record/documents";
import { documentStore } from "@/modules/client-record/store";
import { attachmentDisposition } from "../../client-documents/shape";
import { libraryOrgId } from "@/modules/library/pair";
import { clientDocumentSettings } from "@/modules/settings/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `GET /api/files/<versionId>`: one document version's file, to Library alone
 * (phase 2), so a document moved into a
 * client space arrives with every version's bytes. Modelled on Corsac's route
 * of the same name.
 *
 * 1. **Authenticity.** `verifyFileRequest` against the pair's secret, for the
 *    app the request names, which must be Library: no other product reads
 *    Fennec's documents this way. The path is inside the signed string, so a
 *    captured request cannot be replayed for another version.
 * 2. **Tenancy.** The signed organisation must be this instance's.
 * 3. **Exportability.** A version the arrival scan found a credential in never
 *    leaves (its file is as uploaded, and only an admin takes it away here). A
 *    confidential document leaves only for the move, so only while client
 *    documents are kept in Library (`client_documents_in`): filing a copy and
 *    showing one in a room both run only while they are kept here, and never
 *    take a confidential one. Whatever is served is what the move's reference
 *    hashed: the stored file, or the stored text.
 *
 * The person behind the move was decided in Fennec (an admin's action); this
 * route decides only whether Library may have the file.
 */
function refuse(code: FileFetchCode, status: number) {
  // A code, never prose: it lands in Library's logs.
  return Response.json({ error: code }, { status, headers: { "cache-control": "no-store" } });
}

export async function GET(request: Request, ctx: { params: Promise<{ objectId: string }> }) {
  if (!features.module("documents") || !features.libraryPair()) return refuse("unknown_app", 403);
  const url = new URL(request.url);
  const verified = verifyFileRequest({
    pathWithQuery: url.pathname + url.search,
    headers: request.headers,
    secretFor: (app) => (app === "library" ? (env().LIBRARY_FENNEC_SECRET ?? null) : null),
    allowedApps: ["library"],
  });
  if (!verified.ok) return refuse(verified.code, verified.status);
  if (verified.orgId !== libraryOrgId()) return refuse("org_mismatch", 403);

  const { objectId } = await ctx.params;
  const [row] = await db
    .select({
      version: documentVersions.version,
      contentType: documentVersions.contentType,
      fileName: documentVersions.fileName,
      storeKey: documentVersions.storeKey,
      text: documentVersions.text,
      credentialFindings: documentVersions.credentialFindings,
      title: documents.title,
      confidential: documents.confidential,
    })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(eq(documentVersions.id, objectId))
    .limit(1);
  if (!row) return refuse("not_found", 404);
  if (row.credentialFindings?.length) return refuse("not_exportable", 403);
  if (row.confidential && (await clientDocumentSettings(db)).clientDocumentsIn !== "library") return refuse("not_exportable", 403);

  console.info(`[library] served ${objectId}` + (verified.requestedBy ? ` for ${verified.requestedBy}` : ""));
  const headers: Record<string, string> = {
    // The type it was stored as: Library reads the bytes on a server, and names them by it.
    "content-type": row.contentType,
    "content-disposition": attachmentDisposition(versionFileName(row.title, row)),
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
    "content-security-policy": "default-src 'none'; sandbox",
  };
  if (row.storeKey) {
    const size = await documentStore.objectSize(row.storeKey);
    if (size === null) return refuse("not_found", 404);
    return new Response(documentStore.getObjectStream(row.storeKey), { headers: { ...headers, "content-length": String(size) } });
  }
  const bytes = Buffer.from(row.text, "utf8");
  return new Response(new Uint8Array(bytes), { headers: { ...headers, "content-length": String(bytes.length) } });
}
