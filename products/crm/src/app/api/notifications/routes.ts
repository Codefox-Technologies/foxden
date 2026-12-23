import { inboxRoutes } from "@codefox/shared/notifications/inbox-http.ts";
import { db } from "@/db/client";
import { getAllowedUser } from "@/lib/session";
import { connOf, inboxOf } from "@/modules/notifications/inbox";

/**
 * The bell's address (`/api/notifications`), one person's own: the session says whose, and no user id is ever taken
 * from the caller.
 */
export const routes = inboxRoutes({
  inbox: inboxOf(db),
  conn: () => connOf(db),
  me: async () => (await getAllowedUser())?.id ?? null,
});
