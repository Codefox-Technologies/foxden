import { requireApiKey, requireKeyWebhook } from "@/lib/api/auth";
import { db } from "@/lib/db/client";
import { rotateWebhookSecret } from "@/lib/webhooks/service";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/v1/webhooks/{id}/rotate-secret — mint a fresh secret, returned
 * ONCE here; signatures under the old secret stop verifying immediately.
 */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const row = await requireKeyWebhook(key, id);
  if (row instanceof Response) return row;
  const { secret } = await rotateWebhookSecret(db, id);
  return Response.json({ secret });
}
