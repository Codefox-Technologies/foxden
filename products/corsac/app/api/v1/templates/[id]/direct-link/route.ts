import { requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { apiError } from "@/lib/api/errors";
import { db } from "@/lib/db/client";
import { mintDirectLink, revokeDirectLink } from "@/lib/directlink/manage";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Single-role templates only (422). Not wrapped in withIdempotency: a stored replay could bring back a slug
 * that DELETE has since cleared. The guarded UPDATE in `mintDirectLink` is the idempotency.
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

/** Clearing the slug kills the public URL. */
export async function DELETE(req: Request, ctx: Ctx): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const doc = await requireKeyDocument(key, id, "template");
  if (doc instanceof Response) return doc;
  await revokeDirectLink(db, id);
  return new Response(null, { status: 204 });
}
