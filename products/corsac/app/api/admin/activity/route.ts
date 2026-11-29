import { answerActivity } from "@codefox/shared/contracts/activity.ts";
import { activityAnswer, activityWindow } from "@codefox/shared/contracts/activity-read.ts";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { adminEvents } from "@/lib/db/schema";

/**
 * Corsac's admin acts (`admin_events`: a document deleted, archived or transferred, a key minted for an agent),
 * read by Codefox Admin a page at a time for its one Activity log (`@codefox/shared/contracts/activity.ts`). Not on
 * any Corsac request's path. The evidence chain (`audit_events`) is one document's signing and stays with its
 * document; `detail` is never selected.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  return answerActivity(request, {
    app: "corsac",
    secret: env().CODEFOX_AUTH_ORIGIN ? env().CODEFOX_AUTH_FEED_SECRET : null,
    read: async (after, limit) => {
      const window = activityWindow(adminEvents.createdAt, adminEvents.id, after);
      const rows = await db
        .select({ id: adminEvents.id, at: adminEvents.createdAt, key: window.key, action: adminEvents.action, user: adminEvents.actorUserId, subjectId: adminEvents.subjectId })
        .from(adminEvents)
        .where(window.where)
        .orderBy(...window.orderBy)
        .limit(limit);
      // No actor means Codefox Admin did it (a role it set, an agent it provisioned). The action's noun is the
      // subject's kind: `document.archived` is about a document.
      return activityAnswer(rows.map((row) => ({ ...row, actorKind: row.user ? "person" : "system", actorRef: row.user, subjectType: row.action.split(".")[0] })));
    },
  });
}
