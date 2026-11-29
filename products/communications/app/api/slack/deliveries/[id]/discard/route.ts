import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { emptyInputSchema } from "@/lib/http/schemas";
import { slackPathSchema } from "@/lib/http/slack";
import { actOnSlackDelivery } from "@/lib/slack/settings";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = slackPathSchema.parse(await context.params);
    emptyInputSchema.parse(await readJson(request));
    return dataResponse(await actOnSlackDelivery(db, actor, id, "discard"));
  });
}
