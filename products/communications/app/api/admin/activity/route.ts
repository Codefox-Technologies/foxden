import { answerActivity } from "@codefox/shared/contracts/activity.ts";
import { activityAnswer, activityWindow } from "@codefox/shared/contracts/activity-read.ts";
import { getDatabase } from "@/lib/db/client";
import { auditEvents } from "@/lib/db/schema";

/**
 * Culpeo's audit events, read by Codefox Admin a page at a time for its one Activity log
 * (`@codefox/shared/contracts/activity.ts`). Not on any Culpeo request's path. `details` is never selected: a
 * conversation's words stay here.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  return answerActivity(request, {
    app: "communications",
    // The secret alone authenticates the read, as it does the mirror.
    secret: process.env.CODEFOX_AUTH_FEED_SECRET,
    read: async (after, limit) => {
      const window = activityWindow(auditEvents.createdAt, auditEvents.id, after, "uuid");
      const rows = await getDatabase()
        .select({ id: auditEvents.id, at: auditEvents.createdAt, key: window.key, action: auditEvents.action, user: auditEvents.actorUserId, conversation: auditEvents.conversationId, inbox: auditEvents.inboxId })
        .from(auditEvents)
        .where(window.where)
        .orderBy(...window.orderBy)
        .limit(limit);
      // No staff actor means the agent or the product itself acted (a reply, a handoff, a broken connection).
      return activityAnswer(rows.map((row) => ({
        ...row,
        actorKind: row.user ? "person" : "system",
        actorRef: row.user,
        subjectType: row.conversation ? "conversation" : row.inbox ? "inbox" : null,
        subjectId: row.conversation ?? row.inbox,
      })));
    },
  });
}
