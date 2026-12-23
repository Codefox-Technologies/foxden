import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { getPage, railNode, spacePages } from "@/lib/pages/queries";
import type { RailTree } from "@/components/shell/rail-trees";

/**
 * GET /api/pages/tree?space=<id>, or ?page=<id>. A space the person cannot read answers as an empty one; a
 * page that is missing, unreadable or in the trash answers 404.
 */
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  let viewer;
  try {
    viewer = viewerOf(await requireActionUser());
  } catch {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const params = new URL(request.url).searchParams;
  const pageId = params.get("page");
  const page = pageId ? await getPage(getDb(), viewer, pageId) : null;
  const spaceId = pageId ? (page && !page.trashedAt ? page.spaceId : null) : params.get("space");
  if (!spaceId) return Response.json({ error: "not found" }, { status: 404 });
  const tree: RailTree = { spaceId, pages: (await spacePages(getDb(), viewer, spaceId)).map(railNode) };
  return Response.json(tree);
}
