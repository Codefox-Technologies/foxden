import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { crossOrigin, refused, unauthorized } from "@/lib/files/http";
import { bodyOf } from "@/lib/files/serve";
import { uploadFilePage } from "@/lib/files/upload";

/**
 * POST /api/files?spaceId=&parentId=&name=: a file as a new page (design §5.4). The body is the file's
 * bytes, streamed into the store as they arrive (never held whole in memory), up to the operator's limit.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return crossOrigin();
  const user = await routeUser();
  if (!user) return unauthorized();
  const q = new URL(request.url).searchParams;
  const result = await uploadFilePage({
    actor: { ...viewerOf(user), kind: user.kind },
    spaceId: q.get("spaceId") ?? "",
    parentId: q.get("parentId") || null,
    fileName: q.get("name"),
    body: bodyOf(request),
  });
  if (!result.ok) return refused(result);
  return Response.json({ pageId: result.pageId, version: result.version }, { status: 201 });
}
