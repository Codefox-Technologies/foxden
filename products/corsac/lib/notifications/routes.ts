import { inboxRoutes } from "@codefox/shared/notifications/inbox-http.ts";
import { requireApiUser } from "@/lib/auth/require-api-user";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { db } from "@/lib/db/client";
import { conn, inbox } from "./service";

/**
 * The feed is one person's own notices, so no id is ever accepted from the caller. Kept out of service.ts
 * because the session guard imports next/headers.
 */
export const routes = inboxRoutes({
  inbox,
  conn: () => conn(db),
  me: async () => {
    const user = await requireApiUser();
    return user instanceof Response ? null : user.id;
  },
  guard: isSameOrigin,
});
