import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { wholeGraph } from "@/lib/graph/query";
import { getSpace } from "@/lib/spaces/access";

/**
 * GET /api/graph: every page the reader can open and every link between them (§7.4), as columns
 * (`lib/graph/payload.ts`). `?space=<slug>` narrows it to one readable space, its constellation; a
 * space they cannot open is a 404 like a missing one (§7.5).
 */
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  let viewer;
  try {
    viewer = viewerOf(await requireActionUser());
  } catch {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const slug = new URL(request.url).searchParams.get("space");
  let spaceId: string | undefined;
  if (slug !== null) {
    const space = await getSpace(getDb(), viewer, { slug });
    if (!space) return Response.json({ error: "not-found" }, { status: 404 });
    spaceId = space.id;
  }
  return Response.json(await wholeGraph(getDb(), viewer, { spaceId }), { headers: { "Cache-Control": "private, no-store" } });
}
