import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { crossOrigin, unauthorized } from "@/lib/files/http";
import { browserUpload } from "@/lib/files/browser-upload";

/**
 * POST /api/files/<pageId>?name=&base=: `base` is the version the uploader saw; a newer one refuses the
 * upload (409) rather than replace it unseen.
 */
export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ pageId: string }> }): Promise<Response> {
  if (!isSameOrigin(request)) return crossOrigin();
  const user = await routeUser();
  if (!user) return unauthorized();
  return browserUpload(request, { ...viewerOf(user), kind: user.kind }, (await params).pageId);
}
