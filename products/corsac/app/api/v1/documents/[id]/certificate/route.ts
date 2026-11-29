import { requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { problem } from "@codefox/shared/http/problems";
import { extractMeta } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { attachmentDisposition, recordAccess } from "@/lib/seal/verify";
import { getObject } from "@/lib/storage";

/**
 * GET /api/v1/documents/{id}/certificate — the certificate of completion,
 * minted by the terminal seal. Every download leaves an access_log row.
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
  if (!doc.certificateFileKey)
    return problem(
      409,
      "Conflict",
      "Document is not yet sealed: the certificate of completion is not available",
    );
  await recordAccess(db, id, "downloaded", extractMeta(req));
  const bytes = await getObject(doc.certificateFileKey);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-length": String(bytes.length),
      "content-disposition": attachmentDisposition(`${doc.title} (certificate).pdf`),
      "cache-control": "private, no-store",
    },
  });
}
