import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { crossOrigin, unauthorized } from "@/lib/files/http";
import { browserUpload } from "@/lib/files/browser-upload";

/**
 * POST /api/files?spaceId=&parentId=&name=: the bytes are streamed into the store, never held whole in
 * memory.
 */
export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return crossOrigin();
  const user = await routeUser();
  if (!user) return unauthorized();
  return browserUpload(request, { ...viewerOf(user), kind: user.kind });
}
