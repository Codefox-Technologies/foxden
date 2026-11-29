import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { unlinkedMentions } from "@/lib/graph/suggestions";
import { getSpace } from "@/lib/spaces/access";

/**
 * GET /api/graph/suggestions: Tend's queue of unlinked mentions (`lib/graph/suggestions.ts`), the
 * pages whose title is written in another page with no link between them, as
 * `{ items: [{ target: { id, title }, mentions: [{ id, title, snippet }] }] }`, the most mentioned
 * first. `?space=<id>` narrows it to one readable space (an unreadable one is a 404 like a missing
 * one, §7.5); `?limit=` is the most targets (default 20, at most 50). Only pages the reader can open
 * are ever considered, so nothing here names one they cannot.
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
  const id = params.get("space");
  let spaceId: string | undefined;
  if (id !== null) {
    const space = await getSpace(getDb(), viewer, { id });
    if (!space) return Response.json({ error: "not-found" }, { status: 404 });
    spaceId = space.id;
  }
  const raw = params.get("limit");
  const items = await unlinkedMentions(getDb(), viewer, { spaceId, limit: raw === null || raw.trim() === "" ? undefined : Number(raw) });
  return Response.json({ items }, { headers: { "Cache-Control": "private, no-store" } });
}
