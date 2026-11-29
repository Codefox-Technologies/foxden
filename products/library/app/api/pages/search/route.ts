import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { getPage } from "@/lib/pages/queries";
import { searchPages } from "@/lib/search/query";

/**
 * GET /api/pages/search?q=&from=<pageId>: what the editor's `[[` picker offers (§7.3), readable
 * pages by title or alias as `{ target, title }` (the editor's `PageOption`), `target` being what goes
 * between the brackets as written in page `from`: a page in another space carries its space's slug.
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
  const from = params.get("from");
  const fromSpaceId = from ? ((await getPage(getDb(), viewer, from))?.spaceId ?? null) : null;
  const pages = await searchPages(getDb(), viewer, params.get("q") ?? "", { fromSpaceId });
  return Response.json({ pages: pages.map((p) => ({ target: p.target, title: p.title, id: p.id, space: { slug: p.space.slug, name: p.space.name } })) });
}
