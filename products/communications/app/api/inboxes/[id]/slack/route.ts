import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { emptyInputSchema, searchParams } from "@/lib/http/schemas";
import { parseSlackInboxSettingsInput, slackPathSchema } from "@/lib/http/slack";
import { getSlackInboxSettings, setSlackInboxSettings } from "@/lib/slack/settings";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    const { id } = slackPathSchema.parse(await context.params);
    emptyInputSchema.parse(searchParams(request));
    return dataResponse(await getSlackInboxSettings(db, actor, id));
  });
}

export async function PATCH(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = slackPathSchema.parse(await context.params);
    const input = parseSlackInboxSettingsInput(await readJson(request));
    return dataResponse(await setSlackInboxSettings(db, actor, { inboxId: id, ...input }));
  });
}
