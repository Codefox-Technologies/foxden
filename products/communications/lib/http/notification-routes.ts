import { inboxRoutes } from "@codefox/shared/notifications/inbox-http";
import { requireSameOrigin } from "@/lib/auth/request";
import { getDatabase } from "@/lib/db/client";
import { conn, inbox } from "@/lib/domain/notifications";
import { requireStaff } from "./auth";

// Always the session's own notices: no route takes a user id.
export const notificationRoutes = inboxRoutes({
  inbox,
  conn: () => conn(getDatabase()),
  me: async (request) => {
    try {
      return (await requireStaff(request)).id;
    } catch {
      return null;
    }
  },
  guard: (request) => {
    try {
      requireSameOrigin(request);
      return true;
    } catch {
      return false;
    }
  },
});
