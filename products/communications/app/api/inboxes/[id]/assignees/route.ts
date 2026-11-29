import { getDatabase } from "@/lib/db/client";
import { listAssignees } from "@/lib/domain/staff";
import { requireStaff } from "@/lib/http/auth";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { emptyInputSchema, inboxPathSchema, searchParams } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

/** Who a conversation in this inbox can be handed to, for the thread's owner picker. The PATCH applies the same rule. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    const { id } = inboxPathSchema.parse(await params);
    emptyInputSchema.parse(searchParams(request));
    return dataResponse(await listAssignees(db, actor, id));
  });
}
