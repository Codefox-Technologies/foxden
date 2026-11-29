import { routeUser } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { crossOrigin, refused, unauthorized } from "@/lib/files/http";
import { bodyOf } from "@/lib/files/serve";
import { uploadFileVersion } from "@/lib/files/upload";

/**
 * POST /api/files/<pageId>?name=&base=: a new copy of a file page, its next version (§5.4). With
 * `base`, the version the uploader saw: a newer one refuses the upload (409) rather than replace it unseen.
 */
export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ pageId: string }> }): Promise<Response> {
  if (!isSameOrigin(request)) return crossOrigin();
  const user = await routeUser();
  if (!user) return unauthorized();
  const q = new URL(request.url).searchParams;
  const base = q.get("base");
  const result = await uploadFileVersion({
    actor: { id: user.id, kind: user.kind },
    organisationId: user.organisationId,
    pageId: (await params).pageId,
    fileName: q.get("name"),
    body: bodyOf(request),
    ...(base !== null && /^\d+$/.test(base) ? { baseVersion: Number(base) } : {}),
  });
  if (!result.ok) return refused(result);
  return Response.json({ pageId: result.pageId, version: result.version }, { status: 201 });
}
