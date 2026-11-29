import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { pagesTitled } from "@/lib/search/query";

/**
 * GET /api/pages/titles?q=: what Ctrl K lists under "In your spaces" as a person types, the readable pages whose title
 * holds the words (`pagesTitled`), as `{ pages: [{ id, title, space: { name } }] }`. The palette once took every page a
 * person can read from the screen itself, so each screen grew with the library; it asks here instead.
 */
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  let viewer;
  try {
    viewer = viewerOf(await requireActionUser());
  } catch {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  const pages = await pagesTitled(getDb(), viewer, new URL(request.url).searchParams.get("q") ?? "");
  return Response.json({ pages: pages.map((p) => ({ id: p.id, title: p.title, space: { name: p.space.name } })) });
}
