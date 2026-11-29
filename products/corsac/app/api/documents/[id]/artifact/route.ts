import { canAccessDocument, requireApiUser } from "@/lib/auth/require-api-user";
import { extractMeta } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { documentShareEmails } from "@/lib/documents/shares";
import { getDocument } from "@/lib/documents/service";
import { attachmentDisposition, latestRevision, recordAccess } from "@/lib/seal/verify";
import { getObject } from "@/lib/storage";

/**
 * Dashboard download of the sealed artifact (latest revision) — session-guarded
 * and scoped to the document's owner (admins see all); the dashboard keeps
 * hiding tombstoned documents (the vtoken routes are the retention surface).
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  const doc = await getDocument(db, id);
  const sharedEmails = doc ? await documentShareEmails(db, id) : [];
  if (!doc || doc.deletedAt || !canAccessDocument(user, doc, { sharedEmails }))
    return Response.json({ error: "Document not found" }, { status: 404 });
  const rev = await latestRevision(db, id);
  if (!rev) return Response.json({ error: "Document not found" }, { status: 404 });
  await recordAccess(db, id, "downloaded", extractMeta(req));
  const bytes = await getObject(rev.fileKey);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-length": String(bytes.length),
      "content-disposition": attachmentDisposition(`${doc.title} (${doc.status === "completed" ? "signed" : doc.status}).pdf`),
      "cache-control": "private, no-store",
    },
  });
}
