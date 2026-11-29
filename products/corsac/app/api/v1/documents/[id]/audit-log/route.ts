import { requireApiKey, requireKeyDocument } from "@/lib/api/auth";
import { extractMeta } from "@/lib/ceremony/http";
import { db } from "@/lib/db/client";
import { buildChainExport, recordAccess } from "@/lib/seal/verify";

/**
 * GET /api/v1/documents/{id}/audit-log — the machine-verifiable chain
 * export (spec §7), byte-compatible with the vtoken chain route: every
 * event's exact canonical bytes plus the hash chain and RFC 3161 anchors,
 * so a third party can recompute with no access to this system. Evidence
 * egress leaves an access_log row like every other download.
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
