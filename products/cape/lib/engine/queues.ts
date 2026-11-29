import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { queues } from "@/lib/db/schema/hold-transfer";
import { newId } from "@/lib/ids";

/**
 * The one M1 queue per client (SQL 0012). M1 routing does not read it — every
 * available agent still sees every waiting caller — but a visit names the
 * queue it is in, and a transfer or a menu option names the queue it sends
 * the caller to. 0012 seeds one for every client that existed; a client
 * created afterwards gets its default here, in the first decision that needs it.
 */
export const DEFAULT_QUEUE_NAME = "Main queue";

export async function ensureDefaultQueue(tx: Tx, tenantId: string, clientId: string): Promise<string> {
  const [existing] = await tx.select({ id: queues.id }).from(queues).where(and(eq(queues.clientId, clientId), eq(queues.isDefault, true)));
  if (existing) return existing.id;
  const id = newId("que");
  const [inserted] = await tx.insert(queues).values({ id, tenantId, clientId, name: DEFAULT_QUEUE_NAME, isDefault: true })
    .onConflictDoNothing().returning({ id: queues.id });
  if (inserted) return inserted.id;
  const [raced] = await tx.select({ id: queues.id }).from(queues).where(and(eq(queues.clientId, clientId), eq(queues.isDefault, true)));
  return raced.id;
}

/** A queue of this client, or null (TX-13: never another client's). */
export async function queueOfClient(tx: Tx, queueId: string, clientId: string) {
  const [queue] = await tx.select().from(queues).where(and(eq(queues.id, queueId), eq(queues.clientId, clientId)));
  return queue ?? null;
}

/** The read path's list: the tenant's queues, by name. */
export async function tenantQueues(tx: DbOrTx, tenantId: string) {
  return tx.select({ id: queues.id, name: queues.name }).from(queues).where(eq(queues.tenantId, tenantId)).orderBy(sql`${queues.isDefault} DESC`, queues.name);
}
