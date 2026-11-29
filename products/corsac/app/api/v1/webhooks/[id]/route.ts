import { requireApiKey, requireKeyWebhook } from "@/lib/api/auth";
import { toApiWebhook } from "@/lib/api/serialize";
import { db } from "@/lib/db/client";
import { deleteWebhook } from "@/lib/webhooks/service";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/v1/webhooks/{id} — the webhook, never its secret. Owner-scoped. */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const row = await requireKeyWebhook(key, id);
  if (row instanceof Response) return row;
  return Response.json(toApiWebhook(row));
}

/**
 * DELETE /api/v1/webhooks/{id} — hard delete; delivery history cascades.
 * Owner-scoped: another key's webhook is a 404, never a delete.
 */
export async function DELETE(req: Request, ctx: Ctx): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const row = await requireKeyWebhook(key, id);
  if (row instanceof Response) return row;
  await deleteWebhook(db, row.id);
  return new Response(null, { status: 204 });
}
