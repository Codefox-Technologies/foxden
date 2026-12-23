import { inboxRoutes } from "@codefox/shared/notifications/inbox-http.ts";
import { consoleUser } from "@/lib/agent/api";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { db } from "@/lib/db/client";
import { conn, inbox } from "./inbox";

/** The person is the session's, never a parameter, and a write must come from the console's own origin. */
export const routes = inboxRoutes({
  inbox,
  conn: () => conn(db),
  me: async req => { const user = await consoleUser(req, false); return user instanceof Response ? null : user.id; },
  guard: isSameOrigin,
});
