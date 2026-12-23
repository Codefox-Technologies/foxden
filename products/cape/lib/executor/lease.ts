import { and, desc, eq, sql } from "drizzle-orm";
import { db, type Tx } from "@/lib/db/client";
import { commands, commandSubmissions, executorLeases } from "@/lib/db/schema/executor";
import { decide } from "@/lib/engine/decide";
import { ENGINE_LEASE_MS, type EngineLease } from "@/lib/engine/lease";
import type { SendBudgets } from "@/lib/driver/types";
import { parseInstanceIdentity, processInstanceTerminated } from "@/lib/worker/instance";

export const EXECUTOR_LEASE_MS = 10_000;
export interface ExecutorLease { executorEpoch: number; instanceIdentity: string; recoveryRequired: boolean }

export async function acquireExecutorLease(instanceIdentity: string, auditOwner: EngineLease,
  terminated: (identity: string, lastHeartbeat: Date) => Promise<boolean> = processInstanceTerminated,
): Promise<ExecutorLease> {
  parseInstanceIdentity(instanceIdentity);
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock('public.executor_leases'::regclass::bigint)`);
    const [last] = await tx.select().from(executorLeases).orderBy(desc(executorLeases.epoch)).limit(1).for("update");
    if (last && last.state !== "stopped") {
      // Quiet past every send it could have started: a frozen engine's session can end under it.
      if (!await terminated(last.instanceIdentity, last.heartbeatAt)) return { blocked: last.epoch } as const;
      const count = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM commands
        WHERE executor_epoch = ${last.epoch} AND state = 'submitted'`);
      // Nonzero in-flight is recorded, never a reason to reject proof 2.
      await tx.update(executorLeases).set({ state: "stopped", stopProof: "process-instance-terminated",
        inFlightAtProof: count[0].n, stoppedAt: sql`clock_timestamp()` }).where(eq(executorLeases.epoch, last.epoch));
    }
    if (last) {
      const changed = await tx.update(commands).set({ state: "uncertain" })
        .where(and(eq(commands.executorEpoch, last.epoch), eq(commands.state, "submitted"))).returning();
      for (const command of changed) await tx.update(commandSubmissions).set({ knowledgeState: "execution-unknown", proofSource: null })
        .where(eq(commandSubmissions.commandId, command.id));
    }
    // Only executor history determines this epoch; leaderEpoch is audit context.
    const executorEpoch = (last?.epoch ?? 0) + 1;
    await tx.insert(executorLeases).values({ epoch: executorEpoch, instanceIdentity, heartbeatAt: sql`clock_timestamp()` });
    // Even after a clean stop: a previously accepted command may still own live provider resources, so new sends stay
    // closed until the takeover inventory is done.
    return { executorEpoch, instanceIdentity, recoveryRequired: !!last };
  });
  if ("blocked" in result) {
    await decide(auditOwner, d => d.event("executor.takeover_blocked", { previousExecutorEpoch: result.blocked, reason: "stop_proof_missing" }));
    throw new Error("executor_takeover_blocked");
  }
  return result;
}

export async function lockExecutorLease(tx: Tx, owner: ExecutorLease): Promise<void> {
  const [row] = await tx.select().from(executorLeases).where(eq(executorLeases.epoch, owner.executorEpoch)).for("update");
  if (!row || row.state !== "active" || row.instanceIdentity !== owner.instanceIdentity) throw new Error("executor_lease_lost");
  const current = await tx.execute(sql`SELECT 1 FROM executor_leases WHERE epoch = ${owner.executorEpoch}
    AND heartbeat_at + ${EXECUTOR_LEASE_MS} * interval '1 millisecond' > clock_timestamp()`);
  if (!current.length) throw new Error("executor_lease_lost");
}
export async function heartbeatExecutor(owner: ExecutorLease): Promise<void> {
  await db.transaction(async tx => {
    await lockExecutorLease(tx, owner);
    await tx.update(executorLeases).set({ heartbeatAt: sql`clock_timestamp()` }).where(eq(executorLeases.epoch, owner.executorEpoch));
  });
}

/** The fence's refusal of a send the leases could no longer cover: nothing was sent; it waits for the next tick. */
export const LEASE_BUDGET_SHORT = "lease_budget_short";
/** Room a reservation leaves beside the send for the fence's own transaction. */
const FENCE_SLACK_MS = 1000;

export interface LeaseRenewal {
  renew(): Promise<void>;
  sendBudgets: SendBudgets;
  /** A monotonic clock in ms (tests inject one). */
  now?: () => number;
}

/** Stopping is an in-process egress gate plus a real drain, not a DB flag. */
export class ExecutorGate {
  private closed = false;
  private pending = new Set<Promise<unknown>>();
  private renewedAt = -Infinity;
  constructor(readonly owner: ExecutorLease, private readonly leases?: LeaseRenewal) {}
  private now(): number { return this.leases?.now ? this.leases.now() : performance.now(); }
  /** Heartbeat both leases. Timed from BEFORE the round trip, so what this
   * process thinks is left never exceeds what the database holds. */
  async renew(): Promise<void> {
    if (!this.leases) throw new Error("lease_renewal_unconfigured");
    const started = this.now();
    await this.leases.renew();
    this.renewedAt = started;
  }
  /**
   * Renews only between sends, so a hung send loses authority. Returns the budget for the fence to enforce against the
   * database's clock.
   */
  async reserve(mutation: keyof SendBudgets): Promise<number> {
    if (!this.leases) return 0;
    const budget = this.leases.sendBudgets[mutation];
    if (this.renewedAt + Math.min(ENGINE_LEASE_MS, EXECUTOR_LEASE_MS) - this.now() < budget + FENCE_SLACK_MS) await this.renew();
    return budget;
  }
  get dispatchOpen(): boolean { return !this.closed && !this.owner.recoveryRequired; }
  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) throw new Error("executor_self_fenced");
    if (this.owner.recoveryRequired) throw new Error("executor_inventory_required");
    const task = Promise.resolve().then(work);
    this.pending.add(task);
    try { return await task; } finally { this.pending.delete(task); }
  }
  async stop(auditOwner: EngineLease): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.pending]);
    await decide(auditOwner, async d => {
      const tx = d.tx;
      const [row] = await tx.select().from(executorLeases).where(eq(executorLeases.epoch, this.owner.executorEpoch)).for("update");
      if (!row || row.instanceIdentity !== this.owner.instanceIdentity || row.state !== "active") throw new Error("executor_lease_lost");
      await tx.update(executorLeases).set({ state: "stopping" }).where(eq(executorLeases.epoch, row.epoch));
      await tx.update(executorLeases).set({ state: "stopped", stopProof: "self-fenced", inFlightAtProof: 0,
        stoppedAt: sql`clock_timestamp()` }).where(eq(executorLeases.epoch, row.epoch));
      await d.event("executor.stopped", { executorEpoch: row.epoch, stopProof: "self-fenced", inFlight: 0 });
    });
  }
}
