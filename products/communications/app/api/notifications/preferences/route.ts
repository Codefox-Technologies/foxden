import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { changePreferences, preferencesFor } from "@/lib/domain/notification-preferences";
import { emailAvailable } from "@/lib/email/transport";
import { requireStaff } from "@/lib/http/auth";
import { readJson } from "@/lib/http/body";
import { routeResponse } from "@/lib/http/response";
import { notificationPreferencesInputSchema } from "@/lib/http/schemas";

export const dynamic = "force-dynamic";

// The bell's notification settings (migration 0034): per topic, whether it reaches the session's own feed and whether
// it is emailed at once. Always the session's own choices: no route here takes a user id. The answer is the suite's
// wire itself (`@codefox/shared/notifications/email`), not Culpeo's `{ data }` envelope, because the shared hook
// (`useEmailPreferences`) reads it bare. Errors keep the product's envelope.
const NO_STORE = { "cache-control": "no-store" };

export async function GET(request: Request): Promise<Response> {
  return routeResponse(async () => {
    const db = getDatabase();
    const actor = await requireStaff(request, db);
    return Response.json(await preferencesFor(db, actor.id, emailAvailable()), { headers: NO_STORE });
  });
}

export async function PATCH(request: Request): Promise<Response> {
  return routeResponse(async () => {
    requireSameOrigin(request);
    const db = getDatabase();
    // A write, so the staff header must match the session, as every other staff write's (409 staff_session_changed).
    const actor = await requireStaff(request, db, true);
    const next = await changePreferences(db, actor.id, notificationPreferencesInputSchema.parse(await readJson(request)), emailAvailable());
    return Response.json(next, { headers: NO_STORE });
  });
}
