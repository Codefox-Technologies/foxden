// The routes Codefox Admin and the rail call on Culpeo (`chassisAdminRoutes` in `@codefox/shared/http/admin-routes`):
// the suite door (/api/suite/call), the /api/admin/* addresses it replaces, and /api/suite-links. Each route file re-exports its handler.
import { sql } from "drizzle-orm";
import { STEP_FACTS } from "@codefox/shared/contracts/config-state.ts";
import { chassisAdminRoutes } from "@codefox/shared/http/admin-routes";
import { accessCursor, accessFeedConfigured, enforcementMode } from "@/lib/access/feed";
import { centralStaffGovernance } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { conversationsMonth } from "@/lib/domain/month";
import { conn, inbox } from "@/lib/domain/notifications";
import { repliesToday } from "@/lib/domain/today";
import { requireStaff } from "@/lib/http/auth";
import { accountFace } from "@/lib/org";
import { sharedCount } from "@codefox/shared/contracts/month.ts";
import { UPDATER } from "@/lib/updater";
import { isRole } from "@codefox/shared/access";
import { readActivity } from "@/lib/admin-activity";
import { receiveMemberInvitation } from "@/lib/auth/invite";
import { holdingsOf } from "@/lib/domain/hand-over";
import { peers } from "@/lib/suite-door";

const month = sharedCount((spans) => conversationsMonth(getDatabase(), spans));

export const adminRoutes = chassisAdminRoutes("communications", {
  // The secret alone authenticates Admin's calls; the pairing (origin too) is what makes a reader worth reporting.
  secret: () => process.env.CODEFOX_AUTH_FEED_SECRET,
  updater: UPDATER,
  inbox: () => ({ inbox, conn: () => conn(getDatabase()) }),
  today: repliesToday,
  mirror: () => ({
    cursor: () => (accessFeedConfigured() ? accessCursor() : null),
    enforcement: () => (accessFeedConfigured() ? enforcementMode() : null),
    users: () => getDatabase().select({ id: users.id, role: users.role }).from(users),
    peopleManagedBy: centralStaffGovernance() ? "admin" : "culpeo",
    month,
    env: process.env,
    feedSecret: process.env.CODEFOX_AUTH_FEED_SECRET,
    extraLinks: async () => [{ id: STEP_FACTS.culpeoMailArrived, ready: (await getDatabase().execute(sql`select 1 from email_inbound limit 1`)).length > 0 }],
  }),
  activity: readActivity,
  members: async ({ email, role, kind, name }) =>
    isRole(role) ? receiveMemberInvitation(getDatabase(), { email, role, kind, name }) : { error: "bad_body" },
  without: (part) => part === "members" && !accessFeedConfigured(),
  handOver: {
    holdings: (person) => holdingsOf(getDatabase(), person),
    // Nothing is moved from Admin (see `holdingsOf`): the answer counts what stays.
    handOver: async ({ person }) => {
      const held = await holdingsOf(getDatabase(), person);
      return (held?.holdings ?? []).map((h) => ({ kind: h.kind, moved: 0, private: 0, left: h.count, reason: h.left }));
    },
  },
  peers,
  viewer: (request) => requireStaff(request, getDatabase()),
  face: (user) => accountFace({ email: user.email, name: user.name }),
});
