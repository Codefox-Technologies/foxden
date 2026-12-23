import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { followLink } from "@/lib/links/follow";

/**
 * GET /p/<id>/link?to=<target>: follows a `[[link]]`. A page the person cannot read and a missing one both
 * lead to a search for the title, so they look the same.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const user = await requireActionUser().catch(() => null);
  if (!user) return new Response("Sign in to follow this link.", { status: 401 });
  const url = new URL(request.url);
  const followed = await followLink(getDb(), viewerOf(user), (await params).id, url.searchParams.get("to") ?? "");
  if (!followed) return new Response("That page does not exist, or you cannot open it.", { status: 404 });
  const to = "page" in followed ? `/p/${followed.page}${followed.anchor ? `#${followed.anchor}` : ""}` : `/search?q=${encodeURIComponent(followed.missing)}${followed.writeIn ? `&write=${encodeURIComponent(followed.writeIn)}` : ""}`;
  return new Response(null, { status: 303, headers: { location: to, "cache-control": "private, no-store" } });
}
