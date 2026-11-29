import { requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { problem } from "@codefox/shared/http/problems";
import { extractMeta } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { attachmentDisposition, latestRevision, recordAccess } from "@/lib/seal/verify";
import { getObject } from "@/lib/storage";

/**
 * GET /api/v1/documents/{id}/download — the sealed artifact, always the
 * LATEST revision (each revision is a strict byte extension of the last).
 * Every download leaves an access_log row, like the dashboard routes.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const doc = await requireKeyDocument(key, id);
  if (doc instanceof Response) return doc;
  const rev = await latestRevision(db, id);
  if (!rev)
    return problem(409, "Conflict", "Document is not yet sealed: the signed artifact is not available");
  await recordAccess(db, id, "downloaded", extractMeta(req));
  const bytes = await getObject(rev.fileKey);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-length": String(bytes.length),
      "content-disposition": attachmentDisposition(`${doc.title} (signed).pdf`),
      "cache-control": "private, no-store",
    },
  });
}
