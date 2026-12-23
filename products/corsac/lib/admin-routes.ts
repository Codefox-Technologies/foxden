import { chassisAdminRoutes } from "@codefox/shared/http/admin-routes.ts";
import { accessCursor, accessFeedConfigured, enforcementMode } from "@/lib/access/feed";
import { currentUser } from "@/lib/auth/cookies";
import { env } from "@/lib/config/env";
import { accountFace } from "@/lib/config/org";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { documentsMonth } from "@/lib/documents/month";
import { signaturesToday } from "@/lib/documents/today";
import { conn, inbox } from "@/lib/notifications/service";
import { libraryState } from "@/lib/storage";
import { sharedCount } from "@codefox/shared/contracts/month.ts";
import { CORSAC_UPDATER } from "@/lib/updater";
import { isRole } from "@codefox/shared/access";
import { handOver, holdingsOf } from "@/lib/access/hand-over";
import { readActivity } from "@/lib/admin-activity";
import { receiveMemberInvitation } from "@/lib/auth/invite";
import { readOutsideShares, stopOutsideShare } from "@/lib/documents/outside-shares";
import { playgroundOn } from "@/lib/playground";
import { peers } from "@/lib/suite-door";

const month = sharedCount(() => documentsMonth(db));

export const adminRoutes = chassisAdminRoutes("corsac", {
  secret: () => (env().CODEFOX_AUTH_ORIGIN ? env().CODEFOX_AUTH_FEED_SECRET : null),
  updater: CORSAC_UPDATER,
  inbox: () => ({ inbox, conn: () => conn(db) }),
  today: signaturesToday,
  mirror: () => ({
    cursor: accessCursor,
    enforcement: enforcementMode,
    users: () => db.select({ id: users.id, role: users.role }).from(users),
    peopleManagedBy: env().PEOPLE_MANAGED_BY,
    month,
    env: process.env,
    feedSecret: process.env.CODEFOX_AUTH_FEED_SECRET,
    // Admin's Products page says so on Corsac's row when Library does not answer.
    library: libraryState,
  }),
  activity: readActivity,
  // An agent is made here and answered `created`; a person is invited.
  members: async ({ email, role, kind, name, ownerAppUserId }) =>
    isRole(role) ? receiveMemberInvitation(db, { email, role, kind, name, ownerAppUserId }) : { error: "bad_body" },
  // The playground takes no invitation from anyone: its members arrive by signing in with Codefox.
  without: (part) => part === "members" && (!accessFeedConfigured() || playgroundOn()),
  handOver: { holdings: (person) => holdingsOf(db, person), handOver: (input) => handOver(db, input) },
  outsideShares: { read: (limit) => readOutsideShares(db, limit), stop: (stop) => stopOutsideShare(db, stop) },
  peers,
  viewer: () => currentUser(),
  face: (user) => accountFace({ email: user.email, name: user.name }),
});
