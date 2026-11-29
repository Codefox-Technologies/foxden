import { answerActivity } from "@codefox/shared/contracts/activity.ts";
import { activityAnswer, activityWindow } from "@codefox/shared/contracts/activity-read.ts";
import { accessFeedConfigured } from "@/lib/access/feed";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { audit } from "@/lib/db/schema";

/**
 * Library's audit (purges, releases, permission changes), read by Foxden Admin a page at a time for its one
 * Activity log (`@codefox/shared/contracts/activity.ts`). Not on any Library request's path. `reason` and `detail`
 * are never selected.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  return answerActivity(request, {
    app: "library",
    secret: accessFeedConfigured() ? env().CODEFOX_AUTH_FEED_SECRET : null,
    read: async (after, limit) => {
      const window = activityWindow(audit.createdAt, audit.id, after);
      const rows = await getDb()
        .select({ id: audit.id, at: audit.createdAt, key: window.key, action: audit.action, actorRef: audit.actorId, subjectType: audit.subjectKind, subjectId: audit.subjectId })
        .from(audit)
        .where(window.where)
        .orderBy(...window.orderBy)
        .limit(limit);
      return activityAnswer(rows.map((row) => ({ ...row, actorKind: row.actorRef ? "person" : "system" })));
    },
  });
}
