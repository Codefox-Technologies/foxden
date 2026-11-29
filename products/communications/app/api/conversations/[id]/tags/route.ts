import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { addConversationTag, removeConversationTag } from "@/lib/domain/staff";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { conversationGetInputSchema, conversationTagInputSchema, searchParams } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

/** Put a tag on a conversation. A tag it already carries is left as it is. */
export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = conversationGetInputSchema.pick({ id: true }).parse(await context.params);
    const input = conversationTagInputSchema.parse(await readJson(request));
    return dataResponse(await addConversationTag(db, actor, id, input));
  });
}

/** Take a tag off a conversation (`?tag=`, so any character survives the URL). A tag it does not carry is nothing to remove. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = conversationGetInputSchema.pick({ id: true }).parse(await context.params);
    const input = conversationTagInputSchema.parse(searchParams(request));
    return dataResponse(await removeConversationTag(db, actor, id, input));
  });
}
