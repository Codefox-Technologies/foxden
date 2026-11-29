import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { updateInboxChannel } from "@/lib/domain/inboxes";
import { requireStaffAdmin } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { inboxPathSchema, inboxUpdateInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

/**
 * Manage a chat channel that already exists: rename it, or close its address to new conversations and open it
 * again. `POST /api/inboxes` could create one and nothing could touch it afterwards.
 *
 * `PATCH` and not `PUT`, because a body naming one field leaves the other alone; and no `DELETE`, because every
 * conversation that arrived through a channel cascades from its row — retiring is the reversible form of the
 * same intent and it keeps the history. There is no `GET` either, for the reason the collection route gives:
 * the channels an operator may see, now with their conversation counts and whether they are retired, travel on
 * `GET /api/workspace`.
 */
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
