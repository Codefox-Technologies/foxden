import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { clearNotifications, listNotifications } from "@/lib/domain/notifications";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { dataResponse, routeResponse } from "@/lib/http/response";
import { notificationIdsInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

// The bell's feed (lib/domain/notifications.ts), polled by components/NotificationBell.tsx. Always the session's own
// rows: no route here takes a user id. The GET checks `X-Communications-User` when sent, as the other GET routes do;
// the clear requires it, as every staff write does, and the bell's feed sends it on all three requests.
export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    return dataResponse(await listNotifications(db, await requireStaff(request, db)));
  });
}

export async function DELETE(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    const actor = await requireStaff(request, db, true);
    const { ids } = notificationIdsInputSchema.parse(await readJson(request));
    return dataResponse({ cleared: await clearNotifications(db, actor, ids) });
  });
}
