import { canAccessDocument, requireApiUser } from "@/lib/auth/require-api-user";
import { db } from "@/lib/db/client";
import { documentShareEmails } from "@/lib/documents/shares";
import { getDocument } from "@/lib/documents/service";
import { contentDisposition } from "@codefox/shared/files/serve";
import { getObject } from "@/lib/storage";

/**
 * Scoped by the document's access, so one member cannot enumerate another owner's contracts. The ceremony's
 * /api/sign/[token]/pdf is token-scoped and never reused here.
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
      "content-disposition": contentDisposition(doc.sourceFilename ?? "document.pdf", "inline"),
      "cache-control": "private, no-store",
    },
  });
}
