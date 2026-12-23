import type { ActivityActorKind, ActivityRead } from "@codefox/shared/contracts/activity.ts";
import { activityAnswer, activityWindow } from "@codefox/shared/contracts/activity-read.ts";
import { db } from "@/lib/db/client";
import { and, eq } from "drizzle-orm";
import { auditEvents, users } from "@/lib/db/schema";

/**
 * Pampas' actor types, in the suite's words. An `mcp` row's id is the Pampas user the gateway spoke for
 * (`mcpActor`), so it is that user's kind, person or agent; with no such user left it stays a key.
 */
const ACTOR: Record<string, ActivityActorKind> = { user: "person", apiKey: "key", mcp: "key", respondent: "outsider", system: "system" };

/**
 * Pampas' audit log, read by Codefox Admin a page at a time for its one Activity log
 * (`@codefox/shared/contracts/activity.ts`). Not on any Pampas request's path. `meta` is never selected.
 */
export async function readActivity(after: string | null, limit: number): Promise<ActivityRead> {
  const window = activityWindow(auditEvents.at, auditEvents.id, after);
  const rows = await db
    .select({ id: auditEvents.id, at: auditEvents.at, key: window.key, action: auditEvents.action, actorType: auditEvents.actorType, actorRef: auditEvents.actorId, subjectType: auditEvents.targetType, subjectId: auditEvents.targetId, mcpUserKind: users.kind })
    .from(auditEvents)
    .leftJoin(users, and(eq(auditEvents.actorType, "mcp"), eq(users.id, auditEvents.actorId)))
    .where(window.where)
    .orderBy(...window.orderBy)
    .limit(limit);
  return activityAnswer(rows.map(({ mcpUserKind, ...row }) => ({ ...row, actorKind: mcpUserKind ?? ACTOR[row.actorType] ?? "system" })));
}
