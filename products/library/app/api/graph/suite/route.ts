import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { suiteLayer } from "@/lib/graph/suite";

/**
 * GET /api/graph/suite: the records in Fennec, Arctic and Corsac that pages the reader can open link to, each
 * one the product let this reader see just now (`lib/graph/suite.ts`), as columns. `?page=<id>&depth=1|2` narrows
 * it to that page's neighbourhood, for its local graph; a page the reader cannot open is a 404 like a missing one.
 * Its own request after the graph's payload, so the graph never waits on another product.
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
  const scope = pageId === null ? { whole: true as const } : { pageId, depth: params.get("depth") === "2" ? (2 as const) : (1 as const) };
  const layer = await suiteLayer(getDb(), viewer, scope);
  if (!layer) return Response.json({ error: "not-found" }, { status: 404 });
  return Response.json(layer, { headers: { "Cache-Control": "private, no-store" } });
}
