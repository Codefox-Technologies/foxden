import { sql } from "drizzle-orm";
import { sharedCount } from "@codefox/shared/contracts/month.ts";
import { chassisAdminRoutes } from "@codefox/shared/http/admin-routes.ts";
import { accessCursor, accessFeedConfigured, enforcementMode } from "@/lib/access/feed";
import { suiteActivity } from "@/lib/audit/read";
import { receiveMemberInvitation } from "@/lib/auth/invitations";
import { env } from "@/lib/config/env";
import { suiteInbox } from "@/lib/core/inbox/suite";
import { rows, withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { MaintenanceError } from "@/lib/ops/fence";
import { handOver, holdingsOf } from "@/lib/suite/hand-over";
import { workMonth } from "@/lib/suite/month";
import { readOutsideShares, stopOutsideShare } from "@/lib/suite/outside-shares";
import { tickWork, workToday } from "@/lib/suite/today";
import { UPDATER } from "@/lib/updater";
import { peers } from "@/lib/suite-door";

const month = sharedCount(() => workMonth());
const secret = () => (accessFeedConfigured() ? env().CODEFOX_AUTH_FEED_SECRET : null);
const refused = (error: string, status: number) => Response.json({ error }, { status, headers: { "cache-control": "no-store" } });

export const adminRoutes = chassisAdminRoutes("sechura", {
  secret,
  updater: UPDATER,
  inbox: () => suiteInbox,
  today: workToday,
  todayDone: tickWork,
  mirror: () => ({
    feedSecret: secret(),
    env: process.env,
    cursor: accessCursor,
    enforcement: enforcementMode,
    peopleManagedBy: env().PEOPLE_MANAGED_BY,
    month,
    // Include suspended staff. Portal contacts and the internal automation principal stay out.
    users: () => withReadSnapshot((tx) => rows<{ id: string; role: string }>(tx, sql`
      SELECT id, CASE kind WHEN 'guest' THEN 'guest' WHEN 'agent' THEN 'member' ELSE role END AS role
      FROM principal WHERE kind IN ('member', 'guest', 'agent') ORDER BY created_at`)),
  }),
  activity: suiteActivity,
  // A write, so it is admitted work under the maintenance fence: a fenced install answers 503 and Admin retries.
  members: async (invitation) => {
    try {
      return (await withCommandTx((tx) => receiveMemberInvitation(tx, invitation))) ?? refused("setup_required", 409);
    } catch (e) {
      if (e instanceof MaintenanceError) return refused(e.code, e.status);
      throw e;
    }
  },
  handOver: { holdings: holdingsOf, handOver },
  outsideShares: { read: readOutsideShares, stop: stopOutsideShare },
  peers,
});
