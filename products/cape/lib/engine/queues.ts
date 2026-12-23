import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { queues } from "@/lib/db/schema/hold-transfer";
import { newId } from "@/lib/ids";

/**
 * One default queue per client, made here in the first decision that needs it. Routing does not read it: every
 * available agent sees every waiting caller.
 */
const DEFAULT_QUEUE_NAME = "Main queue";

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

/** Of this client, never another client's. */
export async function queueOfClient(tx: Tx, queueId: string, clientId: string) {
  const [queue] = await tx.select().from(queues).where(and(eq(queues.id, queueId), eq(queues.clientId, clientId)));
  return queue ?? null;
}

export async function tenantQueues(tx: DbOrTx, tenantId: string) {
  return tx.select({ id: queues.id, name: queues.name }).from(queues).where(eq(queues.tenantId, tenantId)).orderBy(sql`${queues.isDefault} DESC`, queues.name);
}
