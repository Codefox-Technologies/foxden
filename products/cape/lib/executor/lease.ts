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
      // Review F2/RV2: and quiet past every send it could have started (a frozen engine's session can end under it).
      if (!await terminated(last.instanceIdentity, last.heartbeatAt)) return { blocked: last.epoch } as const;
      const count = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM commands
        WHERE executor_epoch = ${last.epoch} AND state = 'submitted'`);
      // FX-4: nonzero in-flight is recorded, never a reason to reject proof 2.
      await tx.update(executorLeases).set({ state: "stopped", stopProof: "process-instance-terminated",
        inFlightAtProof: count[0].n, stoppedAt: sql`clock_timestamp()` }).where(eq(executorLeases.epoch, last.epoch));
    }
    if (last) {
      const changed = await tx.update(commands).set({ state: "uncertain" })
        .where(and(eq(commands.executorEpoch, last.epoch), eq(commands.state, "submitted"))).returning();
      for (const command of changed) await tx.update(commandSubmissions).set({ knowledgeState: "execution-unknown", proofSource: null })
        .where(eq(commandSubmissions.commandId, command.id));
    }
    // EX-5: only executor history determines this epoch; leaderEpoch is audit context.
    const executorEpoch = (last?.epoch ?? 0) + 1;
    await tx.insert(executorLeases).values({ epoch: executorEpoch, instanceIdentity, heartbeatAt: sql`clock_timestamp()` });
    // FX-7 requires inventory on every takeover, including a clean stop. A
    // previously accepted command may still own live provider resources, so
    // takeover grants authority but keeps new sends closed until
    // the takeover inventory (lib/executor/inventory.ts) has inventoried and
    // reconciled; timers and incoming evidence keep running meanwhile.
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

/** The fence's refusal of a send the leases could no longer cover (review E7 C4): nothing was sent; it waits for the next tick. */
export const LEASE_BUDGET_SHORT = "lease_budget_short";
/** Room a reservation leaves beside the send for the fence's own transaction. */
const FENCE_SLACK_MS = 1000;

/** Review E7 C4: how the serial tick keeps both leases ahead of its sends. */
export interface LeaseRenewal {
  /** Heartbeat both leases; throws when either is lost. */
  renew(): Promise<void>;
  /** The driver's worst case per mutation (`DriverConnection.sendBudgets`). */
  sendBudgets: SendBudgets;
  /** A monotonic clock in ms (tests inject one). */
  now?: () => number;
}

/** FX-3 proof 1 is an in-process egress gate plus a real drain, not a DB flag. */
export class ExecutorGate {
  private closed = false;
  private pending = new Set<Promise<unknown>>();
  private renewedAt = -Infinity;
  /** Without `leases` (dispatcher tests) nothing is renewed and no budget is fenced. */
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
   * Review E7 C4: called by a dispatcher before each send's fence. Renews the
   * leases first when what is left could not cover this mutation's worst case
   * (ruling 26: still only between sends, in the serial tick — a hung send
   * stops renewal and loses authority). Returns the budget for the fence to
   * enforce against the database's own clock.
   */
  async reserve(mutation: keyof SendBudgets): Promise<number> {
    if (!this.leases) return 0;
    const budget = this.leases.sendBudgets[mutation];
    if (this.renewedAt + Math.min(ENGINE_LEASE_MS, EXECUTOR_LEASE_MS) - this.now() < budget + FENCE_SLACK_MS) await this.renew();
    return budget;
  }
  /** Stage 11 P1d: whether `run` would take new work now — not self-fenced, and takeover recovery (FX-7) finished. */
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
