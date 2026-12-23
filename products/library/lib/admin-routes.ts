// The routes Foxden Admin and the rail call on Library (`chassisAdminRoutes` in `@codefox/shared/http/admin-routes`):
// the suite door (/api/suite/call), the /api/admin/* addresses it replaces, and /api/suite-links. Each route file re-exports its handler.
import { chassisAdminRoutes } from "@codefox/shared/http/admin-routes.ts";
import { accessCursor, accessFeedConfigured, enforcementMode } from "@/lib/access/feed";
import { currentUser } from "@/lib/auth/cookies";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { connOf, inboxOn } from "@/lib/notifications/inbox";
import { accountFace } from "@/lib/settings/workspace";
import { UPDATER } from "@/lib/updater";
import { waitingToday } from "@/lib/waiting/today";
import { readActivity } from "@/lib/admin-activity";
import { receiveMemberInvitation } from "@/lib/auth/members";
import { readOutsideShares, stopOutsideShare } from "@/lib/shares/outside-shares";
import { peers } from "@/lib/suite-door";

export const adminRoutes = chassisAdminRoutes("library", {
  secret: () => (accessFeedConfigured() ? env().CODEFOX_AUTH_FEED_SECRET : null),
  updater: UPDATER,
  inbox: () => {
    const db = getDb();
    return { inbox: inboxOn(db), conn: () => connOf(db) };
  },
  today: waitingToday,
  mirror: () => ({
    cursor: accessCursor,
    enforcement: enforcementMode,
    users: () => getDb().select({ id: users.id, role: users.role }).from(users),
    peopleManagedBy: env().PEOPLE_MANAGED_BY,
    env: process.env,
    feedSecret: process.env.CODEFOX_AUTH_FEED_SECRET,
  }),
  activity: readActivity,
  members: (invitation) => receiveMemberInvitation(getDb(), invitation),
  outsideShares: { read: (limit) => readOutsideShares(getDb(), limit), stop: (stop) => stopOutsideShare(getDb(), stop) },
  peers,
  viewer: () => currentUser(),
  face: (user) => accountFace({ email: user.email, name: user.name }),
});
