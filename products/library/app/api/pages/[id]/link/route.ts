import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { followLink } from "@/lib/links/follow";

/**
 * The page a `[[link]]` names when the person can read it, else the title to search for, whether it is
 * missing or unreadable.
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
