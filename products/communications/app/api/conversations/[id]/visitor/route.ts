import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { eraseVisitor } from "@/lib/domain/erase";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { conversationGetInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

/** Erase the visitor behind this conversation, and every conversation they had (`lib/domain/erase.ts`). */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { id } = conversationGetInputSchema.pick({ id: true }).parse(await context.params);
    return dataResponse(await eraseVisitor(db, actor, id));
  });
}
