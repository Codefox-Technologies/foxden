import { inboxRoutes } from "@codefox/shared/notifications/inbox-http.ts";
import { getSessionCtx } from "@/lib/auth";
import { inbox, inboxConn } from "@/lib/notifications";

/** The person comes from the session, never from the caller, so another person's ids match nothing. */
export const routes = inboxRoutes({ inbox, conn: inboxConn, me: async () => (await getSessionCtx())?.userId ?? null });
