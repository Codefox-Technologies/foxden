import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { followLink } from "@/lib/links/follow";

/**
 * GET /api/pages/<id>/link?to=<target>: where a `[[link]]` in page <id> goes, as data, so the side panel
 * can open it in place (components/preview). The same `followLink` as /p/<id>/link, so it answers the same:
 * the page it names when the person can read it, else the title to search for (§7.5).
 */
export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  let viewer;
  try {
    viewer = viewerOf(await requireActionUser());
  } catch {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const followed = await followLink(getDb(), viewer, (await params).id, new URL(request.url).searchParams.get("to") ?? "");
  if (!followed) return Response.json({ error: "not-found" }, { status: 404 });
  return Response.json(followed, { headers: { "Cache-Control": "private, no-store" } });
}
