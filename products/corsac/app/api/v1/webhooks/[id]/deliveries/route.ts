import { requireApiKey, requireKeyWebhook } from "@/lib/api/auth";
import { encodeCursor, pageParams } from "@/lib/api/pagination";
import { problem } from "@codefox/shared/http/problems";
import { toApiWebhookDelivery } from "@/lib/api/serialize";
import { db } from "@/lib/db/client";
import { listWebhookDeliveries } from "@/lib/webhooks/service";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/v1/webhooks/{id}/deliveries — keyset-paginated attempt log, newest first. */
export async function GET(req: Request, ctx: Ctx): Promise<Response> {
  const key = await requireApiKey(req);
  if (key instanceof Response) return key;
  const { id } = await ctx.params;
  const { limit, cursor } = pageParams(new URL(req.url));
  if (cursor === "invalid") return problem(400, "Invalid cursor");
  const row = await requireKeyWebhook(key, id);
  if (row instanceof Response) return row;
  const rows = await listWebhookDeliveries(db, id, {
    limit: limit + 1, // the extra row decides nextCursor
    before: cursor ?? undefined,
  });
  const page = rows.slice(0, limit);
  const nextCursor = rows.length > limit ? encodeCursor(page[page.length - 1]) : null;
  return Response.json({ data: page.map(toApiWebhookDelivery), nextCursor });
}
