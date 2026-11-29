import { asc, gt, sql } from "drizzle-orm";
import { answerActivity } from "@codefox/shared/contracts/activity.ts";
import { activityAnswer } from "@codefox/shared/contracts/activity-read.ts";
import { decodeCursor } from "@codefox/shared/list/cursor.ts";
import { accessFeedConfigured } from "@/lib/access/feed";
import { activityKey } from "@/lib/admin/access-log";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { accessLog } from "@/lib/db/schema";

/**
 * Cape's access log (who read or changed what), read by Codefox Admin a page at a time for its one Activity log
 * (`@codefox/shared/contracts/activity.ts`). Not on any Cape request's path. `ip`, `user_agent` and `detail` are
 * never selected.
 *
 * The log is append-only on a serial id, so the position is the id alone: the next page is the rows above it, read
 * straight off the primary key however long the log grows.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  return answerActivity(request, {
    app: "cape",
    secret: accessFeedConfigured() ? env().CODEFOX_AUTH_FEED_SECRET : null,
    read: async (after, limit) => {
      const position = decodeCursor(after);
      const from = position && position !== "invalid" && /^\d+$/.test(position.id) ? BigInt(position.id) : null;
      const rows = await db
        .select({
          id: accessLog.id,
          at: accessLog.at,
          key: sql<string>`to_char(${accessLog.at} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
          action: accessLog.action,
          user: accessLog.userId,
          app: accessLog.app,
          subjectId: accessLog.subject,
        })
        .from(accessLog)
        .where(from === null ? undefined : gt(accessLog.id, from))
        .orderBy(asc(accessLog.id))
        .limit(limit);
      // No user means another product acted (Fennec playing a recording, Admin setting a role): named by `app`.
      // The action goes as its words' key (`activityKey`), so Admin reads "Do not call number added", not
      // "Admin suppression add".
      return activityAnswer(rows.map((row) => ({ ...row, action: activityKey(row.action), actorKind: row.user ? "person" : "system", actorRef: row.user ?? row.app })));
    },
  });
}
