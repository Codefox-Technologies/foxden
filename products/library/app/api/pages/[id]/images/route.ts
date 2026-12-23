import { routeUser } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { crossOrigin, refused, unauthorized } from "@/lib/files/http";
import { bodyOf } from "@/lib/files/serve";
import { uploadDocImage } from "@/lib/files/upload";

/**
 * The body is the image's bytes, the answer `{ url }`. The URL serves the image only to the page's
 * readers.
 */
export const runtime = "nodejs";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  if (!isSameOrigin(request)) return crossOrigin();
  const user = await routeUser();
  if (!user) return unauthorized();
  const result = await uploadDocImage({ actor: { id: user.id, kind: user.kind }, organisationId: user.organisationId, pageId: (await params).id, body: bodyOf(request) });
  if (!result.ok) return refused(result);
  return Response.json({ url: result.url }, { status: 201 });
}
