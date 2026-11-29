import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { markNotificationsRead } from "@/lib/domain/notifications";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { notificationIdsInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

// Marks the session's own rows read: these, or all of them when `ids` is absent. Another person's ids match nothing.
// Same-origin and guard required, as every staff write is.
export async function POST(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { ids } = notificationIdsInputSchema.parse(await readJson(request));
    return dataResponse({ marked: await markNotificationsRead(db, actor, ids) });
  });
}
