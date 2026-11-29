import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { followLink } from "@/lib/links/follow";

/**
 * GET /p/<id>/link?to=<target>: a `[[link]]` in page <id> followed (§7.3), what the editor and the
 * reading view open on a click. To the page it names when the person can read it; else to a search
 * for the title it names, so a missing page and one they cannot read look the same (§7.5), with the offer to write
 * it where the person may write in the space it would be in (`writeIn`, lib/links/follow.ts). A linking
 * page they cannot read is a 404 like any missing page.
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
