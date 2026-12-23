import { chassisAdminRoutes } from "@codefox/shared/http/admin-routes.ts";
import { accessCursor, accessFeedConfigured, enforcementMode } from "@/lib/access/feed";
import { currentUser } from "@/lib/auth/cookies";
import { env, peopleManagedBy } from "@/lib/config/env";
import { setupFacts } from "@/lib/config/setup-facts";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { givenToday } from "@/lib/listening/today";
import { signUpsMonth } from "@/lib/forms/month";
import { inbox, inboxConn } from "@/lib/notifications/service";
import { outreachToday } from "@/lib/outbound/today";
import { accountFace } from "@/lib/settings/workspace";
import { sharedCount } from "@codefox/shared/contracts/month.ts";
import { GROWTH_UPDATER } from "@/lib/updater";
import { isRole } from "@codefox/shared/access";
import { readActivity } from "@/lib/admin-activity";
import { readDoNotContact } from "@/lib/audience/do-not-contact";
import { receiveMemberInvitation } from "@/lib/auth/members";
import { readOutsideShares, stopOutsideShare } from "@/lib/outward/outside-shares";
import { peers } from "@/lib/suite-door";

const month = sharedCount((spans) => signUpsMonth(getDb(), spans));

export const adminRoutes = chassisAdminRoutes("growth", {
  secret: () => (accessFeedConfigured() ? env().CODEFOX_AUTH_FEED_SECRET : null),
  updater: GROWTH_UPDATER,
  inbox: () => ({ inbox, conn: () => inboxConn() }),
  today: async (ask) => {
    const [byHand, given] = await Promise.all([outreachToday(ask), givenToday(ask)]);
    return { items: [...byHand.items, ...given.items], left: given.left };
  },
  mirror: () => ({
    cursor: accessCursor,
    enforcement: enforcementMode,
    users: () => getDb().select({ id: users.id, role: users.role }).from(users),
    peopleManagedBy: peopleManagedBy(),
    month,
    env: process.env,
    extraFacts: setupFacts,
    feedSecret: process.env.CODEFOX_AUTH_FEED_SECRET,
  }),
  activity: readActivity,
  members: async ({ email, role, kind, name }) =>
    isRole(role) ? receiveMemberInvitation(getDb(), { email, role, kind, name }) : { error: "bad_body" },
  outsideShares: { read: readOutsideShares, stop: stopOutsideShare },
  doNotContact: (limit) => readDoNotContact(getDb(), limit),
  peers,
  viewer: () => currentUser(),
  face: (user) => accountFace({ email: user.email, name: user.name }),
});
