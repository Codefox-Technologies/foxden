import type { ActivityRead } from "@codefox/shared/contracts/activity.ts";
import { activityAnswer, activityWindow } from "@codefox/shared/contracts/activity-read.ts";
import { db } from "@/db/client";
import { auditEvents } from "@/db/schema";

/**
 * An entry is who, what, to what and when: `before` and `after` are never selected, so what a record said
 * stays here.
 */
export async function readActivity(after: string | null, limit: number): Promise<ActivityRead> {
  const window = activityWindow(auditEvents.createdAt, auditEvents.id, after);
  const rows = await db
    .select({ id: auditEvents.id, at: auditEvents.createdAt, key: window.key, action: auditEvents.action, user: auditEvents.actorUserId, partner: auditEvents.actorPartnerUserId, subjectType: auditEvents.entityType, subjectId: auditEvents.entityId })
    .from(auditEvents)
    .where(window.where)
    .orderBy(...window.orderBy)
    .limit(limit);
  // A portal partner is not a member of the workspace; a row with neither actor is the product's own act.
  return activityAnswer(rows.map((row) => ({ ...row, actorKind: row.user ? "person" : row.partner ? "outsider" : "system", actorRef: row.user ?? row.partner })));
}
