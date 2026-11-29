import { setInboxAccess } from "@/lib/auth/service";
import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { requireStaffAdmin } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { staffInboxGrantInputSchema, staffPathSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

// The ids go straight to the service. This route used to map them back to an email and a slug for the CLI's
// function, which was fine while it was the only door; `set_staff_inbox_access` is the second, and the mapping
// now lives once in `setInboxAccess` rather than in each of them.
export async function POST(request: Request, context: Context): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaffAdmin(request, db, true);
    const { id } = staffPathSchema.parse(await context.params);
    const { inboxId, action } = staffInboxGrantInputSchema.parse(await readJson(request));
    const result = await setInboxAccess(db, actor, { userId: id, inboxId, action });
    return dataResponse({ result });
  });
}
