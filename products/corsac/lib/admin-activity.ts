import type { ActivityRead } from "@codefox/shared/contracts/activity.ts";
import { activityAnswer, activityWindow } from "@codefox/shared/contracts/activity-read.ts";
import { db } from "@/lib/db/client";
import { adminEvents } from "@/lib/db/schema";

/**
 * `detail` is never selected. The evidence chain (`audit_events`) is not part of this: it stays with its
 * document.
 */
export async function readActivity(after: string | null, limit: number): Promise<ActivityRead> {
  const window = activityWindow(adminEvents.createdAt, adminEvents.id, after);
  const rows = await db
    .select({ id: adminEvents.id, at: adminEvents.createdAt, key: window.key, action: adminEvents.action, user: adminEvents.actorUserId, subjectId: adminEvents.subjectId })
    .from(adminEvents)
    .where(window.where)
    .orderBy(...window.orderBy)
    .limit(limit);
  // No actor means Admin did it. The action's noun is the subject's kind.
  return activityAnswer(rows.map((row) => ({ ...row, actorKind: row.user ? "person" : "system", actorRef: row.user, subjectType: row.action.split(".")[0] })));
}
