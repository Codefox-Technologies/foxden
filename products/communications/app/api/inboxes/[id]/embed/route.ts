import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { getEmbedSettings, setEmbedSettings } from "@/lib/embed/settings";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { EMBED_JSON_BYTES, embedPathSchema, parseEmbedSettingsInput } from "@/lib/http/embed";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { emptyInputSchema, searchParams } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    const { id } = embedPathSchema.parse(await context.params);
    emptyInputSchema.parse(searchParams(request));
    return dataResponse(await getEmbedSettings(db, actor, id));
  });
}

export async function PATCH(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = embedPathSchema.parse(await context.params);
    const input = parseEmbedSettingsInput(await readJson(request, EMBED_JSON_BYTES));
    return dataResponse(await setEmbedSettings(db, actor, { inboxId: id, ...input }));
  });
}
