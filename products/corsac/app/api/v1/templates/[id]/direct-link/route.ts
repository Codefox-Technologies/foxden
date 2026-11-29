import { requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { db } from "@/lib/db/client";
import { mintDirectLink, revokeDirectLink } from "@/lib/directlink/manage";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/v1/templates/{id}/direct-link — idempotent slug mint (spec §8).
 * v1 restriction: single-role templates only (422). Deliberately NOT wrapped
 * in withIdempotency: the guarded UPDATE in `mintDirectLink` (fill a NULL
 * slot, read back the one winner) is the real idempotency — a stored replay
 * could resurrect a slug that DELETE has since cleared. The MCP tools call the
 * same two functions (lib/directlink/manage.ts).
 */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const doc = await requireKeyDocument(key, id, "template");
  if (doc instanceof Response) return doc;
  try {
    const { slug, url } = await mintDirectLink(db, id);
    return Response.json({ slug, url });
  } catch (e) {
    return apiError(e);
  }
}

/** DELETE /api/v1/templates/{id}/direct-link — clear the slug (kills the public URL). */
export async function DELETE(req: Request, ctx: Ctx): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const doc = await requireKeyDocument(key, id, "template");
  if (doc instanceof Response) return doc;
  await revokeDirectLink(db, id);
  return new Response(null, { status: 204 });
}
