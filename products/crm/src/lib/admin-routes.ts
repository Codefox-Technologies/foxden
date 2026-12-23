import { sharedCount } from "@codefox/shared/contracts/month.ts";
import { STEP_FACTS } from "@codefox/shared/contracts/config-state.ts";
import { chassisAdminRoutes } from "@codefox/shared/http/admin-routes.ts";
import { env, features, peopleManagedBy } from "@/config/env";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import { getCurrentUser } from "@/lib/session";
import { FENNEC_UPDATER } from "@/lib/updater";
import { accessCursor, enforcementMode } from "@/modules/access/feed";
import { accountFace } from "@/modules/access/workspace-profile";
import { peerAnswers, sharedSecret } from "@/modules/integrations/suite-door";
import { connOf, inboxOf } from "@/modules/notifications/inbox";
import { dealsMonth } from "@/modules/reporting/month";
import { getSettings } from "@/modules/settings/registry";
import { tasksToday, tickTask } from "@/modules/tasks/today";
import { readActivity } from "@/lib/admin-activity";
import { handOver, holdingsOf } from "@/modules/access/hand-over";
import { membershipFromGrant } from "@/modules/access/people-from-admin";
import { receiveMemberInvitation } from "@/modules/auth/members";
import { readDoNotContact } from "@/modules/contacts/do-not-contact";
import { readOutsideShares, stopOutsideShare } from "@/modules/partners/outside-shares";

const month = sharedCount((spans) => dealsMonth(db, spans));

export const adminRoutes = chassisAdminRoutes("fennec", {
  secret: () => (features.accessFeed() ? env().CODEFOX_AUTH_FEED_SECRET : null),
  updater: FENNEC_UPDATER,
  inbox: () => ({ inbox: inboxOf(db), conn: () => connOf(db) }),
  today: (ask) => tasksToday(db, ask),
  todayDone: (tick) => tickTask(db, tick),
  mirror: () => ({
    cursor: accessCursor,
    enforcement: enforcementMode,
    users: () => db.select({ id: users.id, role: users.role, seesTeam: users.seesTeam }).from(users),
    // A member who sees the team is the console's `manager`.
    roleFor: (user: { role: string; seesTeam: boolean }) => (user.role === "member" && user.seesTeam ? "manager" : user.role),
    peopleManagedBy: peopleManagedBy(),
    env: process.env,
    feedSecret: process.env.CODEFOX_AUTH_FEED_SECRET,
    month,
    extraLinks: async () => [{ id: STEP_FACTS.fennecPaperTemplates, ready: (await getSettings(db)).paperTemplates.length > 0 }],
  }),
  activity: readActivity,
  members: async ({ email, role, name, kind }) => {
    // Admin's `manager` is a member who sees the team; a word Fennec has no meaning for is refused.
    const granted = membershipFromGrant(role);
    if (!granted) return { error: "bad_body" };
    return receiveMemberInvitation(db, { email, role: granted.role, seesTeam: granted.seesTeam, name, kind });
  },
  handOver: { holdings: (person) => holdingsOf(db, person), handOver: (input) => handOver(db, input) },
  outsideShares: { read: (limit) => readOutsideShares(db, limit), stop: (stop) => stopOutsideShare(db, stop) },
  doNotContact: (limit) => readDoNotContact(db, limit),
  peers: { secretOf: sharedSecret, answers: peerAnswers },
  viewer: () => getCurrentUser(),
  face: (user) => accountFace({ email: user.email, name: user.name }),
});
