import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { emptyInputSchema } from "@/lib/http/schemas";
import { slackPathSchema } from "@/lib/http/slack";
import { directBackend } from "@/lib/slack/direct";
import { checkSlackChannel } from "@/lib/slack/settings";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

// Joins the channel and posts one line there now, answering with the channel's state or a sentence saying what to fix.
export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = slackPathSchema.parse(await context.params);
    emptyInputSchema.parse(await readJson(request));
    return dataResponse(await checkSlackChannel(db, directBackend(), actor, id));
  });
}
