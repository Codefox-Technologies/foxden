// The routes Foxden Admin and the rail call on Pampas (`chassisAdminRoutes` in `@codefox/shared/http/admin-routes`):
// the suite door (/api/suite/call), the /api/admin/* addresses it replaces, and /api/suite-links. Each route file re-exports its handler.
import { chassisAdminRoutes } from "@codefox/shared/http/admin-routes.ts";
import { accessCursor, accessFeedConfigured, enforcementMode } from "@/lib/access/feed";
import { currentUser } from "@/lib/auth/cookies";
import { env, peopleManagedBy } from "@/lib/config/env";
import { accountFace } from "@/lib/config/org";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { inbox, inboxConn } from "@/lib/notifications/service";
import { PAMPAS_UPDATER } from "@/lib/updater";
import { isRole } from "@codefox/shared/access";
import { readActivity } from "@/lib/admin-activity";
import { receiveMemberInvitation } from "@/lib/auth/members";
import { readOutsideShares, stopOutsideShare } from "@/lib/forms/outside-shares";
import { peers } from "@/lib/suite-door";

export const adminRoutes = chassisAdminRoutes("pampas", {
  secret: () => (accessFeedConfigured() ? env().CODEFOX_AUTH_FEED_SECRET : null),
  updater: PAMPAS_UPDATER,
  inbox: () => ({ inbox, conn: () => inboxConn() }),
  mirror: () => ({
    cursor: accessCursor,
    enforcement: enforcementMode,
    users: () => db.select({ id: users.id, role: users.role }).from(users),
    peopleManagedBy: peopleManagedBy(),
    env: process.env,
    feedSecret: process.env.CODEFOX_AUTH_FEED_SECRET,
  }),
  activity: readActivity,
  members: async ({ email, role, kind, name }) =>
    isRole(role) ? receiveMemberInvitation(db, { email, kind, name }) : { error: "bad_body" },
  outsideShares: { read: readOutsideShares, stop: stopOutsideShare },
  peers,
  viewer: () => currentUser(),
  face: (user) => accountFace({ email: user.email, name: user.name }),
});
