import { verifyFileRequest, type FileFetchCode } from "@codefox/shared/contracts/files.ts";
import { libraryCorsacSecret } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { redeemLibraryFileGrant } from "@/lib/library/delivery";
import { inlineDisposition } from "@/lib/seal/verify";
import { getObject } from "@/lib/storage";
import { instanceOrgId } from "@/lib/suite/notify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/suite/library/files/[documentId]?grant=… : the sealed PDF an allow
 * from the door (`../route.ts`) hands Vulpes Library, and nothing else.
 *
 * Three checks, each enough to refuse:
 *
 *  1. **Library, and only Library.** The request is signed with the door's
 *     pair secret exactly as `fetchFile` signs it (`verifyFileRequest`, app
 *     `library`), for this instance's organisation. A grant copied out of a
 *     log is useless without the secret.
 *  2. **The grant.** Made for this document, unspent and in its window; this
 *     request spends it, whatever comes next. Any other grant is `not_found`.
 *  3. **Still deliverable.** The document is still completed and not private
 *     or deleted; the bytes are the revision the grant was made for, whose hash
 *     Library pinned and checks again.
 */

function refuse(code: FileFetchCode, status: number) {
  return Response.json({ error: code }, { status, headers: { "cache-control": "no-store" } });
}

export async function GET(request: Request, ctx: { params: Promise<{ documentId: string }> }) {
  const secret = libraryCorsacSecret();
  if (!secret) return refuse("not_configured", 503);

  const url = new URL(request.url);
  const verified = verifyFileRequest({
    pathWithQuery: url.pathname + url.search,
    headers: request.headers,
    secretFor: (app) => (app === "library" ? secret : null),
    allowedApps: ["library"],
  });
  if (!verified.ok) return refuse(verified.code, verified.status);
  if (verified.orgId !== instanceOrgId()) return refuse("org_mismatch", 403);

  const { documentId } = await ctx.params;
  const grant = url.searchParams.get("grant");
  if (!grant) return refuse("not_found", 404);
  const served = await redeemLibraryFileGrant(db, { documentId, grant });
  if (!served.ok) return refuse(served.code, served.code === "not_found" ? 404 : 403);

  const bytes = await getObject(served.fileKey);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-length": String(bytes.length),
      "content-disposition": inlineDisposition(`${served.title}.pdf`),
      // A cached copy is a file that stays readable after Corsac stops serving it.
      "cache-control": "private, no-store",
    },
  });
}
