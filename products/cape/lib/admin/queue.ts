import { and, eq } from "drizzle-orm";
import { z } from "zod/v3";
import { db, type DbOrTx as DbTx } from "@/lib/db/client";
import { queues } from "@/lib/db/schema/hold-transfer";
import { clients, tenants } from "@/lib/db/schema/scope";
import { ensureDefaultQueue } from "@/lib/engine/queues";
import { VOICEMAIL_LENGTH_LIMITS, WRAPUP_LIMITS } from "@/lib/engine/tenant-limits";
import { logAccess, type AccessAction } from "./access-log";
import { revalidateOpenAi } from "@/lib/ai/facts";
import { lockAiPolicy } from "@/lib/ai/policy";

/**
 * The queue (`00` §5 M1: "one queue's settings"; `02` §4.7 Limits). M1 has
 * one client per tenant and one default queue per client, so "the queue" is
 * the tenant's default queue; with more than one it is ambiguous, and this
 * refuses to guess. Its max wait (`02` K8 / MW-1, 30–600 s, default 120) is
 * what the engine gives every visit it opens to the queue (`openQueueVisit`).
 * So are its service-level threshold T (5–600 s, default 20 — founder D5) and
 * short abandon S (0–60 s, default 5; `02` §4.7 Service): stamped on each visit
 * when it opens (CV-2), so a change applies to new visits only and a report
 * spanning it says "mixed definitions".
 *
 * Three of the tenant's own settings — every queue's — are shown and edited here too, each change logged as its own
 * action with what it was:
 *  - the missed-offer limit (`tenants.missed_offer_limit`, 0037 MS-4: 1–5, default 2): how many offers in a row an
 *    agent may let ring out before she is set Away (missed calls) — `admin.missed_offer_limit.update`;
 *  - the voicemail length (`tenants.voicemail_max_seconds`, 0080: 30–600 s, default 120): the longest message a caller
 *    can leave, stamped into each voicemail plan when it is built — `admin.voicemail_limit.update`;
 *  - the wrap-up window (`tenants.wrapup_seconds`, 0080: 30–1800 s, default 300): how long after a call an agent stays
 *    in wrap-up unless she records it sooner (`lib/engine/tenant-limits.ts`) — `admin.wrapup_limit.update`.
 */
export interface AdminQueue { id: string; name: string; maxWaitSeconds: number; slThresholdSeconds: number; shortAbandonSeconds: number; aiEnabled: boolean;
  missedOfferLimit: number; voicemailMaxSeconds: number; wrapupSeconds: number }
type TenantSettings = Pick<AdminQueue, "missedOfferLimit" | "voicemailMaxSeconds" | "wrapupSeconds">;
const TENANT_DEFAULTS: TenantSettings = { missedOfferLimit: 2, voicemailMaxSeconds: VOICEMAIL_LENGTH_LIMITS.default, wrapupSeconds: WRAPUP_LIMITS.default };
const TENANT_ACTIONS: Record<keyof TenantSettings, AccessAction> = { missedOfferLimit: "admin.missed_offer_limit.update",
  voicemailMaxSeconds: "admin.voicemail_limit.update", wrapupSeconds: "admin.wrapup_limit.update" };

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
    // A client created after 0012 gets its default queue lazily; so can the admin page.
    const owned = await tx.select({ id: clients.id }).from(clients).where(eq(clients.tenantId, tenantId)).limit(2);
    if (owned.length !== 1) return "ambiguous" as const;
    const id = await ensureDefaultQueue(tx, tenantId, owned[0].id);
    const [row] = await tx.select().from(queues).where(eq(queues.id, id));
    return shape(row, await tenantSettings(tx, tenantId));
  });
}

export const queuePatch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  maxWaitSeconds: z.number().int().min(30).max(600).optional(),
  slThresholdSeconds: z.number().int().min(5).max(600).optional(),
  shortAbandonSeconds: z.number().int().min(0).max(60).optional(),
  // 0040 (plan 05 A1): calls that visit this queue may go to AI, when the tenant's AI policy is on.
  aiEnabled: z.boolean().optional(),
  // 0037 MS-4: missed offers in a row before an agent is set Away (the tenant's, 1–5).
  missedOfferLimit: z.number().int().min(1).max(5).optional(),
  // 0080: the tenant's longest voicemail and wrap-up window, in seconds.
  voicemailMaxSeconds: z.number().int().min(VOICEMAIL_LENGTH_LIMITS.min).max(VOICEMAIL_LENGTH_LIMITS.max).optional(),
  wrapupSeconds: z.number().int().min(WRAPUP_LIMITS.min).max(WRAPUP_LIMITS.max).optional(),
}).strict();

export async function patchQueue(actor: { userId: string; req: Request }, queueId: string, patch: z.infer<typeof queuePatch>, tenantId: string): Promise<AdminQueue> {
  return db.transaction(async tx => {
    const { missedOfferLimit, voicemailMaxSeconds, wrapupSeconds, ...queuePart } = patch;
    const asked: Partial<TenantSettings> = { missedOfferLimit, voicemailMaxSeconds, wrapupSeconds };
    const changed = (Object.keys(asked) as (keyof TenantSettings)[]).filter(k => asked[k] !== undefined);
    if (changed.length) {
      const before = await tenantSettings(tx, tenantId, true);
      for (const key of changed.filter(k => before[k] !== asked[k])) {
        await tx.update(tenants).set({ [key]: asked[key] }).where(eq(tenants.id, tenantId));
        await logAccess(tx, { userId: actor.userId, action: TENANT_ACTIONS[key], subject: `tenant:${tenantId}`, req: actor.req,
          detail: { before: before[key], after: asked[key] } });
      }
    }
    if (!Object.keys(queuePart).length) {
      const [row] = await tx.select().from(queues).where(eq(queues.id, queueId));
      return shape(row, await tenantSettings(tx, tenantId));
    }
    const [updated] = await tx.update(queues).set({ ...(queuePart.name !== undefined ? { name: queuePart.name } : {}),
      ...(queuePart.maxWaitSeconds !== undefined ? { maxWaitSeconds: queuePart.maxWaitSeconds } : {}),
      ...(queuePart.slThresholdSeconds !== undefined ? { slThresholdSeconds: queuePart.slThresholdSeconds } : {}),
      ...(queuePart.shortAbandonSeconds !== undefined ? { shortAbandonSeconds: queuePart.shortAbandonSeconds } : {}),
      ...(queuePart.aiEnabled !== undefined ? { aiEnabled: queuePart.aiEnabled } : {}) }).where(eq(queues.id, queueId)).returning();
    // Review 7b C1: switching the queue's AI off stops, in this transaction, its calls still waiting for AI.
    if (queuePart.aiEnabled === false) { await lockAiPolicy(tx, updated.tenantId); await revalidateOpenAi(tx, updated.tenantId); }
    await logAccess(tx, { userId: actor.userId, action: "admin.queue.update", subject: `queue:${queueId}`, req: actor.req, detail: { ...queuePart } });
    return shape(updated, await tenantSettings(tx, tenantId));
  });
}
