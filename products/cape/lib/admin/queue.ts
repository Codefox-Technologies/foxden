import { and, eq } from "drizzle-orm";
import { z } from "zod/v3";
import { db, type DbOrTx as DbTx } from "@/lib/db/client";
import { queues } from "@/lib/db/schema/hold-transfer";
import { clients, tenants } from "@/lib/db/schema/scope";
import { ensureDefaultQueue } from "@/lib/engine/queues";
import { VOICEMAIL_LENGTH_LIMITS, WRAPUP_LIMITS } from "@/lib/engine/tenant-limits";
import { logAccess } from "./access-log";
import { revalidateOpenAi } from "@/lib/ai/facts";
import { lockAiPolicy } from "@/lib/ai/policy";

/**
 * With more than one queue it is ambiguous, and this refuses to guess. The max wait and thresholds are stamped on
 * each visit when it opens, so a change applies to new visits only.
 */
export interface AdminQueue { id: string; name: string; maxWaitSeconds: number; slThresholdSeconds: number; shortAbandonSeconds: number; aiEnabled: boolean;
  missedOfferLimit: number; voicemailMaxSeconds: number; wrapupSeconds: number }
type TenantSettings = Pick<AdminQueue, "missedOfferLimit" | "voicemailMaxSeconds" | "wrapupSeconds">;
const TENANT_DEFAULTS: TenantSettings = { missedOfferLimit: 2, voicemailMaxSeconds: VOICEMAIL_LENGTH_LIMITS.default, wrapupSeconds: WRAPUP_LIMITS.default };
const shape = (q: typeof queues.$inferSelect, t: TenantSettings): AdminQueue => ({ id: q.id, name: q.name, maxWaitSeconds: q.maxWaitSeconds,
  slThresholdSeconds: q.slThresholdSeconds, shortAbandonSeconds: q.shortAbandonSeconds, aiEnabled: q.aiEnabled, ...t });
async function tenantSettings(tx: DbTx, tenantId: string, lock = false): Promise<TenantSettings> {
  const read = tx.select({ missedOfferLimit: tenants.missedOfferLimit, voicemailMaxSeconds: tenants.voicemailMaxSeconds, wrapupSeconds: tenants.wrapupSeconds })
    .from(tenants).where(eq(tenants.id, tenantId));
  return (await (lock ? read.for("update") : read))[0] ?? TENANT_DEFAULTS;
}

export async function theQueue(tenantId: string): Promise<AdminQueue | "ambiguous"> {
  return db.transaction(async tx => {
    const defaults = await tx.select().from(queues).where(and(eq(queues.tenantId, tenantId), eq(queues.isDefault, true))).limit(2);
    if (defaults.length === 1) return shape(defaults[0], await tenantSettings(tx, tenantId));
    if (defaults.length > 1) return "ambiguous" as const;
    // A client may have no default queue yet: it is made lazily, here as in the engine.
    const owned = await tx.select({ id: clients.id }).from(clients).where(eq(clients.tenantId, tenantId)).limit(2);
    if (owned.length !== 1) return "ambiguous" as const;
    const id = await ensureDefaultQueue(tx, tenantId, owned[0].id);
    const [row] = await tx.select().from(queues).where(eq(queues.id, id));
    return shape(row, await tenantSettings(tx, tenantId));
  });
}

/** What a person or an assistant may still change: the rest keep the value they hold, and the engine keeps using it. */
export const queuePatch = z.object({
  maxWaitSeconds: z.number().int().min(30).max(600).optional(),
  // 0080: the tenant's wrap-up window, in seconds.
  wrapupSeconds: z.number().int().min(WRAPUP_LIMITS.min).max(WRAPUP_LIMITS.max).optional(),
  aiEnabled: z.boolean().optional(),
}).strict();

export async function patchQueue(actor: { userId: string; req: Request }, queueId: string, { wrapupSeconds, ...queuePart }: z.infer<typeof queuePatch>, tenantId: string): Promise<AdminQueue> {
  return db.transaction(async tx => {
    if (wrapupSeconds !== undefined) {
      const before = (await tenantSettings(tx, tenantId, true)).wrapupSeconds;
      if (before !== wrapupSeconds) {
        await tx.update(tenants).set({ wrapupSeconds }).where(eq(tenants.id, tenantId));
        await logAccess(tx, { userId: actor.userId, action: "admin.wrapup_limit.update", subject: `tenant:${tenantId}`, req: actor.req, detail: { before, after: wrapupSeconds } });
      }
    }
    if (!Object.values(queuePart).some(value => value !== undefined)) {
      const [row] = await tx.select().from(queues).where(eq(queues.id, queueId));
      return shape(row, await tenantSettings(tx, tenantId));
    }
    const [updated] = await tx.update(queues).set(queuePart).where(eq(queues.id, queueId)).returning();
    // Switching the queue's AI off stops, in this transaction, its calls still waiting for AI.
    if (queuePart.aiEnabled === false) { await lockAiPolicy(tx, updated.tenantId); await revalidateOpenAi(tx, updated.tenantId); }
    await logAccess(tx, { userId: actor.userId, action: "admin.queue.update", subject: `queue:${queueId}`, req: actor.req, detail: { ...queuePart } });
    return shape(updated, await tenantSettings(tx, tenantId));
  });
}
