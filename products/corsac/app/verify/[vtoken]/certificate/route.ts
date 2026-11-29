import { extractMeta } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { resolveVtoken } from "@/lib/documents/queries";
import { attachmentDisposition, recordAccess, vtokenRateLimited } from "@/lib/seal/verify";
import { getObject } from "@/lib/storage";

/**
 * The certificate of completion for a verification token. No auth: the
 * vtoken is the entitlement, and tombstoned documents still download (§10).
 */
export async function GET(req: Request, ctx: { params: Promise<{ vtoken: string }> }) {
  const { vtoken } = await ctx.params;
  const meta = extractMeta(req);
  if (vtokenRateLimited(meta.ip))
    return Response.json({ error: "Too many requests" }, { status: 429 });
  const doc = await resolveVtoken(db, vtoken);
  if (!doc || !doc.certificateFileKey) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }
  await recordAccess(db, doc.id, "downloaded", meta);
  const bytes = await getObject(doc.certificateFileKey);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-length": String(bytes.length),
      "content-disposition": attachmentDisposition(`${doc.title} (certificate).pdf`),
      "cache-control": "no-store",
    },
  });
}
