import { requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { extractMeta } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { buildChainExport, recordAccess } from "@/lib/seal/verify";

/**
 * Byte-compatible with the vtoken chain route, so a third party can recompute the chain without this system.
 * Every download leaves an access_log row.
 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const doc = await requireKeyDocument(key, id);
  if (doc instanceof Response) return doc;
  await recordAccess(db, id, "downloaded", extractMeta(req));
  return Response.json(await buildChainExport(db, id));
}
