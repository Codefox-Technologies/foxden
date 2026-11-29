import { headers } from "next/headers";
import { isLinkLive } from "@codefox/shared/access";
import { clientIp } from "@/lib/auth/request-guard";
import { db } from "@/lib/db/client";
import { linkRateLimited, resolveDocumentLink } from "@/lib/documents/links";
import { inlineDisposition } from "@/lib/seal/verify";
import { getObject } from "@/lib/storage";

/**
 * The source PDF behind a public share link (0019) — token-scoped, no session.
 * The token IS the entitlement, exactly like the verification-page routes; this
 * is the byte counterpart of `app/l/[token]/page.tsx`.
 *
 * A dead link (missing, revoked, expired) and a document with no bytes both 404
 * — the same non-disclosure the session routes use, so a stale URL never
 * confirms a document exists. Rate-limited per IP before the DB is touched.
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
      "content-disposition": inlineDisposition(doc.sourceFilename ?? "document.pdf"),
      "cache-control": "private, no-store",
    },
  });
}
