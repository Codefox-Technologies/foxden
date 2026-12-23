import { headers } from "next/headers";
import { isLinkLive } from "@codefox/shared/access";
import { clientIp } from "@/lib/auth/request-guard";
import { db } from "@/lib/db/client";
import { linkRateLimited, resolveDocumentLink } from "@/lib/documents/links";
import { contentDisposition } from "@codefox/shared/files/serve";
import { getObject } from "@/lib/storage";

/**
 * The token is the entitlement. A dead link and a document with no bytes both answer 404, so a stale URL never
 * confirms a document exists. Rate-limited per IP before the database is touched.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const ip = clientIp(await headers());
  if (linkRateLimited(ip)) return Response.json({ error: "Too many requests" }, { status: 429 });

  const doc = await resolveDocumentLink(db, token);
  const live = doc && isLinkLive({ token, expiresAt: doc.linkExpiresAt?.getTime() ?? null }, Date.now());
  if (!doc || !live || doc.deletedAt || !doc.sourceFileKey) {
    return Response.json({ error: "Not found" }, { status: 404 });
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
