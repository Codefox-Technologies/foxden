import { and, desc, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { engineLeases } from "@/lib/db/schema/executor";
import { parseInstanceIdentity } from "@/lib/worker/instance";

export const ENGINE_LEASE_MS = 10_000;
export interface EngineLease { leaderEpoch: number; instanceIdentity: string }

/** GEN-1: grants serialize on the same lock as the frozen lifecycle trigger. */
export async function acquireEngineLease(instanceIdentity: string): Promise<EngineLease> {
  parseInstanceIdentity(instanceIdentity);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock('public.engine_leases'::regclass::bigint)`);
    const [last] = await tx.select().from(engineLeases).orderBy(desc(engineLeases.epoch)).limit(1).for("update");
    if (last?.state === "active") {
      if (last.instanceIdentity === instanceIdentity) return { leaderEpoch: last.epoch, instanceIdentity };
      const expired = await tx.execute(sql`SELECT 1 FROM engine_leases WHERE epoch = ${last.epoch}
        AND heartbeat_at + ${ENGINE_LEASE_MS} * interval '1 millisecond' < clock_timestamp()`);
      if (!expired.length) throw new Error("engine_lease_held");
      await tx.update(engineLeases).set({ state: "stopped", stoppedAt: sql`clock_timestamp()` }).where(eq(engineLeases.epoch, last.epoch));
    }
    // The executor's sequence is deliberately never read here (GEN-1 / EX-5).
    const leaderEpoch = (last?.epoch ?? 0) + 1;
    await tx.insert(engineLeases).values({ epoch: leaderEpoch, instanceIdentity, heartbeatAt: sql`clock_timestamp()` });
    return { leaderEpoch, instanceIdentity };
  });
}

export async function lockEngineLease(tx: Tx, owner: EngineLease): Promise<void> {
  const [row] = await tx.select().from(engineLeases).where(eq(engineLeases.epoch, owner.leaderEpoch)).for("update");
  if (!row || row.state !== "active" || row.instanceIdentity !== owner.instanceIdentity) throw new Error("engine_lease_lost");
  await assertEngineLease(tx, owner);
}

/** Recheck after the decision's work, with wall time AFTER every lock wait. */
export async function assertEngineLease(tx: Tx, owner: EngineLease): Promise<void> {
  const rows = await tx.execute(sql`SELECT 1 FROM engine_leases WHERE epoch = ${owner.leaderEpoch}
    AND instance_identity = ${owner.instanceIdentity} AND state = 'active'
    AND heartbeat_at + ${ENGINE_LEASE_MS} * interval '1 millisecond' > clock_timestamp()`);
  if (!rows.length) throw new Error("engine_lease_lost");
}

export async function heartbeatEngine(owner: EngineLease): Promise<void> {
  await db.transaction(async (tx) => {
    await lockEngineLease(tx, owner);
    await tx.update(engineLeases).set({ heartbeatAt: sql`clock_timestamp()` }).where(eq(engineLeases.epoch, owner.leaderEpoch));
  });
}

export async function stopEngine(owner: EngineLease): Promise<void> {
  await db.update(engineLeases).set({ state: "stopped", stoppedAt: sql`clock_timestamp()` })
    .where(and(eq(engineLeases.epoch, owner.leaderEpoch), eq(engineLeases.instanceIdentity, owner.instanceIdentity), eq(engineLeases.state, "active")));
}
