import { getDatabase } from "@/lib/db/client";
import { listConversations } from "@/lib/domain/staff";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { conversationListInputSchema, searchParams } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    return dataResponse(await listConversations(db, actor, conversationListInputSchema.parse(searchParams(request))));
  });
}
