import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { commands } from "@/lib/db/schema/executor";
import { adapterBindings } from "@/lib/db/schema/observations";
import { executorInventories } from "@/lib/db/schema/reconciliation";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import { newId } from "@/lib/ids";
import { lockExecutorLease, type ExecutorLease } from "./lease";
import type { InventoryPage, ProviderReads } from "@/lib/driver/types";
import { applyLookup, lookUp, lookupContext, type LookupContext } from "./reconcile";
import { applyRoomFindings, readRoomEndsForInventory, type RoomFinding } from "@/lib/engine/room-ends";

/**
 * Runs on every takeover before anything is dispatched. It may only promote a command: never `never-executed`, never
 * a re-send. The reads run beside the tick, so no provider read can outlast the leases it renews. Nothing here
 * concludes an absence from a listing. A read that FAILS keeps the executor in recovery rather than dispatching
 * blind.
 */
export interface InventoryOptions { maxPages?: number; deadlineMs?: number; applyBuffered?: () => Promise<void>; seenCap?: number }
export type InventoryOutcome = { outcome: "completed"; inventoryId: string } | { outcome: "failed"; inventoryId: string; reason: string };

export interface InventoryRead {
  inFlight: Array<typeof commands.$inferSelect>;
  complete: Record<string, boolean>;
  pages: Record<string, number>;
  seen: Record<string, string[]>;
  lookups: Array<{ ctx: LookupContext; result: Awaited<ReturnType<typeof lookUp>> }>;
  rooms: { read: number; findings: RoomFinding[] };
}

const INVENTORY_DEADLINE_MS = 30_000;
const DEFAULTS = { maxPages: 10, deadlineMs: INVENTORY_DEADLINE_MS, seenCap: 200 };

async function startInventory(executor: ExecutorLease): Promise<string> {
  const inventoryId = newId("inv");
  await db.insert(executorInventories).values({ id: inventoryId, executorEpoch: executor.executorEpoch });
  return inventoryId;
}

/** Steps 1–2, raced against the time bound. Reads only: it may run outside the tick. Throws the failure reason. */
export async function readInventory(reads: ProviderReads, { maxPages = DEFAULTS.maxPages, deadlineMs = DEFAULTS.deadlineMs }: InventoryOptions = {}): Promise<InventoryRead> {
  let timer: NodeJS.Timeout | undefined;
  // The race rejects at the deadline, but the walk beneath it would read on, and overlap the next attempt. Every read
  // below checks this first.
  let over = false;
  const live = () => { if (over) throw new Error("inventory_deadline_exceeded"); };
  const started = Date.now();
  const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => { over = true; reject(new Error("inventory_deadline_exceeded")); }, deadlineMs); });
  try {
    return await Promise.race([(async () => {
      const inFlight = await db.select().from(commands).where(eq(commands.state, "uncertain")).orderBy(commands.decisionSeq, commands.decisionOrdinal);
      const complete: Record<string, boolean> = {}, pages: Record<string, number> = {}, seen: Record<string, string[]> = {};
      for (const kind of ["calls", "conferences"] as const) {
        live();
        let page: InventoryPage | null = await reads.listInProgress(kind);
        const sids: string[] = [];
        pages[kind] = 0;
        while (page) {
          pages[kind]++;
          sids.push(...page.sids);
          if (!page.next || pages[kind] >= maxPages) break;
          live();
          page = await page.next();
        }
        complete[kind] = !page?.next;
        seen[kind] = sids;
      }
      const lookups: InventoryRead["lookups"] = [];
      for (const command of inFlight) {
        live();
        const ctx = await lookupContext(command, reads);
        const result = await lookUp(ctx);
        // A read that fails is not an inventory: do not reopen dispatch on it, unless the kind says its failure leaves only
        // its own command uncertain.
        if (result.found.result === "error" && result.kind?.inventoryErrorFails !== false) throw new Error(`inventory_lookup_failed:${String(command.desiredEffect.kind)}:${String(result.found.detail.error)}`);
        lookups.push({ ctx, result });
      }
      // A room or call the listing did not show, read: a lost `conference-end` (a deploy stops the app, and a webhook
      // nobody answers is not sent again) is closed before dispatch reopens. Only within the first half of the time bound,
      // and a failed read is skipped: these reads never fail an inventory.
      const rooms = await readRoomEndsForInventory(reads, { complete, seen }, { live, budgetLeft: () => Date.now() - started < deadlineMs / 2 });
      return { inFlight, complete, pages, seen, lookups, rooms };
    })(), expired]);
  } finally { clearTimeout(timer); }
}

/** Steps 3–5 for a completed read: database work only, run under both leases (the worker's tick). */
async function applyInventory(engine: EngineLease, executor: ExecutorLease, inventoryId: string, listed: InventoryRead,
  { applyBuffered = async () => {}, seenCap = DEFAULTS.seenCap }: InventoryOptions = {}): Promise<void> {
  const [{ cut }] = await db.execute<{ cut: string | null }>(sql`SELECT max(id)::text AS cut FROM observation_inbox`);
  await applyBuffered();
  let accepted = 0;
  for (const { ctx, result } of listed.lookups) if (await applyLookup(engine, executor, ctx, result, null) === "accepted") accepted++;
  const roomsEnded = await applyRoomFindings(engine, executor, listed.rooms.findings);
  const ours = new Set((await db.select({ sid: adapterBindings.providerId }).from(adapterBindings).where(eq(adapterBindings.ourKind, "leg"))).map(r => r.sid));
  const seen = {
    calls: { count: listed.seen.calls.length, bound: listed.seen.calls.filter(s => ours.has(s)).length, sids: listed.seen.calls.slice(0, seenCap) },
    conferences: { count: listed.seen.conferences.length, sids: listed.seen.conferences.slice(0, seenCap) },
    inFlight: listed.lookups.map(({ ctx, result }) => ({ commandId: ctx.command.id, kind: ctx.command.desiredEffect.kind, result: result.found.result })),
  };
  await decide(engine, async d => {
    // A deposed executor must not record a completed inventory for its dead epoch.
    await lockExecutorLease(d.tx, executor);
    await d.tx.update(executorInventories).set({ outcome: "completed", complete: listed.complete, pages: listed.pages, seen,
      inboxCut: cut === null ? null : BigInt(cut), commandsExamined: listed.inFlight.length, commandsAccepted: accepted, finishedAt: sql`clock_timestamp()` })
      .where(eq(executorInventories.id, inventoryId));
    await d.event("executor.inventory_completed", { executorEpoch: executor.executorEpoch, inventoryId, complete: listed.complete, pages: listed.pages,
      inFlight: listed.inFlight.length, accepted, callsSeen: seen.calls.count, conferencesSeen: seen.conferences.count,
      roomsRead: listed.rooms.read, roomsEnded });
  });
}

async function failInventory(engine: EngineLease, executor: ExecutorLease, inventoryId: string, reason: string): Promise<void> {
  await decide(engine, async d => {
    await d.tx.update(executorInventories).set({ outcome: "failed", failureReason: reason.slice(0, 500), finishedAt: sql`clock_timestamp()` })
      .where(eq(executorInventories.id, inventoryId));
    await d.event("executor.inventory_failed", { executorEpoch: executor.executorEpoch, inventoryId, reason: reason.slice(0, 500) });
  });
}

const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error);

async function resume(engine: EngineLease, executor: ExecutorLease, result: InventoryOutcome): Promise<InventoryOutcome> {
  if (result.outcome === "completed") {
    await decide(engine, async d => {
      await lockExecutorLease(d.tx, executor);
      await d.event("executor.dispatch_resumed", { executorEpoch: executor.executorEpoch, inventoryId: result.inventoryId });
    });
    executor.recoveryRequired = false;
  }
  return result;
}

/**
 * Starts the reads without awaiting them, and applies them in a later tick. Stale results are harmless: `applyLookup`
 * skips a settled command.
 */
export interface TakeoverRecovery { step(): Promise<InventoryOutcome | null>; stop(): Promise<void> }
export function takeoverRecovery(engine: EngineLease, executor: ExecutorLease, reads: ProviderReads,
  options: InventoryOptions & { retryMs?: number; now?: () => number } = {}): TakeoverRecovery {
  const { retryMs = 10_000, now = Date.now } = options;
  let retryAt = 0;
  type Attempt = { inventoryId: string; reading: Promise<void>; settled?: { ok: true; read: InventoryRead } | { ok: false; reason: string } };
  let attempt: Attempt | null = null;
  let stopped = false;
  return {
    async step() {
      if (!executor.recoveryRequired || stopped) return null;
      if (!attempt) {
        if (now() < retryAt) return null;
        const inventoryId = await startInventory(executor);
        const current: Attempt = { inventoryId, reading: Promise.resolve() };
        current.reading = readInventory(reads, options).then(read => { current.settled = { ok: true, read }; },
          error => { current.settled = { ok: false, reason: reasonOf(error) }; });
        attempt = current;
        return null;
      }
      if (!attempt.settled) return null;
      const { inventoryId, settled } = attempt;
      attempt = null;
      let result: InventoryOutcome;
      if (settled.ok) {
        try { await applyInventory(engine, executor, inventoryId, settled.read, options); result = { outcome: "completed", inventoryId }; }
        catch (error) {
          // The leases themselves are the tick's to lose: that is not an inventory failure.
          if (/(engine|executor)_lease_lost/.test(reasonOf(error))) throw error;
          result = { outcome: "failed", inventoryId, reason: reasonOf(error) };
        }
      } else result = { outcome: "failed", inventoryId, reason: settled.reason };
      if (result.outcome === "failed") {
        await failInventory(engine, executor, inventoryId, result.reason);
        retryAt = now() + retryMs;
        return result;
      }
      return resume(engine, executor, result);
    },
    /** Shutdown: the reads hold no lease, but nothing should outlive the worker's pool. */
    async stop() { stopped = true; await attempt?.reading; },
  };
}
