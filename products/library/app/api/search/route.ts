import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { search } from "@/lib/search/query";

/**
 * GET /api/search?q=: the palette's search (§13.1), the best few readable pages for `q` with a
 * snippet each, under the reader's own session. The search page renders on the server; this is for
 * what fetches as you type.
 */
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  let viewer;
  try {
    viewer = viewerOf(await requireActionUser());
  } catch {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const q = new URL(request.url).searchParams.get("q") ?? "";
  return Response.json(await search(getDb(), viewer, q, {}, { limit: 8 }));
}
