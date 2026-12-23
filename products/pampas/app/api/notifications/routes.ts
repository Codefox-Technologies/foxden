import { inboxRoutes } from "@codefox/shared/notifications/inbox-http.ts";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { inbox, inboxConn } from "@/lib/notifications/service";

/** Session-scoped: no user id is ever taken from the caller. */
export const routes = inboxRoutes({
  inbox,
  conn: () => inboxConn(),
  me: async () => {
    const user = await requireApiUser();
    return user instanceof Response ? null : user.id;
  },
  guard: isSameOrigin,
});
