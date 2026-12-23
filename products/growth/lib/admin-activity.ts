import { and, eq } from "drizzle-orm";
import type { ActivityRead } from "@codefox/shared/contracts/activity.ts";
import { activityAnswer, activityWindow } from "@codefox/shared/contracts/activity-read.ts";
import { getDb } from "@/lib/db/client";
import { auditEvents, users } from "@/lib/db/schema";

/** Never on a Growth request's path. `meta` is never selected: an entry is ids and an action key. */
export async function readActivity(after: string | null, limit: number): Promise<ActivityRead> {
  const window = activityWindow(auditEvents.at, auditEvents.id, after);
  const rows = await getDb()
    .select({ id: auditEvents.id, at: auditEvents.at, key: window.key, action: auditEvents.action, actorType: auditEvents.actorType, actorRef: auditEvents.actorId, subjectType: auditEvents.targetType, subjectId: auditEvents.targetId, userKind: users.kind })
    .from(auditEvents)
    .leftJoin(users, and(eq(auditEvents.actorType, "user"), eq(users.id, auditEvents.actorId)))
    .where(window.where)
    .orderBy(...window.orderBy)
    .limit(limit);
  return activityAnswer(rows.map(({ userKind, ...row }) => ({ ...row, actorKind: row.actorType === "system" ? "system" : (userKind ?? "person") })));
}
