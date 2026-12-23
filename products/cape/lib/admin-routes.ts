// The routes Foxden Admin and the rail call on Cape (`chassisAdminRoutes` in `@codefox/shared/http/admin-routes`):
// the suite door (/api/suite/call), the /api/admin/* addresses it replaces, and /api/suite-links. Each route file re-exports its handler.
import { chassisAdminRoutes } from "@codefox/shared/http/admin-routes.ts";
import { accessCursor, accessFeedConfigured, enforcementMode } from "@/lib/access/feed";
import { currentUser } from "@/lib/auth/cookies";
import { env } from "@/lib/config/env";
import { accountFace } from "@/lib/config/org";
import { envManagesTelnyx, readProviderRow } from "@/lib/config/provider";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { conn, inbox } from "@/lib/notifications/inbox";
import { UPDATER } from "@/lib/updater";
import { followUpsToday } from "@/lib/worklist/today";
import { callsReachFennec } from "@/lib/fennec/offer-contacts";
import { STEP_FACTS } from "@codefox/shared/contracts/config-state.ts";
import { readActivity } from "@/lib/admin-activity";
import { handOver, holdingsOf } from "@/lib/admin/hand-over";
import { receiveMemberInvitation } from "@/lib/auth/invite";
import { readDoNotContact } from "@/lib/outbound/do-not-contact";
import { peers } from "@/lib/suite-door";

/** A Telnyx account saved in Settings › Provider lives in the database, where the shared env check cannot see it. */
async function savedAccount(): Promise<Record<string, string>> {
  if (env().CAPE_VOICE_DRIVER !== "telnyx" || envManagesTelnyx(env())) return {};
  const row = await readProviderRow().catch(() => null);
  return row?.texmlAppId && row.connectionId ? { CAPE_PROVIDER_ACCOUNT: "saved" } : {};
}

export const adminRoutes = chassisAdminRoutes("cape", {
  secret: () => (accessFeedConfigured() ? env().CODEFOX_AUTH_FEED_SECRET : null),
  updater: UPDATER,
  inbox: () => ({ inbox, conn: () => conn(db) }),
  today: followUpsToday,
  mirror: async () => {
    const saved = await savedAccount();
    return {
      cursor: accessCursor,
      enforcement: enforcementMode,
      users: () => db.select({ id: users.id, role: users.role, teamLead: users.teamLead }).from(users),
      // A member who is a team lead is the console's `lead`, so the two can agree about them.
      roleFor: (user: { role: string; teamLead: boolean }) => (user.role === "member" && user.teamLead ? "lead" : user.role),
      peopleManagedBy: env().PEOPLE_MANAGED_BY,
      env: { ...process.env, ...saved, CAPE_VOICE_DRIVER: env().CAPE_VOICE_DRIVER },
      feedSecret: process.env.CODEFOX_AUTH_FEED_SECRET,
      extraLinks: async () => {
        const ready = await callsReachFennec();
        return ready === null ? [] : [{ id: STEP_FACTS.capeCallsToFennec, ready }];
      },
    };
  },
  activity: readActivity,
  members: ({ email, role, kind, name }) => receiveMemberInvitation(db, { email, role, kind, name }),
  handOver: { holdings: holdingsOf, handOver },
  doNotContact: readDoNotContact,
  peers,
  viewer: () => currentUser(),
  face: (user) => accountFace({ email: user.email, name: user.name }),
});
