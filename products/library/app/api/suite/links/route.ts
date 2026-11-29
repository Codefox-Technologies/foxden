import { z } from "zod/v3";
import { routeUser, viewerOf } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { getDb } from "@/lib/db/client";
import { getPage } from "@/lib/pages/queries";
import { suiteLinks } from "@/lib/suite/links";

/**
 * POST /api/suite/links `{ page, targets }`: how page <page>'s links into Fennec, Arctic and Corsac are drawn for
 * the person reading it (lib/suite/links.ts), each record asked of its product as them, now. `targets` are the
 * link targets the page holds as the browser has it (a live doc's may be ahead of its last version). A page they
 * cannot read is a 404 like any missing page, and nothing is asked. Never cached: a yes is this request's only.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const body = z.object({ page: z.string().min(1).max(100), targets: z.array(z.string().max(300)).max(20_000) }).strict();
const NO_STORE = { "cache-control": "private, no-store" };

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return Response.json({ error: "bad_origin" }, { status: 403, headers: NO_STORE });
  const user = await routeUser();
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "invalid_body" }, { status: 400, headers: NO_STORE });
  const viewer = viewerOf(user);
  const db = getDb();
  if (!(await getPage(db, viewer, parsed.data.page))) return Response.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  return Response.json(await suiteLinks(db, viewer, parsed.data.targets), { headers: NO_STORE });
}
