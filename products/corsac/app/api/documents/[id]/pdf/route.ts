import { canAccessDocument, requireApiUser } from "@/lib/auth/require-api-user";
import { db } from "@/lib/db/client";
import { documentShareEmails } from "@/lib/documents/shares";
import { getDocument } from "@/lib/documents/service";
import { inlineDisposition } from "@/lib/seal/verify";
import { getObject } from "@/lib/storage";

/**
 * The source PDF for the builder and the detail page's "download original" —
 * session-guarded (the ceremony's /api/sign/[token]/pdf is token-scoped and
 * never reused here). Scoped to the document's owner (admins see all), so one
 * signed-in member cannot enumerate another owner's contracts.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const user = await requireApiUser();
  if (user instanceof Response) return user;
  const { id } = await ctx.params;
  const doc = await getDocument(db, id);
  const sharedEmails = doc ? await documentShareEmails(db, id) : [];
  if (!doc || doc.deletedAt || !doc.sourceFileKey || !canAccessDocument(user, doc, { sharedEmails })) {
    return Response.json({ error: "Document not found" }, { status: 404 });
  }
  const bytes = await getObject(doc.sourceFileKey);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-length": String(bytes.length),
      "content-disposition": inlineDisposition(doc.sourceFilename ?? "document.pdf"),
      "cache-control": "private, no-store",
    },
  });
}
