import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { localGraph } from "@/lib/graph/query";

/**
 * GET /api/graph/pages/<id>?depth=1|2: one page's neighbourhood with each link's sentence (§7.4), for
 * its local graph and a node's hover card. A page the reader cannot open is a 404 like a missing one.
 */
export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  let viewer;
  try {
    viewer = viewerOf(await requireActionUser());
  } catch {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const depth = new URL(request.url).searchParams.get("depth") === "2" ? 2 : 1;
  const found = await localGraph(getDb(), viewer, (await params).id, { depth });
  if (!found) return Response.json({ error: "not-found" }, { status: 404 });
  return Response.json(found, { headers: { "Cache-Control": "private, no-store" } });
}
