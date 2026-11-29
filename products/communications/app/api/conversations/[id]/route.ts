import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { getConversation, updateConversation } from "@/lib/domain/staff";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { conversationGetInputSchema, conversationUpdateInputSchema, searchParams } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    const input = conversationGetInputSchema.parse({ ...(await context.params), ...searchParams(request) });
    return dataResponse(await getConversation(db, actor, input.id, input.before));
  });
}

export async function PATCH(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = conversationGetInputSchema.pick({ id: true }).parse(await context.params);
    const input = conversationUpdateInputSchema.parse(await readJson(request));
    return dataResponse(await updateConversation(db, actor, id, input));
  });
}
