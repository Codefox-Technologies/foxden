import { sql } from "drizzle-orm";
import { one, type Tx } from "@/lib/db/tx";
import type { Id } from "@/lib/core/types";
import { NOTICE_CHANNEL } from "@/lib/live/dispatcher";
import { enqueueJob } from "@/lib/jobs/service";
import { pushConfigured } from "./config";

/** A burst of activity on one record is one push per this long. */
export const COALESCE_MS = 5 * 60_000;

/**
 * In the inbox writer's transaction, so the push job exists iff the entry committed. One job per person,
 * record and five-minute slot: more entries in the slot are picked up by the follow-up check
 * (lib/push/send.ts).
 * With or without push, it also wakes the recipient's open pages (lib/live/hub.ts `notice`), once this commits.
 */
export async function queuePush(tx: Tx, recipientId: Id, about: Id | { boardId: Id }, now = new Date()): Promise<void> {
  await tx.execute(sql`SELECT pg_notify(${NOTICE_CHANNEL}, ${JSON.stringify({ to: recipientId, about })})`);
  if (!pushConfigured()) return;
  if (!(await one(tx, sql`SELECT 1 AS x FROM push_subscription WHERE principal_id = ${recipientId} LIMIT 1`))) return;
  if (typeof about !== "string") return void await enqueueJob(tx, "push.send", { principalId: recipientId, ...about });
  const recordId = about;
  const slot = Math.floor(now.getTime() / COALESCE_MS);
  await enqueueJob(tx, "push.send", { principalId: recipientId, recordId }, { idempotencyKey: `push.send:${recipientId}:${recordId}:${slot}` });
}
