import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { updateInboxChannel } from "@/lib/domain/inboxes";
import { requireStaffAdmin } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { inboxPathSchema, inboxUpdateInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

/** No `DELETE`: every conversation that arrived through a channel cascades from its row. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaffAdmin(request, db, true);
    const { id } = inboxPathSchema.parse(await params);
    const input = inboxUpdateInputSchema.parse(await readJson(request));
    return dataResponse(await updateInboxChannel(db, actor, { id, ...input }));
  });
}
