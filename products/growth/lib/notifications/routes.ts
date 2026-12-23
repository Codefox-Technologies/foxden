import { inboxRoutes } from "@codefox/shared/notifications/inbox-http.ts";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { requireApiUser } from "@/lib/auth/require";
import { inbox, inboxConn } from "./service";

/** Over this session's person, so no user id is ever taken from a caller. Writes are same origin only. */
export const routes = inboxRoutes({
  inbox,
  conn: () => inboxConn(),
  me: async () => {
    const user = await requireApiUser();
    return user instanceof Response ? null : user.id;
  },
  guard: isSameOrigin,
});
