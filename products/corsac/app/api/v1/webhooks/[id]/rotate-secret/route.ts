import { requireApiKey, requireKeyWebhook } from "@/lib/api/auth";
import { db } from "@/lib/db/client";
import { rotateWebhookSecret } from "@/lib/webhooks/service";

type Ctx = { params: Promise<{ id: string }> };

/** The secret is returned once, here; signatures under the old one stop verifying immediately. */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const row = await requireKeyWebhook(key, id);
  if (row instanceof Response) return row;
  const { secret } = await rotateWebhookSecret(db, id);
  return Response.json({ secret });
}
